"""
Vercel Python 函数入口（薄壳）。

真正的应用逻辑在同级根目录的 anamnesis_entry.py。这里只做一件事：
把启动期的异常接住，返回可读的 503 JSON，而不是 Vercel 那句
"A server error has occurred / FUNCTION_INVOCATION_FAILED"。

为什么要这样：函数在导入阶段抛异常时，Vercel 只会给一句通用 500，
线上完全看不出是缺 DATABASE_URL、连不上库，还是依赖导入失败。
"""
import re
import sys
from pathlib import Path

_ROOT = Path(__file__).resolve().parent.parent
if str(_ROOT) not in sys.path:
    sys.path.insert(0, str(_ROOT))


def _redact(text):
    """把连接串里的密码、password 参数抹掉，避免把密钥回显到浏览器。"""
    text = re.sub(r"(://[^:/@\s]+):[^@\s]*@", r"\1:***@", text)
    text = re.sub(r"(?i)(password\s*=\s*)[^&\s;]+", r"\1***", text)
    return text


def _fallback(message):
    from flask import Flask, jsonify

    app = Flask("anamnesis-setup-error")
    methods = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]

    def show(path=""):
        return jsonify(
            error="忆溯暂时无法启动",
            detail=_redact(str(message))[:600],
            need_config=True,
            hint=(
                "请在 Vercel 项目 Settings → Environment Variables 配置 "
                "DATABASE_URL（Supabase 的 Transaction pooler 连接串，端口 6543）"
                "与 ANAMNESIS_SESSION_SECRET，然后重新部署。"
            ),
        ), 503

    show.__name__ = "anamnesis_setup_error"
    app.add_url_rule("/", defaults={"path": ""}, view_func=show, methods=methods)
    app.add_url_rule("/<path:path>", view_func=show, methods=methods)
    return app


try:
    from anamnesis_entry import app  # noqa: F401
except Exception as exc:  # 启动期任何异常都在这里兜住
    app = _fallback(f"{type(exc).__name__}: {exc}")
