const COOKIE_NAME = "lzd_session";
const SESSION_SECONDS = 60 * 60 * 24 * 30;

function bytesToBase64Url(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(value) {
  const s = value.replace(/-/g, "+").replace(/_/g, "/");
  const pad = s.length % 4 ? "=".repeat(4 - (s.length % 4)) : "";
  const bin = atob(s + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function encodeJson(value) {
  return bytesToBase64Url(new TextEncoder().encode(JSON.stringify(value)));
}

function decodeJson(value) {
  return JSON.parse(new TextDecoder().decode(base64UrlToBytes(value)));
}

async function hmacKey(secret) {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

async function signPayload(payload, secret) {
  const key = await hmacKey(secret);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return bytesToBase64Url(new Uint8Array(sig));
}

async function hasValidSession(request, secret) {
  const cookie = request.headers.get("Cookie") || "";
  const part = cookie
    .split(";")
    .map((x) => x.trim())
    .find((x) => x.startsWith(COOKIE_NAME + "="));
  if (!part) return false;

  const value = part.slice(COOKIE_NAME.length + 1);
  const dot = value.lastIndexOf(".");
  if (dot <= 0) return false;

  const payload = value.slice(0, dot);
  const signature = value.slice(dot + 1);
  try {
    const key = await hmacKey(secret);
    const ok = await crypto.subtle.verify(
      "HMAC",
      key,
      base64UrlToBytes(signature),
      new TextEncoder().encode(payload)
    );
    if (!ok) return false;
    const data = decodeJson(payload);
    return Number(data.exp) > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}

function sessionCookie(payload, signature, secure) {
  return [
    `${COOKIE_NAME}=${payload}.${signature}`,
    "Path=/",
    `Max-Age=${SESSION_SECONDS}`,
    "HttpOnly",
    "SameSite=Lax",
    secure ? "Secure" : ""
  ]
    .filter(Boolean)
    .join("; ");
}

function clearCookie(secure) {
  return [
    `${COOKIE_NAME}=`,
    "Path=/",
    "Max-Age=0",
    "HttpOnly",
    "SameSite=Lax",
    secure ? "Secure" : ""
  ]
    .filter(Boolean)
    .join("; ");
}

function loginPage(message = "") {
  const error = message
    ? `<p class="err">${message.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))}</p>`
    : "";
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Lazada 定价计算器 · 登录</title>
<style>
  :root{color-scheme:light;--ink:#12263f;--muted:#64748b;--line:#dbe4ee;--brand:#0f4c81;--bad:#b42318}
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f7fb;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;color:var(--ink)}
  .card{width:min(92vw,380px);background:#fff;border:1px solid var(--line);border-radius:14px;padding:28px 26px;box-shadow:0 12px 40px rgba(15,76,129,.10)}
  h1{font-size:20px;margin:0 0 6px}
  p{color:var(--muted);margin:0 0 18px}
  label{display:block;font-size:13px;font-weight:600;margin-bottom:7px}
  input{width:100%;height:42px;border:1px solid var(--line);border-radius:8px;padding:0 12px;font:inherit;outline:none}
  input:focus{border-color:var(--brand);box-shadow:0 0 0 3px rgba(15,76,129,.12)}
  button{width:100%;height:42px;margin-top:14px;border:0;border-radius:8px;background:var(--brand);color:#fff;font:600 15px/1 inherit;cursor:pointer}
  button:hover{background:#0b3d68}
  .err{color:var(--bad);background:#fff4f3;border:1px solid #f3c5c1;border-radius:8px;padding:9px 11px;font-size:13px}
  .hint{font-size:12px;color:var(--muted);margin:14px 0 0}
</style>
</head>
<body>
  <main class="card">
    <h1>Lazada 定价计算器</h1>
    <p>请输入访问密码。</p>
    ${error}
    <form method="post" action="/login" autocomplete="current-password">
      <label for="password">访问密码</label>
      <input id="password" name="password" type="password" required autofocus>
      <button type="submit">进入计算器</button>
    </form>
    <p class="hint">仅用于限制公开访问，不保存任何账号信息。</p>
  </main>
</body>
</html>`;
}

function htmlResponse(body, status = 200) {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Frame-Options": "DENY",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer"
    }
  });
}

export async function onRequest(context) {
  const { request, env, next } = context;
  const url = new URL(request.url);
  const secure = url.protocol === "https:";
  const host = url.hostname.toLowerCase();

  // Cloudflare Pages 默认域名不对外提供入口，只允许自定义域名。
  // 不写死具体项目名，公开代码里不出现实际 Pages 域名。
  if (host === "pages.dev" || host.endsWith(".pages.dev")) {
    return new Response("Not Found", {
      status: 404,
      headers: { "Cache-Control": "no-store" }
    });
  }

  const password = env.APP_PASSWORD;
  const secret = env.AUTH_SECRET;
  if (!password || !secret || secret.length < 32) {
    return htmlResponse("服务端未配置 APP_PASSWORD 或 AUTH_SECRET。", 500);
  }

  if (url.pathname === "/logout") {
    return new Response(null, {
      status: 302,
      headers: { Location: "/login", "Set-Cookie": clearCookie(secure) }
    });
  }

  if (url.pathname === "/login") {
    if (request.method === "GET") {
      if (await hasValidSession(request, secret)) {
        return Response.redirect(new URL("/", url).toString(), 302);
      }
      return htmlResponse(loginPage());
    }

    if (request.method === "POST") {
      let submitted = "";
      try {
        const form = await request.formData();
        submitted = String(form.get("password") || "");
      } catch {
        return htmlResponse(loginPage("提交格式不正确，请重试。"), 400);
      }

      if (submitted !== password) {
        return htmlResponse(loginPage("密码错误，请重试。"), 401);
      }

      const payload = encodeJson({ exp: Math.floor(Date.now() / 1000) + SESSION_SECONDS });
      const signature = await signPayload(payload, secret);
      return new Response(null, {
        status: 302,
        headers: {
          Location: "/",
          "Set-Cookie": sessionCookie(payload, signature, secure),
          "Cache-Control": "no-store"
        }
      });
    }

    return new Response("Method Not Allowed", { status: 405 });
  }

  if (url.pathname === "/favicon.ico" || url.pathname === "/robots.txt") {
    return next();
  }

  if (!(await hasValidSession(request, secret))) {
    if (request.method === "GET" && (request.headers.get("Accept") || "").includes("text/html")) {
      return htmlResponse(loginPage(), 401);
    }
    return new Response(JSON.stringify({ error: "unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
    });
  }

  const response = await next();
  const contentType = response.headers.get("Content-Type") || "";
  if (!contentType.includes("text/html")) return response;

  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  headers.set("X-Frame-Options", "DENY");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
