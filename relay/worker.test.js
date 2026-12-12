// Tests for worker.js — run with:  node --test worker.test.js
// (Node 18+; uses the built-in test runner and fetch globals.)
//
// worker.js is written in Cloudflare module-worker syntax
// (`export default { fetch }`) so it can be pasted into the Cloudflare
// dashboard as-is. To load it here without a package.json, the single
// `export default` is rewritten to `module.exports =` and evaluated.

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

function loadWorker() {
  const src = fs.readFileSync(path.join(__dirname, "worker.js"), "utf8");
  assert.match(src, /export default \{/, "worker.js must use module-worker syntax");
  const cjs = src.replace("export default {", "module.exports = {");
  const mod = { exports: {} };
  new Function("module", "exports", cjs)(mod, mod.exports);
  return mod.exports;
}

const worker = loadWorker();

// Mock KV namespace: a Map with simulated TTL expiry via a fake clock.
function mockKV() {
  const store = new Map();
  const kv = {
    now: 1_000_000, // fake clock, ms
    puts: [], // recorded { key, value, expirationTtl }
    async get(key) {
      const entry = store.get(key);
      if (!entry) return null;
      if (entry.expiresAt !== null && kv.now >= entry.expiresAt) {
        store.delete(key);
        return null;
      }
      return entry.value;
    },
    async put(key, value, options) {
      const ttl = options && options.expirationTtl;
      kv.puts.push({ key, value, expirationTtl: ttl });
      store.set(key, {
        value,
        expiresAt: ttl ? kv.now + ttl * 1000 : null,
      });
    },
    async delete(key) {
      store.delete(key);
    },
    _store: store,
  };
  return kv;
}

const PAIRING_ID = "Ab3dEf6hIjKlMnOpQrStUv"; // 22 chars base64url
const NONCE = "WxYz0123-_AbCdEfGhIjKl"; // 22 chars base64url
const STATE = `${PAIRING_ID}.${NONCE}`;
const BASE = "https://relay.example.workers.dev";

function env() {
  return { PAIRING: mockKV() };
}
function get(pathname) {
  return new Request(BASE + pathname, { method: "GET" });
}

test("callback with code stores it under the pairing ID with 300s TTL and returns friendly HTML", async () => {
  const e = env();
  const res = await worker.fetch(
    get(`/callback?code=SpotifyCode123&state=${STATE}`),
    e
  );
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/html/);
  const body = await res.text();
  assert.match(body, /Spotify connected/);
  assert.match(body, /return to your TV/);
  assert.equal(e.PAIRING.puts.length, 1);
  assert.equal(e.PAIRING.puts[0].key, PAIRING_ID);
  assert.equal(e.PAIRING.puts[0].expirationTtl, 300);
  assert.deepEqual(JSON.parse(e.PAIRING.puts[0].value), {
    code: "SpotifyCode123",
    nonce: NONCE,
  });
});

test("pair returns the stored code + nonce exactly once, then 404", async () => {
  const e = env();
  await worker.fetch(get(`/callback?code=CodeABC&state=${STATE}`), e);

  const first = await worker.fetch(get(`/pair/${PAIRING_ID}`), e);
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { code: "CodeABC", nonce: NONCE });

  const second = await worker.fetch(get(`/pair/${PAIRING_ID}`), e);
  assert.equal(second.status, 404);
  assert.deepEqual(await second.json(), { error: "not_found" });
});

test("pair for an unknown pairing ID returns 404 JSON (TV keeps polling)", async () => {
  const res = await worker.fetch(get(`/pair/${PAIRING_ID}`), env());
  assert.equal(res.status, 404);
  assert.match(res.headers.get("content-type"), /application\/json/);
  assert.deepEqual(await res.json(), { error: "not_found" });
});

test("stored code expires after the 5-minute TTL", async () => {
  const e = env();
  await worker.fetch(get(`/callback?code=CodeABC&state=${STATE}`), e);
  e.PAIRING.now += 299_000; // 4m59s later: still there
  const alive = await worker.fetch(get(`/pair/${PAIRING_ID}`), e);
  assert.equal(alive.status, 200);

  await worker.fetch(get(`/callback?code=CodeABC&state=${STATE}`), e);
  e.PAIRING.now += 301_000; // past the new entry's TTL
  const expired = await worker.fetch(get(`/pair/${PAIRING_ID}`), e);
  assert.equal(expired.status, 404);
});

test("denied flow: error=access_denied stores an error marker the TV can poll", async () => {
  const e = env();
  const res = await worker.fetch(
    get(`/callback?error=access_denied&state=${STATE}`),
    e
  );
  assert.equal(res.status, 200);
  assert.match(await res.text(), /cancelled/i);
  assert.equal(e.PAIRING.puts[0].expirationTtl, 300);

  const pair = await worker.fetch(get(`/pair/${PAIRING_ID}`), e);
  assert.equal(pair.status, 200);
  assert.deepEqual(await pair.json(), { error: "access_denied", nonce: NONCE });

  const again = await worker.fetch(get(`/pair/${PAIRING_ID}`), e);
  assert.equal(again.status, 404);
});

test("malformed states are rejected with 400 and store nothing", async () => {
  const badStates = [
    "", // empty
    "nodothere", // no separator
    `${PAIRING_ID}`, // pairing ID only
    `.${NONCE}`, // missing pairing ID
    `${PAIRING_ID}.`, // missing nonce
    `${PAIRING_ID}.${NONCE}.extra`, // extra segment
    `short.${NONCE}`, // pairing ID too short
    `${PAIRING_ID}X.${NONCE}`, // pairing ID too long (23)
    `${PAIRING_ID}.short`, // nonce too short
    `${PAIRING_ID.slice(0, 21)}!.${NONCE}`, // illegal char in pairing ID
    `${PAIRING_ID}.${NONCE.slice(0, 21)}%`, // illegal char in nonce
    `${PAIRING_ID}+${NONCE}`, // '+' is not base64url / not the separator
  ];
  for (const state of badStates) {
    const e = env();
    const res = await worker.fetch(
      get(`/callback?code=CodeABC&state=${encodeURIComponent(state)}`),
      e
    );
    assert.equal(res.status, 400, `state=${JSON.stringify(state)}`);
    assert.equal(e.PAIRING.puts.length, 0, `state=${JSON.stringify(state)}`);
  }
  // Missing state parameter entirely.
  const e = env();
  const res = await worker.fetch(get(`/callback?code=CodeABC`), e);
  assert.equal(res.status, 400);
  assert.equal(e.PAIRING.puts.length, 0);
});

test("callback with neither code nor error, or both, is rejected and stores nothing", async () => {
  for (const qs of [
    `state=${STATE}`,
    `code=CodeABC&error=access_denied&state=${STATE}`,
    `code=&state=${STATE}`,
    `code=${encodeURIComponent("bad code with spaces")}&state=${STATE}`,
    `error=${encodeURIComponent("Bad Error!")}&state=${STATE}`,
  ]) {
    const e = env();
    const res = await worker.fetch(get(`/callback?${qs}`), e);
    assert.equal(res.status, 400, qs);
    assert.equal(e.PAIRING.puts.length, 0, qs);
  }
});

test("malformed pairing IDs on /pair are rejected with 400", async () => {
  const badIds = [
    "short",
    `${PAIRING_ID}X`, // 23 chars
    `${PAIRING_ID.slice(0, 21)}!`, // illegal char
    `${PAIRING_ID}/extra`, // extra path segment
    "", // /pair/ with nothing after it
    "..%2f..%2fetc", // traversal attempt (decoded by URL parser or rejected)
  ];
  for (const id of badIds) {
    const res = await worker.fetch(get(`/pair/${id}`), env());
    assert.equal(res.status, 400, `id=${JSON.stringify(id)}`);
    assert.deepEqual(await res.json(), { error: "invalid_pairing_id" });
  }
});

test("unknown routes return 404 JSON", async () => {
  for (const p of ["/", "/index.html", "/pair", "/callback/", "/admin", "/favicon.ico"]) {
    const res = await worker.fetch(get(p), env());
    assert.equal(res.status, 404, p);
    assert.deepEqual(await res.json(), { error: "not_found" }, p);
  }
});

test("CORS headers are present on /pair success and 404 responses", async () => {
  const e = env();
  const notFound = await worker.fetch(get(`/pair/${PAIRING_ID}`), e);
  assert.equal(notFound.headers.get("access-control-allow-origin"), "*");

  await worker.fetch(get(`/callback?code=CodeABC&state=${STATE}`), e);
  const ok = await worker.fetch(get(`/pair/${PAIRING_ID}`), e);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("access-control-allow-origin"), "*");
  assert.match(ok.headers.get("access-control-allow-methods"), /GET/);
});

test("OPTIONS preflight on /pair is handled with CORS headers", async () => {
  const res = await worker.fetch(
    new Request(`${BASE}/pair/${PAIRING_ID}`, {
      method: "OPTIONS",
      headers: {
        Origin: "null", // file:// origin
        "Access-Control-Request-Method": "GET",
      },
    }),
    env()
  );
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.match(res.headers.get("access-control-allow-methods"), /GET/);
  assert.match(res.headers.get("access-control-allow-methods"), /OPTIONS/);
});

test("non-GET methods on known routes return 405", async () => {
  for (const [method, p] of [
    ["POST", `/callback?code=CodeABC&state=${STATE}`],
    ["POST", `/pair/${PAIRING_ID}`],
    ["DELETE", `/pair/${PAIRING_ID}`],
    ["PUT", `/pair/${PAIRING_ID}`],
  ]) {
    const e = env();
    const res = await worker.fetch(new Request(BASE + p, { method }), e);
    assert.equal(res.status, 405, `${method} ${p}`);
    assert.equal(e.PAIRING.puts.length, 0);
  }
});

test("missing PAIRING KV binding returns 500 instead of crashing", async () => {
  const cb = await worker.fetch(
    get(`/callback?code=CodeABC&state=${STATE}`),
    {}
  );
  assert.equal(cb.status, 500);
  const pair = await worker.fetch(get(`/pair/${PAIRING_ID}`), {});
  assert.equal(pair.status, 500);
  assert.deepEqual(await pair.json(), { error: "relay_not_configured" });
});

test("a code stored under one pairing ID is not readable via another", async () => {
  const e = env();
  await worker.fetch(get(`/callback?code=CodeABC&state=${STATE}`), e);
  const otherId = "Z".repeat(22);
  const res = await worker.fetch(get(`/pair/${otherId}`), e);
  assert.equal(res.status, 404);
  // And the real entry is untouched.
  const real = await worker.fetch(get(`/pair/${PAIRING_ID}`), e);
  assert.equal(real.status, 200);
});

// ---- Ring pairing (v1.5) ----
function ringEnv(fetchImpl) {
  const e = env();
  e.__fetch = fetchImpl;
  return e;
}
function ringAuth(body) {
  return new Request(BASE + "/ring-auth", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("ring page serves sign-in form for valid pair, 400 for broken link", async () => {
  const e = env();
  const res = await worker.fetch(get(`/ring?pair=${STATE}`), e);
  assert.equal(res.status, 200);
  const body = await res.text();
  assert.match(body, /Connect Ring/);
  assert.match(body, /never stored/);
  assert.match(res.headers.get("content-security-policy"), /default-src 'none'/);
  const bad = await worker.fetch(get(`/ring?pair=nope`), e);
  assert.equal(bad.status, 400);
});

test("ring-auth 412 from Ring -> needs2fa, nothing stored", async () => {
  let seenHeaders;
  const e = ringEnv(async (url, opts) => {
    seenHeaders = opts.headers;
    assert.equal(url, "https://oauth.ring.com/oauth/token");
    const sent = JSON.parse(opts.body);
    assert.equal(sent.client_id, "ring_official_android");
    assert.equal(sent.grant_type, "password");
    return new Response("{}", { status: 412 });
  });
  const res = await worker.fetch(
    ringAuth({ pair: STATE, email: "kevin@example.com", password: "secretpw" }), e);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { needs2fa: true });
  assert.equal(seenHeaders["2fa-support"], "true");
  assert.ok(seenHeaders.hardware_id);
  assert.equal(await e.PAIRING.get("ring:" + PAIRING_ID), null);
});

test("ring-auth success stores only token+nonce+hardwareId, single-use poll", async () => {
  const e = ringEnv(async (url, opts) => {
    assert.equal(opts.headers["2fa-code"], "123456");
    return new Response(JSON.stringify({
      access_token: "AT", refresh_token: "REFRESH-TOKEN-VALUE", expires_in: 3600,
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  const res = await worker.fetch(
    ringAuth({ pair: STATE, email: "kevin@example.com", password: "secretpw", code: "123456" }), e);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  // Password never stored anywhere in KV.
  for (const put of e.PAIRING.puts) assert.ok(!put.value.includes("secretpw"));
  const stored = JSON.parse(await e.PAIRING.get("ring:" + PAIRING_ID));
  assert.equal(stored.refreshToken, "REFRESH-TOKEN-VALUE");
  assert.equal(stored.nonce, NONCE);
  assert.ok(stored.hardwareId);
  const put = e.PAIRING.puts.find(p => p.key === "ring:" + PAIRING_ID);
  assert.equal(put.expirationTtl, 300);
  // TV poll: once only.
  const first = await worker.fetch(get(`/ring-pair/${PAIRING_ID}`), e);
  assert.equal(first.status, 200);
  assert.equal((await first.json()).refreshToken, "REFRESH-TOKEN-VALUE");
  const second = await worker.fetch(get(`/ring-pair/${PAIRING_ID}`), e);
  assert.equal(second.status, 404);
});

test("ring-auth rejects bad input and bad credentials generically", async () => {
  const e = ringEnv(async () => new Response("{}", { status: 401 }));
  for (const body of [
    { pair: "bad", email: "kevin@example.com", password: "x" },
    { pair: STATE, email: "not-an-email", password: "x" },
    { pair: STATE, email: "kevin@example.com", password: "" },
    { pair: STATE, email: "kevin@example.com", password: "x", code: "abc" },
  ]) {
    const res = await worker.fetch(ringAuth(body), e);
    assert.equal(res.status, 400);
  }
  const res = await worker.fetch(
    ringAuth({ pair: STATE, email: "kevin@example.com", password: "wrong" }), e);
  assert.equal(res.status, 401);
  assert.equal(await e.PAIRING.get("ring:" + PAIRING_ID), null);
});

test("ring-auth rate limits attempts per pairing", async () => {
  const e = ringEnv(async () => new Response("{}", { status: 412 }));
  let last;
  for (let i = 0; i < 7; i++) {
    last = await worker.fetch(
      ringAuth({ pair: STATE, email: "kevin@example.com", password: "x" }), e);
  }
  assert.equal(last.status, 429);
});

test("ring worker never logs (no console calls in source)", async () => {
  const src = fs.readFileSync(path.join(__dirname, "worker.js"), "utf8");
  assert.ok(!/console\.(log|warn|error|info)/.test(src));
});
