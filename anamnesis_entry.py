"""
Vercel Serverless 入口 —— 忆溯 Flask 应用（用户系统已与小站统一）

登录流程：
    浏览器 localStorage.mb_token → Authorization: Bearer <token>
    → 查 Supabase mb_sessions 得到 name → 查 mb_users 验证未禁用
    → 把 name 设为忆溯当前用户（cloud_db.current_owner），RLS 自动隔离数据
"""
import os
import sys
import re
import json
from pathlib import Path

_ROOT = Path(__file__).resolve().parent
_APP_DIR = _ROOT / "app"
for p in (str(_APP_DIR), str(_ROOT)):
    if p not in sys.path:
        sys.path.insert(0, p)

# 云端必备配置校验
if not (os.environ.get("DATABASE_URL") or (
    os.environ.get("SUPABASE_PROJECT_REF") and os.environ.get("SUPABASE_DB_PASSWORD")
)):
    raise RuntimeError(
        "忆溯云端部署缺少数据库配置。请在 Vercel 环境变量设置 DATABASE_URL，"
        "或 SUPABASE_PROJECT_REF + SUPABASE_DB_PASSWORD。"
    )

# 无状态环境：固定 session 密钥（否则每次冷启动 secret 变化会导致登录态失效）
os.environ.setdefault("ANAMNESIS_SESSION_SECRET", "")
os.environ.setdefault("HOST", "0.0.0.0")
os.environ.setdefault("COOKIE_SECURE", "1")
os.environ.setdefault("APP_DATA_DIR", "/tmp/anamnesis-data")
# 部署在小站 /words/ 子路径下，必须让 Flask 识别前缀（ProxyFix + SCRIPT_NAME）
os.environ.setdefault("APP_URL_PREFIX", "/words")
os.environ.setdefault("SESSION_COOKIE_NAME", "anamnesis_words_session")

import cloud_db  # noqa: E402

# 导入 Flask app（application.py 导入时会连库、建表、迁移）
from application import app  # noqa: E402


# ---------------------------------------------------------------------------
#  WSGI 前缀中间件：把 /words 从 PATH_INFO 移到 SCRIPT_NAME
#  Vercel rewrite 后请求路径是 /words/api/xxx，而 Flask 内部路由是 /api/xxx。
#  application.py 已用 APP_URL_PREFIX 启用 ProxyFix(x_prefix=1)，但需要
#  X-Forwarded-Prefix 头；这里直接按已知前缀拆分，最可靠。
# ---------------------------------------------------------------------------
class _PrefixMiddleware:
    def __init__(self, wsgi_app, prefix):
        self.wsgi_app = wsgi_app
        self.prefix = prefix.rstrip("/")

    def __call__(self, environ, start_response):
        path = environ.get("PATH_INFO", "")
        if self.prefix and (path == self.prefix or path.startswith(self.prefix + "/")):
            environ = dict(environ)
            environ["SCRIPT_NAME"] = self.prefix
            environ["PATH_INFO"] = path[len(self.prefix):] or "/"
        return self.wsgi_app(environ, start_response)


app.wsgi_app = _PrefixMiddleware(app.wsgi_app, os.environ.get("APP_URL_PREFIX", "/words"))

# 固定 session 密钥：用环境变量，保证跨实例登录态一致
_secret = os.environ.get("ANAMNESIS_SESSION_SECRET", "").strip()
if _secret:
    app.secret_key = _secret

from flask import request as flask_request, jsonify  # noqa: E402


# ---------------------------------------------------------------------------
#  小站登录态验证
# ---------------------------------------------------------------------------
_TOKEN_RE = re.compile(r"^Bearer\s+([0-9a-f]{64})$", re.I)


def _verify_mb_token(token: str):
    """返回用户名 name，验证失败返回 None。"""
    try:
        conn = cloud_db.connect()
        rows = conn.execute(
            "SELECT name FROM mb_sessions WHERE token = %s", (token,)
        ).fetchall()
        if not rows:
            return None
        name = rows[0]["name"] if isinstance(rows[0], dict) else rows[0][0]
        users = conn.execute(
            "SELECT name, disabled FROM mb_users WHERE name = %s", (name,)
        ).fetchall()
        if not users:
            return None
        u = users[0]
        disabled = u["disabled"] if isinstance(u, dict) else u[1]
        if disabled:
            return None
        return name
    except Exception:
        return None


@app.before_request
def _auth_and_drain():
    path = flask_request.path

    # 健康检查与静态资源放行
    if path in ("/health", "/manifest.webmanifest", "/service-worker.js", "/app-icon.svg") \
            or path.startswith("/static/") or path.startswith("/words/static/"):
        return None

    # 提取 mb_token：优先 Authorization 头，其次 query（图片等无法带头）
    header = flask_request.headers.get("Authorization", "")
    m = _TOKEN_RE.match(header)
    token = m.group(1) if m else (flask_request.args.get("token") or "")
    if not re.fullmatch(r"[0-9a-f]{64}", token or "", re.I):
        return jsonify(error="请先用小站账号登录", need_login=True), 401

    name = _verify_mb_token(token)
    if not name:
        return jsonify(error="登录已失效，请重新登录", need_login=True), 401

    # 设置为当前忆溯用户，cloud_db 每次连接都会据此设置 RLS 的 app.user
    cloud_db.current_owner.set(name)

    # 忆溯内部鉴权（accounts.gate）依赖自身的 users/devices 表。
    # 这里按小站用户名自动开通一个忆溯账号并种下 device 会话，让两套体系对齐。
    try:
        _ensure_anamnesis_session(name)
    except Exception:
        return jsonify(error="账号同步失败，请稍后重试"), 500

    # 尽力处理一轮后台任务（serverless 无常驻 worker）
    if path.startswith("/api/"):
        _drain_jobs_once()
    return None


# 关键：把本鉴权插到最前，早于 accounts.gate（否则 gate 会先拦下未登录请求）
_handlers = app.before_request_funcs.setdefault(None, [])
if _auth_and_drain in _handlers:
    _handlers.remove(_auth_and_drain)
_handlers.insert(0, _auth_and_drain)


def _ensure_anamnesis_session(name: str):
    """按小站用户确保在忆溯侧有对应账号与会话。"""
    import time as _t
    import secrets as _sec
    from flask import session
    from werkzeug.security import generate_password_hash
    import application as A
    import cloud_db as _db

    conn = _db.connect()
    row = conn.execute("SELECT id, password FROM users WHERE id = %s", (name,)).fetchone()
    if not row:
        conn.execute(
            "INSERT INTO users(id,username,password,role,active,allowance,created_at) VALUES (%s,%s,%s,%s,%s,%s,%s)",
            (name, name, generate_password_hash(_sec.token_urlsafe(24)), "member", 1, 100, A.now()),
        )
        conn.commit()
    # 种一个长期 device 会话，让 accounts.current() 能识别
    sid = session.get("device_id")
    need = True
    if sid:
        d = conn.execute("SELECT id FROM devices WHERE id = %s", (sid,)).fetchone()
        need = not d
    if need:
        sid = _sec.token_urlsafe(32)
        conn.execute(
            "INSERT INTO devices(id,user_id,expires,ip,ua,created_at,seen_at) VALUES (%s,%s,%s,%s,%s,%s,%s)",
            (sid, name, _t.time() + 180 * 86400,
             flask_request.remote_addr or "", flask_request.headers.get("User-Agent", "")[:200],
             A.now(), A.now()),
        )
        conn.commit()
    session["device_id"] = sid
    session["authenticated"] = True
    session["auth_version"] = 0
    session["expires_at"] = _t.time() + 86400
    session["owner"] = name


def _drain_jobs_once():
    try:
        import application as A
        from flask import session
        max_jobs = int(os.environ.get("VERCEL_DRAIN_JOBS", "3"))
        for _ in range(max_jobs):
            job = None
            with A.LOCK, A.conn() as c:
                row = c.execute(
                    "SELECT * FROM jobs WHERE status='pending' ORDER BY created_at LIMIT 1"
                ).fetchone()
                if row:
                    job = dict(row)
                    c.execute("UPDATE jobs SET status='running',updated_at=? WHERE id=?",
                              (A.now(), job["id"]))
            if not job:
                break
            try:
                payload = json.loads(job["payload"])
                with app.test_request_context("/"):
                    session["owner"] = payload.get("owner", cloud_db.current_owner.get())
                    if job["kind"] == "classify":
                        result = A.classify_word(int(payload["word_id"]))
                    else:
                        result = {"skipped": "该任务类型在云端跳过"}
                with A.conn() as c:
                    c.execute("UPDATE jobs SET status='done',result=?,updated_at=? WHERE id=?",
                              (json.dumps(result, ensure_ascii=False), A.now(), job["id"]))
            except Exception as e:
                with A.conn() as c:
                    c.execute("UPDATE jobs SET status='failed',error=?,updated_at=? WHERE id=?",
                              (str(e)[:500], A.now(), job["id"]))
    except Exception:
        pass
