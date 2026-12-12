// TIME FM — Spotify QR-pairing relay (Cloudflare Worker, single file)
// =====================================================================
//
// WHY THIS EXISTS
//   The TV dashboard cannot complete Spotify's login in a TV browser
//   (cookies are blocked there), so pairing moves to the phone:
//     1. The TV generates a PKCE verifier/challenge pair (the verifier
//        NEVER leaves the TV), a pairing ID, and a nonce.
//     2. The TV shows a QR code containing Spotify's authorize URL, with
//        redirect_uri = https://<this-worker>/callback and
//        state        = <pairingId>.<nonce>   (see STATE FORMAT below)
//     3. Kevin scans the QR with his iPhone and approves on Spotify.
//     4. Spotify redirects the phone to GET /callback?code=...&state=...
//        This Worker stores the one-time code in KV for 5 minutes.
//     5. The TV polls GET /pair/<pairingId>. The first poll that finds a
//        value gets it as JSON and the KV entry is deleted (single-use).
//     6. The TV checks the returned nonce matches the one it generated,
//        then exchanges the code at Spotify using its PKCE verifier.
//   The stored code is useless to anyone else: without the TV's PKCE
//   verifier it cannot be exchanged for tokens, it expires in 5 minutes,
//   and it can be read from this relay only once.
//
// STATE FORMAT (exact)
//   state = pairingId + "." + nonce
//   pairingId : 22 chars, base64url charset [A-Za-z0-9_-]
//               (= 16 random bytes / 128 bits, base64url, no padding)
//   nonce     : 22 chars, base64url charset [A-Za-z0-9_-]
//               (= 16 random bytes / 128 bits, base64url, no padding)
//   Example   : state=Ab3dEf6hIjKlMnOpQrStUv.WxYz0123-_AbCdEfGhIjKl
//   The TV generates both values fresh for every pairing attempt, keeps
//   the nonce to itself, and MUST verify the nonce echoed back by
//   /pair/<pairingId> before exchanging the code. The pairingId alone is
//   the KV key and the polling address; the nonce proves the callback
//   belongs to the pairing attempt the TV started.
//
// ENDPOINTS (Spotify pairing below; Ring pairing endpoints are
// documented with the Ring section further down; everything else 404)
//   GET /callback?code=<spotify-code>&state=<pairingId>.<nonce>
//       -> stores {"code": "...", "nonce": "..."} in KV under pairingId
//          with a 300-second TTL; returns a friendly HTML page for the
//          phone ("Spotify connected — return to your TV").
//   GET /callback?error=access_denied&state=<pairingId>.<nonce>
//       -> stores {"error": "access_denied", "nonce": "..."} the same
//          way, so the TV learns about the denial by polling; returns a
//          friendly "cancelled" HTML page.
//   GET /pair/<pairingId>
//       -> 200 JSON {"code": "...", "nonce": "..."} (or {"error": ...})
//          exactly once; the KV entry is deleted as it is returned.
//          404 JSON {"error": "not_found"} when nothing is stored yet,
//          or the entry expired / was already consumed. The TV keeps
//          polling on 404 until its own pairing timeout (~5 minutes),
//          then gives up and generates a fresh QR code.
//   OPTIONS /pair/<pairingId>
//       -> CORS preflight response. The dashboard polls from a file://
//          origin, so /pair responses carry
//          "Access-Control-Allow-Origin: *". That is safe here: the
//          pairingId is a 128-bit random value, the payload is
//          single-use and short-lived, and the code inside is bound to
//          the TV's PKCE verifier.
//
// REQUIREMENTS
//   A KV namespace bound to this Worker with the variable name PAIRING
//   (env.PAIRING). See README-DEPLOY.md. No secrets are stored or needed.
//
// NOTE ON "EXACTLY ONCE"
//   KV is eventually consistent, so two polls racing in the same instant
//   could theoretically both read the value before the delete lands.
//   In practice only the TV polls, sequentially, and a Spotify code can
//   be exchanged only once anyway — so this is not a security issue.

const PAIRING_ID_RE = /^[A-Za-z0-9_-]{22}$/;
const NONCE_RE = /^[A-Za-z0-9_-]{22}$/;
// Spotify authorization codes are opaque; accept a conservative charset
// and a sane length, reject anything with whitespace/control characters.
const CODE_RE = /^[A-Za-z0-9._~+\/-]{1,1024}={0,2}$/;
// Spotify error values look like "access_denied".
const ERROR_RE = /^[a-z][a-z0-9_]{0,63}$/;

const TTL_SECONDS = 300; // 5 minutes

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};

function jsonResponse(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...CORS_HEADERS,
    },
  });
}

// Friendly page for the phone. No external resources, no JavaScript,
// and no user input is interpolated into the HTML.
function htmlPage(title, heading, message, status) {
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  body { margin: 0; min-height: 100vh; display: flex; align-items: center;
         justify-content: center; background: #101418; color: #f2f5f7;
         font-family: -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
         text-align: center; padding: 24px; box-sizing: border-box; }
  .card { max-width: 420px; }
  h1 { font-size: 28px; margin: 0 0 12px; }
  p { font-size: 17px; line-height: 1.5; color: #c4ced6; margin: 0; }
  .note { margin-top: 20px; font-size: 14px; color: #8a97a3; }
</style>
</head>
<body>
  <div class="card">
    <h1>${heading}</h1>
    <p>${message}</p>
    <p class="note">You can close this page now.</p>
  </div>
</body>
</html>`;
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

// Parse and strictly validate the state parameter.
// Returns { pairingId, nonce } or null when malformed.
function parseState(state) {
  if (typeof state !== "string") return null;
  const dot = state.indexOf(".");
  if (dot === -1 || dot !== state.lastIndexOf(".")) return null;
  const pairingId = state.slice(0, dot);
  const nonce = state.slice(dot + 1);
  if (!PAIRING_ID_RE.test(pairingId) || !NONCE_RE.test(nonce)) return null;
  return { pairingId, nonce };
}

async function handleCallback(url, env) {
  const parsed = parseState(url.searchParams.get("state"));
  if (!parsed) {
    return htmlPage(
      "Pairing link problem",
      "That pairing link looks broken",
      "Please go back to your TV and scan the QR code again to start over.",
      400
    );
  }
  const { pairingId, nonce } = parsed;

  const code = url.searchParams.get("code");
  const error = url.searchParams.get("error");

  let payload;
  let page;
  if (code !== null && error === null && CODE_RE.test(code)) {
    payload = { code, nonce };
    page = () =>
      htmlPage(
        "Spotify connected",
        "Spotify connected — return to your TV",
        "Your TV should finish connecting in a few seconds.",
        200
      );
  } else if (error !== null && code === null && ERROR_RE.test(error)) {
    // Includes error=access_denied (Kevin tapped "Cancel" on Spotify).
    // Store it so the TV learns about the denial instead of timing out.
    payload = { error, nonce };
    page = () =>
      htmlPage(
        "Spotify not connected",
        "Spotify connection cancelled",
        "Nothing was connected. If that was a mistake, scan the QR code on your TV and try again.",
        200
      );
  } else {
    return htmlPage(
      "Pairing link problem",
      "That pairing link looks broken",
      "Please go back to your TV and scan the QR code again to start over.",
      400
    );
  }

  try {
    await env.PAIRING.put(pairingId, JSON.stringify(payload), {
      expirationTtl: TTL_SECONDS,
    });
  } catch (err) {
    return htmlPage(
      "Something went wrong",
      "Something went wrong",
      "The pairing could not be saved. Please scan the QR code on your TV and try again.",
      500
    );
  }
  return page();
}

async function handlePair(pairingId, env) {
  if (!PAIRING_ID_RE.test(pairingId)) {
    return jsonResponse({ error: "invalid_pairing_id" }, 400);
  }

  let stored;
  try {
    stored = await env.PAIRING.get(pairingId);
  } catch (err) {
    return jsonResponse({ error: "relay_error" }, 500);
  }
  if (stored === null) {
    // Not stored yet, expired, or already consumed. The TV keeps
    // polling on 404 until its pairing timeout.
    return jsonResponse({ error: "not_found" }, 404);
  }

  // Single-use: delete before returning so a second read gets 404.
  try {
    await env.PAIRING.delete(pairingId);
  } catch (err) {
    // If the delete fails we still return the value once; the entry
    // expires on its own within 5 minutes and the code itself can be
    // exchanged at Spotify only once.
  }

  let payload;
  try {
    payload = JSON.parse(stored);
  } catch (err) {
    return jsonResponse({ error: "relay_error" }, 500);
  }
  return jsonResponse(payload, 200);
}

// =====================================================================
// Ring "Front Door" pairing (v1.5)
//   GET  /ring?pair=<pairingId>.<nonce>   phone sign-in page
//   POST /ring-auth {pair,email,password,code?}
//        -> Worker calls Ring's OAuth password grant. Ring answers 412
//           when a 2FA code is required ({needs2fa:true}); the phone
//           resubmits with the code. On success ONLY
//           {refreshToken, nonce, hardwareId} is stored in KV under
//           "ring:<pairingId>", 300s TTL, single-use.
//   GET  /ring-pair/<pairingId>           TV poll, single-use delete
//
// SECURITY: the Ring password and 2FA code pass through this Worker's
// memory only. They are NEVER stored and NEVER logged (no logging calls
// anywhere in this file). Attempts are rate-limited per pairingId.
// The pairingId+nonce are 128-bit random values generated on the TV;
// without them these endpoints are unusable. The refresh token is
// long-lived account access: it exists in KV for at most 5 minutes,
// is readable exactly once, and then lives only on the TV.
// =====================================================================

const RING_EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}$/;
const RING_CODE_RE = /^[0-9]{4,8}$/;
const RING_MAX_ATTEMPTS = 6;

function ringPage(pair) {
  // No external resources. The pair value is strictly validated by the
  // caller (22.22 base64url) before interpolation.
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect Ring</title>
<style>
  body { margin:0; min-height:100vh; display:flex; align-items:center;
         justify-content:center; background:#14231e; color:#fff8ec;
         font-family:-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
         padding:24px; box-sizing:border-box; }
  .card { max-width:420px; width:100%; }
  h1 { font-size:28px; margin:0 0 8px; }
  p { font-size:16px; line-height:1.5; color:#d9e4d2; }
  label { display:block; font-size:14px; margin:16px 0 6px; color:#a9d9b8; }
  input { width:100%; box-sizing:border-box; font-size:17px; padding:12px;
          border-radius:10px; border:1px solid rgba(255,217,160,.4);
          background:#101d17; color:#fff8ec; }
  button { width:100%; margin-top:20px; font-size:17px; font-weight:700;
           padding:14px; border-radius:999px; border:1px solid rgba(255,217,160,.5);
           background:#543a26; color:#fff8ec; }
  button:disabled { opacity:.55; }
  #msg { min-height:1.5em; margin-top:16px; font-size:15px; color:#f6c078; }
  .note { margin-top:18px; font-size:13px; color:#8a97a3; }
  #codewrap { display:none; }
</style>
</head>
<body>
  <div class="card">
    <h1>Connect Ring</h1>
    <p>Sign in to Ring to put your Front door camera on the TV dashboard.
       Your password is used once to connect and is never stored.</p>
    <form id="f">
      <label for="email">Ring email</label>
      <input id="email" type="email" autocomplete="username" required>
      <label for="password">Ring password</label>
      <input id="password" type="password" autocomplete="current-password" required>
      <div id="codewrap">
        <label for="code">Verification code Ring sent you</label>
        <input id="code" inputmode="numeric" autocomplete="one-time-code">
      </div>
      <button id="go" type="submit">Connect</button>
    </form>
    <div id="msg" role="status"></div>
    <p class="note">Only continue if you scanned this code from your own TV.</p>
  </div>
<script>
var pair = ${JSON.stringify(pair)};
var form = document.getElementById('f'), msg = document.getElementById('msg'),
    go = document.getElementById('go'), codewrap = document.getElementById('codewrap');
form.addEventListener('submit', function (ev) {
  ev.preventDefault();
  go.disabled = true; msg.textContent = 'Connecting…';
  var body = { pair: pair,
    email: document.getElementById('email').value.trim(),
    password: document.getElementById('password').value };
  var code = document.getElementById('code').value.trim();
  if (code) body.code = code;
  fetch('/ring-auth', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body) })
    .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
    .then(function (res) {
      go.disabled = false;
      if (res.j && res.j.needs2fa) {
        codewrap.style.display = 'block';
        msg.textContent = 'Ring sent you a verification code — enter it and tap Connect again.';
        document.getElementById('code').focus();
      } else if (res.ok && res.j && res.j.ok) {
        form.style.display = 'none';
        msg.textContent = 'Ring connected — return to your TV. You can close this page.';
      } else {
        msg.textContent = (res.j && res.j.error) ||
          'That did not work. Check your email and password and try again.';
      }
    })
    .catch(function () {
      go.disabled = false;
      msg.textContent = 'Network problem — check your connection and try again.';
    });
});
</script>
</body>
</html>`;
  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'",
      "Referrer-Policy": "no-referrer",
    },
  });
}

async function handleRingAuth(request, env) {
  let body;
  try {
    body = await request.json();
  } catch (err) {
    return jsonResponse({ error: "Invalid request." }, 400);
  }
  const parsed = parseState(body && body.pair);
  const email = body && typeof body.email === "string" ? body.email.trim() : "";
  const password = body && typeof body.password === "string" ? body.password : "";
  const code = body && typeof body.code === "string" ? body.code.trim() : "";
  if (!parsed || !RING_EMAIL_RE.test(email) ||
      password.length < 1 || password.length > 256 ||
      (code !== "" && !RING_CODE_RE.test(code))) {
    return jsonResponse({ error: "Check your email and password and try again." }, 400);
  }
  const { pairingId, nonce } = parsed;

  // Rate limit: few attempts per pairing window.
  const rlKey = "ringrl:" + pairingId;
  let attempts = 0;
  try {
    attempts = parseInt((await env.PAIRING.get(rlKey)) || "0", 10) || 0;
  } catch (err) { /* fall through */ }
  if (attempts >= RING_MAX_ATTEMPTS) {
    return jsonResponse(
      { error: "Too many attempts. Go back to your TV and scan the QR code again." },
      429);
  }
  try {
    await env.PAIRING.put(rlKey, String(attempts + 1), { expirationTtl: TTL_SECONDS });
  } catch (err) { /* best effort */ }

  // Stable hardware_id across the password + 2FA attempts of this pairing;
  // handed to the TV with the token so the TV keeps using the same one.
  const hidKey = "ringhid:" + pairingId;
  let hardwareId = null;
  try { hardwareId = await env.PAIRING.get(hidKey); } catch (err) { /* ignore */ }
  if (!hardwareId) {
    hardwareId = crypto.randomUUID();
    try {
      await env.PAIRING.put(hidKey, hardwareId, { expirationTtl: TTL_SECONDS });
    } catch (err) { /* ignore */ }
  }

  const fetchFn = (env && env.__fetch) || fetch;
  let ringRes;
  try {
    ringRes = await fetchFn("https://oauth.ring.com/oauth/token", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "android:com.ringapp",
        "hardware_id": hardwareId,
        "2fa-support": "true",
        "2fa-code": code,
      },
      body: JSON.stringify({
        client_id: "ring_official_android",
        scope: "client",
        grant_type: "password",
        username: email,
        password: password,
      }),
    });
  } catch (err) {
    return jsonResponse({ error: "Could not reach Ring. Try again in a moment." }, 502);
  }

  if (ringRes.status === 412) {
    // Ring requires a 2FA code (it has just sent one).
    return jsonResponse({ needs2fa: true }, 200);
  }
  if (ringRes.status < 200 || ringRes.status >= 300) {
    return jsonResponse(
      { error: "Ring did not accept that sign-in. Check your email, password, and code." },
      401);
  }
  let tokenJson;
  try {
    tokenJson = await ringRes.json();
  } catch (err) {
    return jsonResponse({ error: "Ring sign-in failed. Try again." }, 502);
  }
  const refreshToken = tokenJson && tokenJson.refresh_token;
  if (typeof refreshToken !== "string" || refreshToken.length < 10) {
    return jsonResponse({ error: "Ring sign-in failed. Try again." }, 502);
  }
  try {
    await env.PAIRING.put(
      "ring:" + pairingId,
      JSON.stringify({ refreshToken, nonce, hardwareId }),
      { expirationTtl: TTL_SECONDS });
  } catch (err) {
    return jsonResponse({ error: "Something went wrong. Scan the QR code and try again." }, 500);
  }
  return jsonResponse({ ok: true }, 200);
}

async function handleRingPair(pairingId, env) {
  if (!PAIRING_ID_RE.test(pairingId)) {
    return jsonResponse({ error: "invalid_pairing_id" }, 400);
  }
  let stored;
  try {
    stored = await env.PAIRING.get("ring:" + pairingId);
  } catch (err) {
    return jsonResponse({ error: "relay_error" }, 500);
  }
  if (stored === null) return jsonResponse({ error: "not_found" }, 404);
  try { await env.PAIRING.delete("ring:" + pairingId); } catch (err) { /* TTL cleans up */ }
  let payload;
  try { payload = JSON.parse(stored); } catch (err) {
    return jsonResponse({ error: "relay_error" }, 500);
  }
  return jsonResponse(payload, 200);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    // CORS preflight for the dashboard's polling requests.
    if (request.method === "OPTIONS") {
      if (path.startsWith("/pair/") || path.startsWith("/ring-pair/")) {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }
      return jsonResponse({ error: "not_found" }, 404);
    }

    if (path === "/callback") {
      if (request.method !== "GET") {
        return jsonResponse({ error: "method_not_allowed" }, 405);
      }
      if (!env || !env.PAIRING) {
        return htmlPage(
          "Something went wrong",
          "Something went wrong",
          "The pairing relay is not set up yet. Please try again later.",
          500
        );
      }
      return handleCallback(url, env);
    }

    if (path.startsWith("/pair/")) {
      if (request.method !== "GET") {
        return jsonResponse({ error: "method_not_allowed" }, 405);
      }
      if (!env || !env.PAIRING) {
        return jsonResponse({ error: "relay_not_configured" }, 500);
      }
      // Everything after "/pair/" must be exactly one pairing ID —
      // extra slashes or segments fail the strict ID check inside.
      return handlePair(path.slice("/pair/".length), env);
    }

    if (path === "/ring") {
      if (request.method !== "GET") {
        return jsonResponse({ error: "method_not_allowed" }, 405);
      }
      const parsed = parseState(url.searchParams.get("pair"));
      if (!parsed) {
        return htmlPage(
          "Pairing link problem",
          "That pairing link looks broken",
          "Please go back to your TV and scan the QR code again to start over.",
          400);
      }
      return ringPage(parsed.pairingId + "." + parsed.nonce);
    }

    if (path === "/ring-auth") {
      if (request.method !== "POST") {
        return jsonResponse({ error: "method_not_allowed" }, 405);
      }
      if (!env || !env.PAIRING) {
        return jsonResponse({ error: "relay_not_configured" }, 500);
      }
      return handleRingAuth(request, env);
    }

    if (path.startsWith("/ring-pair/")) {
      if (request.method !== "GET") {
        return jsonResponse({ error: "method_not_allowed" }, 405);
      }
      if (!env || !env.PAIRING) {
        return jsonResponse({ error: "relay_not_configured" }, 500);
      }
      return handleRingPair(path.slice("/ring-pair/".length), env);
    }

    // Unknown route: no directory listing, no other endpoints.
    return jsonResponse({ error: "not_found" }, 404);
  },
};
