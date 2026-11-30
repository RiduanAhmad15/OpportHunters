// Self-test of the v2.2 Worker with fake bindings: `npm test`
// (runs with --import ./scripts/register-cf.mjs so "cloudflare:email" resolves under Node)
import assert from "node:assert/strict";
import worker, { parseJsonObject, htmlToText, isoWeek, searchLinks } from "../src/worker.js";

const PASS = process.env.OH_TEST_PASSWORD || "rid0987@";

function memKV() {
  const m = new Map();
  return {
    m,
    async get(k, type) {
      const v = m.get(k);
      return v == null ? null : type === "json" ? JSON.parse(v) : v;
    },
    async put(k, v) { m.set(k, String(v)); },
    async delete(k) { m.delete(k); },
  };
}
const sent = [];
const SEND_EMAIL = { send: async (msg) => sent.push(msg) };
const cv = "Jane Hunter\nHead of Security Operations\n" + "Led SOC and incident response. ".repeat(20);
const job = "We are hiring a Head of Cyber Security Operations to lead our SOC. ".repeat(3);
const fakeAI = { run: async (_m, { messages }) => ({ response: "```json\n" + JSON.stringify({ name: "Jane", guard: messages[0].content.includes("TRUTHFULNESS"), score: 70, headline: "x", pulse: "Warm" }) + "\n```" }) };

function mkEnv(extra = {}) {
  return { SESSION_SECRET: "test-secret-please-change", AI: fakeAI, OH_KV: memKV(), SEND_EMAIL, MAIL_FROM: "noreply@example.org", RESET_EMAIL: "owner@example.org", ...extra };
}
async function call(env, path, body, cookie, ip = "1.1.1.1") {
  const headers = { "content-type": "application/json", "cf-connecting-ip": ip };
  if (cookie) headers.cookie = cookie;
  const r = await worker.fetch(new Request("https://app.test" + path, { method: body === undefined ? "GET" : "POST", headers, body: body === undefined ? undefined : JSON.stringify(body) }), env);
  return { status: r.status, data: await r.json(), setCookie: r.headers.get("set-cookie") };
}
const cookieOf = (sc) => sc.split(";")[0];

// --- helpers
assert.deepEqual(parseJsonObject('noise {"a":1} tail'), { a: 1 });
assert.match(htmlToText("<ul><li>One</li><li>Two</li></ul><script>x()</script>"), /• One\s*\n• Two/);
assert.equal(isoWeek(new Date("2026-11-30T03:00:00Z")), "2026-W49");
assert.ok(searchLinks(["sg", "uae"], "cyber", "Director").length >= 6);

// --- auth
let env = mkEnv();
let r = await call(env, "/api/me");
assert.equal(r.status, 401, "me without cookie");
r = await call(env, "/api/jobs", { regions: ["sg"] });
assert.equal(r.status, 401, "feature without login");
r = await call(env, "/api/login", { username: "ridlearn", password: "wrong" });
assert.equal(r.status, 401);
r = await call(env, "/api/login", { username: "RidLearn", password: PASS });
assert.equal(r.status, 200, "login ridlearn (case-insensitive username)");
assert.match(r.setCookie, /HttpOnly; SameSite=Strict; Max-Age=\d+; Secure/);
const c1 = cookieOf(r.setCookie);
r = await call(env, "/api/login", { username: "ridwork", password: PASS });
assert.equal(r.status, 200, "login ridwork");
r = await call(env, "/api/me", undefined, c1);
assert.equal(r.data.user, "ridlearn");
r = await call(env, "/api/me", undefined, c1.replace(/.$/, (ch) => (ch === "A" ? "B" : "A")));
assert.equal(r.status, 401, "tampered cookie rejected");

// --- lockout
const env2 = mkEnv();
for (let i = 0; i < 6; i++) await call(env2, "/api/login", { username: "ridwork", password: "nope" }, null, "9.9.9.9");
r = await call(env2, "/api/login", { username: "ridwork", password: PASS }, null, "9.9.9.9");
assert.equal(r.status, 429, "locked out after 6 failures");

// --- features
r = await call(env, "/api/craft", { kind: "resume", cv, job }, c1);
assert.equal(r.status, 200);
assert.equal(r.data.doc.guard, true, "truth guard in prompt");
r = await call(env, "/api/jobs", { regions: ["sg", "uae"] }, c1);
assert.equal(r.data.live, false, "no key -> quick links");
assert.ok(r.data.links.some((l) => l.region === "uae"));
r = await call(env, "/api/landscape", { regions: ["sg"] }, c1);
assert.equal(r.status, 200);
assert.equal(r.data.cached, false);
r = await call(env, "/api/landscape", { regions: ["sg"] }, c1);
assert.equal(r.data.cached, true, "landscape cached for the week");
r = await call(env, "/api/cv-check", { cv }, c1);
assert.equal(r.status, 200);
assert.equal(r.data.live, false);

// --- Claude path with web search (mocked fetch)
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith("https://api.anthropic.com/")) {
    const body = JSON.parse(init.body);
    assert.equal(body.tools?.[0]?.type, "web_search_20250305");
    return new Response(JSON.stringify({ stop_reason: "end_turn", content: [
      { type: "text", text: "Let me search." },
      { type: "web_search_tool_result", content: [{ url: "https://example.com/job", title: "Example job" }] },
      { type: "text", text: '{"jobs":[{"title":"Head of SOC","company":"Acme","fit":88,"url":"https://example.com/job"}],"notes":"ok"}', citations: [{ url: "https://example.com/job", title: "Example job" }] },
    ] }), { status: 200 });
  }
  return realFetch(url, init);
};
const envC = mkEnv({ ANTHROPIC_API_KEY: "test" });
const cC = cookieOf((await call(envC, "/api/login", { username: "ridwork", password: PASS })).setCookie);
r = await call(envC, "/api/jobs", { regions: ["sg"] }, cC);
assert.equal(r.data.live, true);
assert.equal(r.data.jobs[0].company, "Acme");
assert.equal(r.data.sources[0].url, "https://example.com/job");
globalThis.fetch = realFetch;

// --- forgot / reset
r = await call(env, "/api/forgot", { username: "ridwork" });
assert.equal(r.status, 200);
assert.equal(sent.length, 1);
assert.equal(sent[0].to, "owner@example.org");
const token = sent[0].raw.match(/#reset=([a-f0-9]+)/)[1];
r = await call(env, "/api/reset", { token, password: "short" });
assert.equal(r.status, 400, "weak password rejected");
r = await call(env, "/api/reset", { token, password: "NewHunter2026x" });
assert.equal(r.status, 200);
r = await call(env, "/api/login", { username: "ridwork", password: PASS });
assert.equal(r.status, 401, "old password no longer works");
r = await call(env, "/api/login", { username: "ridwork", password: "NewHunter2026x" });
assert.equal(r.status, 200, "new password works");
r = await call(env, "/api/reset", { token, password: "AnotherOne2026" });
assert.equal(r.status, 400, "reset token is single-use");
r = await call(env, "/api/forgot", { username: "nobody" });
assert.equal(r.status, 200, "unknown user gets the same generic answer");
assert.equal(sent.length, 1, "...but no email is sent");

// --- not configured
r = await call(mkEnv({ SEND_EMAIL: undefined }), "/api/forgot", { username: "ridwork" });
assert.equal(r.status, 503);

console.log("All v2.2 worker tests passed ✓");
