/* ============================================================
   最小 SMTP 客户端（零依赖，TLS 465 直连）
   用途：发送邮箱验证码登录的邮件。

   环境变量（Vercel 里配置其一）：
   - SMTP_URL=smtp://发件邮箱URL编码:SMTP授权码@smtp.qq.com:465
     （QQ 邮箱用户名带 @，需写成 xxx%40qq.com）
   - 或分开写 SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS
   - MAIL_FROM 可选，默认用 SMTP 用户名
   ============================================================ */

import tls from "node:tls";

export function smtpConfig() {
  const url = process.env.SMTP_URL || "";
  let host = process.env.SMTP_HOST || "";
  let port = Number(process.env.SMTP_PORT || 465);
  let user = process.env.SMTP_USER || "";
  let pass = process.env.SMTP_PASS || "";
  if (url) {
    try {
      const parsed = new URL(url);
      host = parsed.hostname || host;
      port = Number(parsed.port || port);
      user = decodeURIComponent(parsed.username || "") || user;
      pass = decodeURIComponent(parsed.password || "") || pass;
    } catch (_) { /* 配置格式错误，走下方校验 */ }
  }
  const from = process.env.MAIL_FROM || user;
  if (!host || !user || !pass || !from) return null;
  return { host, port, user, pass, from };
}

function readReply(socket) {
  return new Promise((resolve, reject) => {
    let buf = "";
    const lines = [];
    const done = (err) => {
      socket.removeListener("data", onData);
      socket.removeListener("error", onError);
      socket.removeListener("close", onClose);
      err ? reject(err) : resolve(lines);
    };
    const onData = (chunk) => {
      buf += chunk.toString("utf8");
      let idx;
      while ((idx = buf.indexOf("\r\n")) !== -1) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        lines.push(line);
        // 一行 "250-..." 表示还有更多行；"250 " 表示应答结束
        if (/^\d{3} /.test(line)) done(null);
      }
    };
    const onError = (err) => done(err);
    const onClose = () => done(new Error("SMTP 连接被关闭"));
    socket.on("data", onData);
    socket.on("error", onError);
    socket.on("close", onClose);
    // 超时兜底
    setTimeout(() => done(new Error("SMTP 应答超时")), 15000).unref?.();
  });
}

async function cmd(socket, command, expect = [250]) {
  if (command !== null) socket.write(command + "\r\n");
  const lines = await readReply(socket);
  const code = Number(String(lines[0] || "").slice(0, 3));
  if (!expect.includes(code)) {
    throw new Error(`SMTP 命令失败（${code}）: ${lines.join(" / ").slice(0, 300)}`);
  }
  return lines;
}

/** 极简邮件发送：纯文本 + HTML 双段 */
export async function sendMail({ to, subject, text, html }) {
  const cfg = smtpConfig();
  if (!cfg) throw new Error("SMTP 未配置");
  const socket = tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host }, () => {});
  socket.setEncoding("utf8");
  try {
    const banner = await readReply(socket);
    if (Number(banner[0].slice(0, 3)) !== 220) throw new Error("SMTP 服务器拒连");
    const domain = cfg.from.split("@")[1] || "localhost";
    await cmd(socket, `EHLO ${domain}`);
    await cmd(socket, "AUTH LOGIN", [235, 334]);
    socket.write(Buffer.from(cfg.user).toString("base64") + "\r\n");
    await cmd(socket, null, [334]);
    socket.write(Buffer.from(cfg.pass).toString("base64") + "\r\n");
    await cmd(socket, null, [235]);
    await cmd(socket, `MAIL FROM:<${cfg.from}>`);
    await cmd(socket, `RCPT TO:<${to}>`);
    await cmd(socket, "DATA", [354]);
    const headers = [
      `From: =?UTF-8?B?${Buffer.from("小站登录").toString("base64")}?= <${cfg.from}>`,
      `To: <${to}>`,
      `Subject: =?UTF-8?B?${Buffer.from(subject).toString("base64")}?=`,
      "MIME-Version: 1.0",
      'Content-Type: text/html; charset="UTF-8"',
      "Content-Transfer-Encoding: base64"
    ];
    const body = `<p style="font-size:15px;line-height:1.8">${html || text}</p>`;
    socket.write(headers.join("\r\n") + "\r\n\r\n");
    socket.write(Buffer.from(body).toString("base64").replace(/(.{76})/g, "$1\r\n"));
    await cmd(socket, "\r\n.", [250]);
    await cmd(socket, "QUIT", [221]);
  } finally {
    socket.destroy();
  }
}
