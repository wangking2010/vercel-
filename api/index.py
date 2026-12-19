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
    from flask import Flask, jsonify, request
    from markupsafe import escape

    app = Flask("anamnesis-setup-error")
    methods = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]
    hint = (
        "请在 Vercel 项目 Settings → Environment Variables 配置 "
        "DATABASE_URL（Supabase 的 Transaction pooler 连接串，端口 6543）"
        "与 ANAMNESIS_SESSION_SECRET，然后重新部署。"
    )

    def show(path=""):
        detail = _redact(str(message))[:600]
        if "text/html" in (request.headers.get("Accept") or ""):
            page = f"""<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>忆溯暂时无法启动</title>
<style>body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#101116;color:#ecebe7;
font-family:"KaiTi","楷体",serif;line-height:1.8}}main{{max-width:36em;padding:32px}}
h1{{font-size:20px;font-weight:600;margin:0 0 14px}}p{{margin:0 0 12px;color:#a3a19a;font-size:15px}}
code{{font-family:ui-monospace,Consolas,monospace;font-size:13px;background:rgba(255,255,255,.07);
padding:2px 6px;border-radius:5px;color:#d4a259}}pre{{white-space:pre-wrap;word-break:break-word;
background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.12);border-radius:10px;
padding:12px 14px;font-size:12.5px;color:#cfcdc6;margin:0 0 14px}}</style></head>
<body><main><h1>忆溯暂时无法启动</h1>
<p>服务端启动时出错了，下面这一行就是原因：</p><pre>{escape(detail)}</pre>
<p>{escape(hint)}</p></main></body></html>"""
            return page, 503, {"Content-Type": "text/html; charset=utf-8"}

        return jsonify(
            error="忆溯暂时无法启动",
            detail=detail,
            need_config=True,
            hint=hint,
        ), 503

    show.__name__ = "anamnesis_setup_error"
    app.add_url_rule("/", defaults={"path": ""}, view_func=show, methods=methods)
    app.add_url_rule("/<path:path>", view_func=show, methods=methods)
    return app


try:
    from anamnesis_entry import app  # noqa: F401
except Exception as exc:  # 启动期任何异常都在这里兜住
    app = _fallback(f"{type(exc).__name__}: {exc}")
