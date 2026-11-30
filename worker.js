// OpportHunters v2.2 — Cloudflare Worker
// Developed by MohdRiduan.
//
// Static app (public/) + authenticated JSON API:
//   POST /api/login {username,password}   POST /api/logout   GET /api/me
//   POST /api/forgot {username}           POST /api/reset {token,password}
//   POST /api/jobs        {regions[], focus, seniority, cv}      a) Job Radar
//   POST /api/craft       {kind:"resume"|"cover", cv, job, options} b) Prep Kit
//   POST /api/fetch-job   {url}                                  b) pull an advert
//   POST /api/landscape   {regions[], refresh}                   c) Weekly Landscape
//   POST /api/cv-check    {cv, regions[]}                        d) CV Health Check
//   GET  /api/health
//
// Configuration (see README):
//   SESSION_SECRET (secret, required)   long random string that signs login cookies
//   ANTHROPIC_API_KEY (secret)          Claude + live web search (needed for live data in a, c, d)
//   AI (Workers AI binding)             fallback writer when there is no Anthropic key
//   OH_KV (KV namespace binding)        password changes, reset tokens, lockouts, caches
//   SEND_EMAIL (send_email binding)     password-reset emails via Cloudflare Email Routing
//   MAIL_FROM (variable)                sender on your Email Routing domain, e.g. noreply@<your domain>
//   RESET_EMAIL (variable)              the owner's inbox that receives reset links

import { EmailMessage } from "cloudflare:email";

const VERSION = "2.2.0";
const MAX_CV = 30000;
const MAX_JOB = 20000;
const SESSION_DAYS = 7;
const LOGIN_MAX_FAILS = 6; // per IP per 15 minutes

// Salted PBKDF2-SHA256 hashes of the initial password. Change it with "Forgot password":
// the new hash is stored in KV and overrides these.
const DEFAULT_USERS = {
  ridlearn: "pbkdf2$20000$PGAV3E/pEXZCTrzkcgD/jQ==$VS4We9X1JptbekJZY4G5UiEXfBq8ebMEoVU+IZMaxVw=",
  ridwork: "pbkdf2$20000$QUcK2B52kCVdEeyPHy2A6g==$lbjwQ2EtfAzIV0ecVF0MfLi6BE6mmgAG2VvHnQgCSTM=",
};

const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64url = (s) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (s) => atob(s.replace(/-/g, "+").replace(/_/g, "/"));

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });

function httpError(message, status) {
  const e = new Error(message);
  e.status = status;
  return e;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) {
      return env.ASSETS ? env.ASSETS.fetch(request) : new Response("Not found", { status: 404 });
    }
    try {
      return await route(request, env, url);
    } catch (err) {
      return json({ error: err.message || String(err) }, err.status || 500);
    }
  },
};

async function route(request, env, url) {
  const p = url.pathname;
  const method = request.method;

  if (p === "/api/health" && method === "GET") {
    return json({
      ok: true,
      version: VERSION,
      engine: env.ANTHROPIC_API_KEY ? "claude+web" : env.AI ? "workers-ai" : "none",
      liveSearch: !!env.ANTHROPIC_API_KEY,
      kv: !!env.OH_KV,
      email: !!(env.SEND_EMAIL && env.RESET_EMAIL && env.MAIL_FROM),
      sessionSecret: !!env.SESSION_SECRET,
    });
  }
  if (p === "/api/me" && method === "GET") {
    const user = await currentUser(request, env);
    return user ? json({ user, version: VERSION }) : json({ error: "Please sign in." }, 401);
  }
  if (method !== "POST") return json({ error: "Method not allowed" }, 405);

  // ---------- public auth endpoints
  if (p === "/api/login") return login(request, env, url);
  if (p === "/api/logout") return json({ ok: true }, 200, { "set-cookie": cookie("", 0, url) });
  if (p === "/api/forgot") return forgot(request, env, url);
  if (p === "/api/reset") return reset(request, env);

  // ---------- everything below needs a valid session
  const user = await currentUser(request, env);
  if (!user) return json({ error: "Your session has ended. Please sign in again." }, 401);
  const body = await request.json().catch(() => null);
  if (!body) return json({ error: "Invalid JSON body" }, 400);
  if (p === "/api/craft") return json(await craft(body, env));
  if (p === "/api/fetch-job") return json(await fetchJob(body));
  if (p === "/api/jobs") return json(await jobRadar(body, env));
  if (p === "/api/landscape") return json(await landscape(body, env));
  if (p === "/api/cv-check") return json(await cvCheck(body, env));
  return json({ error: "Unknown endpoint" }, 404);
}

// =====================================================================================
// AUTH
// =====================================================================================

async function hashPassword(password, iterations = 20000, salt = crypto.getRandomValues(new Uint8Array(16))) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  return `pbkdf2$${iterations}$${b64(salt)}$${b64(bits)}`;
}

async function verifyPassword(password, stored) {
  const [alg, iter, salt, hash] = String(stored || "").split("$");
  if (alg !== "pbkdf2") return false;
  const again = await hashPassword(password, Number(iter), unb64(salt));
  return timingSafeEqual(again.split("$")[3], hash);
}

function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function storedHash(env, user) {
  if (env.OH_KV) {
    const override = await env.OH_KV.get(`pw:${user}`);
    if (override) return override;
  }
  return DEFAULT_USERS[user];
}

async function hmac(env, data) {
  if (!env.SESSION_SECRET) throw httpError("Server not configured: add the SESSION_SECRET secret.", 500);
  const key = await crypto.subtle.importKey("raw", enc.encode(env.SESSION_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(data));
  return b64(sig).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function cookie(value, maxAge, url) {
  const secure = url.protocol === "https:" ? "; Secure" : "";
  return `oh_session=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
}

async function sessionVersion(env, user) {
  return env.OH_KV ? Number((await env.OH_KV.get(`ver:${user}`)) || 0) : 0;
}

async function currentUser(request, env) {
  const raw = (request.headers.get("cookie") || "").match(/(?:^|;\s*)oh_session=([^;]+)/)?.[1];
  if (!raw) return null;
  const [payload, sig] = raw.split(".");
  if (!payload || !sig || !timingSafeEqual(await hmac(env, payload), sig)) return null;
  let data;
  try {
    data = JSON.parse(unb64url(payload));
  } catch {
    return null;
  }
  if (!DEFAULT_USERS[data.u] || data.exp < Date.now()) return null;
  if ((await sessionVersion(env, data.u)) !== (data.v || 0)) return null; // invalidated by a password reset
  return data.u;
}

const clientIp = (request) => request.headers.get("cf-connecting-ip") || "local";

async function login(request, env, url) {
  const { username, password } = (await request.json().catch(() => ({}))) || {};
  const user = String(username || "").trim().toLowerCase();
  const rlKey = `rl:login:${clientIp(request)}`;
  const fails = env.OH_KV ? Number((await env.OH_KV.get(rlKey)) || 0) : 0;
  if (fails >= LOGIN_MAX_FAILS) return json({ error: "Too many attempts. Try again in 15 minutes." }, 429);

  let ok = false;
  if (DEFAULT_USERS[user]) ok = await verifyPassword(String(password || ""), await storedHash(env, user));
  else await hashPassword("timing-equaliser");
  if (!ok) {
    if (env.OH_KV) await env.OH_KV.put(rlKey, String(fails + 1), { expirationTtl: 900 });
    return json({ error: "Wrong username or password." }, 401);
  }
  if (env.OH_KV && fails) await env.OH_KV.delete(rlKey);
  const payload = b64url(JSON.stringify({ u: user, exp: Date.now() + SESSION_DAYS * 864e5, v: await sessionVersion(env, user) }));
  const token = `${payload}.${await hmac(env, payload)}`;
  return json({ ok: true, user }, 200, { "set-cookie": cookie(token, SESSION_DAYS * 86400, url) });
}

async function forgot(request, env, url) {
  const { username } = (await request.json().catch(() => ({}))) || {};
  const user = String(username || "").trim().toLowerCase();
  const generic = { ok: true, message: "If that username exists, a reset link has been emailed to the account owner." };
  if (!env.OH_KV || !env.SEND_EMAIL || !env.RESET_EMAIL || !env.MAIL_FROM)
    return json({ error: "Password reset isn't set up yet (needs OH_KV, SEND_EMAIL, MAIL_FROM and RESET_EMAIL)." }, 503);
  const rlKey = `rl:forgot:${clientIp(request)}`;
  const n = Number((await env.OH_KV.get(rlKey)) || 0);
  if (n >= 3) return json({ error: "Too many reset requests. Try again in an hour." }, 429);
  await env.OH_KV.put(rlKey, String(n + 1), { expirationTtl: 3600 });
  if (!DEFAULT_USERS[user]) return json(generic);

  const token = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");
  await env.OH_KV.put(`reset:${token}`, user, { expirationTtl: 1800 });
  await sendMail(env, {
    to: env.RESET_EMAIL,
    subject: `OpportHunters password reset for "${user}"`,
    text: `Someone asked to reset the OpportHunters password for user "${user}".\n\nReset it here (valid for 30 minutes, one use):\n${url.origin}/#reset=${token}\n\nIf this wasn't you, ignore this email; the password stays the same.\n\nOpportHunters v${VERSION} · developed by MohdRiduan`,
  });
  return json(generic);
}

async function reset(request, env) {
  const { token, password } = (await request.json().catch(() => ({}))) || {};
  if (!env.OH_KV) return json({ error: "Password reset isn't set up (OH_KV binding missing)." }, 503);
  const user = token && (await env.OH_KV.get(`reset:${String(token)}`));
  if (!user) return json({ error: "This reset link is invalid or has expired. Request a new one." }, 400);
  const pw = String(password || "");
  if (pw.length < 10 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw))
    return json({ error: "Use at least 10 characters with letters and numbers." }, 400);
  await env.OH_KV.put(`pw:${user}`, await hashPassword(pw));
  await env.OH_KV.put(`ver:${user}`, String((await sessionVersion(env, user)) + 1)); // sign out other sessions
  await env.OH_KV.delete(`reset:${token}`);
  return json({ ok: true, message: `Password updated for ${user}. Sign in with the new password.` });
}

async function sendMail(env, { to, subject, text }) {
  const from = env.MAIL_FROM;
  const raw = [
    `From: OpportHunters <${from}>`,
    `To: ${to}`,
    `Subject: ${subject}`,
    `Message-ID: <${crypto.randomUUID()}@${from.split("@")[1]}>`,
    `Date: ${new Date().toUTCString()}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    text,
  ].join("\r\n");
  await env.SEND_EMAIL.send(new EmailMessage(from, to, raw));
}

// =====================================================================================
// AI ENGINE
// =====================================================================================

async function ask(env, { system, user, web = false, maxTokens = 4096 }) {
  if (env.ANTHROPIC_API_KEY) return askClaude(env, { system, user, web, maxTokens });
  if (env.AI) {
    const out = await env.AI.run(env.WORKERS_AI_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast", {
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      max_tokens: maxTokens,
      temperature: 0.3,
    });
    const text = typeof out?.response === "object" && out.response ? JSON.stringify(out.response) : out?.response || "";
    return { text, sources: [], live: false };
  }
  throw httpError("No AI engine configured. Add the Workers AI binding (AI) or the ANTHROPIC_API_KEY secret.", 500);
}

async function askClaude(env, { system, user, web, maxTokens }) {
  const messages = [{ role: "user", content: user }];
  const tools = web
    ? [{ type: "web_search_20250305", name: "web_search", max_uses: 8, user_location: { type: "approximate", country: "SG", timezone: "Asia/Singapore" } }]
    : undefined;
  const content = [];
  for (let turn = 0; turn < 4; turn++) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: env.CLAUDE_MODEL || "claude-sonnet-5-5", max_tokens: maxTokens, system, messages, tools }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw httpError(`Claude API error: ${data?.error?.message || res.status}`, 502);
    content.push(...(data.content || []));
    if (data.stop_reason !== "pause_turn") break; // long web searches can pause; continue the same turn
    messages.push({ role: "assistant", content: data.content });
  }
  const sources = new Map();
  for (const block of content) {
    for (const c of block.citations || []) if (c.url) sources.set(c.url, c.title || c.url);
    if (block.type === "web_search_tool_result" && Array.isArray(block.content))
      for (const r of block.content) if (r.url && sources.size < 40) sources.set(r.url, r.title || r.url);
  }
  // Text between searches is narration; the JSON answer starts in the first text block that opens an object.
  const texts = content.filter((b) => b.type === "text").map((b) => b.text);
  const first = texts.findIndex((t) => t.includes("{"));
  return { text: texts.slice(Math.max(0, first)).join(""), sources: [...sources].map(([url, title]) => ({ url, title })), live: !!web };
}

export function parseJsonObject(text) {
  if (!text) return null;
  const t = String(text).trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  try {
    return JSON.parse(t);
  } catch {}
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(t.slice(start, end + 1));
  } catch {
    return null;
  }
}

async function askJson(env, opts) {
  const r = await ask(env, opts);
  const doc = parseJsonObject(r.text);
  if (!doc) throw httpError("The AI returned an unreadable answer. Please try again.", 502);
  return { doc, sources: r.sources, live: r.live, engine: env.ANTHROPIC_API_KEY ? "claude" : "workers-ai" };
}

const today = () => new Date().toLocaleDateString("en-GB", { timeZone: "Asia/Singapore", day: "numeric", month: "long", year: "numeric" });
const cvSnippet = (cv) => String(cv || "").trim().slice(0, 8000);

export function isoWeek(d = new Date()) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = t.getUTCFullYear();
  return `${y}-W${String(Math.ceil(((t - Date.UTC(y, 0, 1)) / 864e5 + 1) / 7)).padStart(2, "0")}`;
}

const REGION_LABEL = {
  sg: "Singapore",
  uae: "Dubai / UAE",
  overseas: "other overseas markets (Saudi Arabia, Qatar, Australia, Hong Kong, Japan, UK, Europe, North America, remote)",
};
const regionText = (regions) => (Array.isArray(regions) && regions.length ? regions : ["sg"]).map((r) => REGION_LABEL[r] || r).join("; ");

async function cached(env, key, ttl, refresh, fn) {
  if (env.OH_KV && !refresh) {
    const hit = await env.OH_KV.get(key, "json");
    if (hit) return { ...hit, cached: true };
  }
  const fresh = { ...(await fn()), generatedAt: new Date().toISOString() };
  if (env.OH_KV) await env.OH_KV.put(key, JSON.stringify(fresh), { expirationTtl: ttl });
  return { ...fresh, cached: false };
}

async function shortHash(s) {
  return b64(await crypto.subtle.digest("SHA-256", enc.encode(s))).slice(0, 16).replace(/[+/=]/g, "_");
}

// =====================================================================================
// a) JOB RADAR
// =====================================================================================

async function jobRadar(body, env) {
  const regions = Array.isArray(body.regions) && body.regions.length ? body.regions : ["sg"];
  const focus = String(body.focus || "cybersecurity leadership, security operations, incident response, AI security, AI governance").slice(0, 300);
  const seniority = String(body.seniority || "Director / Head / Deputy Director").slice(0, 100);
  if (!env.ANTHROPIC_API_KEY) return { live: false, links: searchLinks(regions, focus, seniority) };

  const key = `jobs:${await shortHash(JSON.stringify([regions, focus, seniority, new Date().toISOString().slice(0, 10)]))}`;
  return cached(env, key, 6 * 3600, !!body.refresh, async () => {
    const r = await askJson(env, {
      web: true,
      maxTokens: 6000,
      system: `You are an executive recruiter scouting live job openings for a senior candidate. Today is ${today()} (Singapore).
Use web search to find REAL, currently open roles posted in roughly the last 14 days. Prefer employer career pages, LinkedIn Jobs, MyCareersFuture, Careers@Gov, eFinancialCareers, Bayt, GulfTalent, Indeed and reputable recruiters.
Never invent a role, company, URL, salary or date. If something can't be confirmed, write "unverified". Skip junior roles unless they are a strategic stepping stone.
Return ONE JSON object only, no markdown.`,
      user: `Find 8-12 strong openings.
Regions (priority order): ${regionText(regions)}
Role focus: ${focus}
Seniority: ${seniority}

Candidate profile (from CV, for fit scoring only):
${cvSnippet(body.cv) || "(no CV provided: score fit on role focus and seniority only)"}

JSON shape:
{"jobs":[{"title":"","company":"","location":"","region":"sg|uae|overseas","workMode":"On-site|Hybrid|Remote|unverified","posted":"date or 'unverified'","url":"direct link","source":"site name","salary":"as listed, or 'est. ...' with basis, or 'not listed'","fit":0,"verdict":"Pursue now|Stepping stone|Long shot","why":"one blunt line on fit","gaps":"main gap"}],
 "notes":"1-2 lines on what you found and how the market feels"}
fit is 0-100. Sort by fit, highest first.`,
    });
    return { live: true, jobs: r.doc.jobs || [], notes: r.doc.notes || "", sources: r.sources };
  });
}

export function searchLinks(regions, focus, seniority) {
  const q = encodeURIComponent(`${seniority.split("/")[0].trim()} ${focus.split(",")[0].trim()}`);
  const links = [];
  if (regions.includes("sg"))
    links.push(
      { region: "sg", name: "LinkedIn Jobs · Singapore (past week)", url: `https://www.linkedin.com/jobs/search/?keywords=${q}&location=Singapore&f_TPR=r604800` },
      { region: "sg", name: "MyCareersFuture (newest first)", url: `https://www.mycareersfuture.gov.sg/search?search=${q}&sortBy=new_posting_date` },
      { region: "sg", name: "Careers@Gov", url: "https://www.careers.gov.sg/" },
      { region: "sg", name: "eFinancialCareers · Singapore", url: `https://www.efinancialcareers.sg/jobs?q=${q}` }
    );
  if (regions.includes("uae"))
    links.push(
      { region: "uae", name: "LinkedIn Jobs · UAE (past week)", url: `https://www.linkedin.com/jobs/search/?keywords=${q}&location=United%20Arab%20Emirates&f_TPR=r604800` },
      { region: "uae", name: "Bayt · UAE", url: `https://www.bayt.com/en/uae/jobs/?q=${q}` },
      { region: "uae", name: "GulfTalent", url: `https://www.gulftalent.com/jobs/search?keyword=${q}` }
    );
  if (regions.includes("overseas"))
    links.push(
      { region: "overseas", name: "LinkedIn Jobs · Worldwide (past week)", url: `https://www.linkedin.com/jobs/search/?keywords=${q}&f_TPR=r604800` },
      { region: "overseas", name: "Seek · Australia", url: `https://www.seek.com.au/jobs?keywords=${q}` },
      { region: "overseas", name: "Indeed · Worldwide", url: `https://www.indeed.com/jobs?q=${q}` }
    );
  return links;
}

// =====================================================================================
// b) PREP KIT: tailored resume + cover letter
// =====================================================================================

const GUARDRAILS = `
TRUTHFULNESS RULES (non-negotiable):
- Use ONLY facts present in the candidate's base CV. Never invent employers, titles, dates, degrees, certifications, metrics, tools or achievements.
- You MAY reorder, merge, shorten and re-word existing content, and mirror the job advert's vocabulary where the CV genuinely supports it.
- If the advert asks for something the CV does not show, do NOT add it. List it under match.missing instead.
- Keep every employer, title and date range exactly as written in the CV (fix obvious typos only).
- Output must be a single JSON object, no markdown fences, no commentary.`;

function resumePrompt(cv, job, o) {
  return {
    system: `You are an executive recruiter and professional CV writer. You tailor a candidate's existing CV to one specific job advert so it passes ATS screening and persuades a hiring manager.
${GUARDRAILS}
Choose the most suitable CV format for this advert and sector (e.g. "ATS reverse-chronological", "Executive leadership profile", "Public-sector competency-based", "Hybrid skills-first") and order sections accordingly.
Spelling convention: ${o.spelling || "British/Singapore English"}. Target length: ${o.length || "2 pages"}.`,
    user: `Return JSON with exactly this shape:
{
  "format": { "name": "string", "reason": "one sentence on why this format suits the advert" },
  "sectionOrder": ["summary","competencies","experience","achievements","education","certifications","skills"],
  "name": "string",
  "headline": "a role-aligned headline built only from the CV's real titles/strengths",
  "contact": ["each contact item from the CV, as written"],
  "summary": "3-5 sentence profile aimed at this advert",
  "competencies": ["6-12 short keyword phrases supported by the CV, ordered by relevance to the advert"],
  "experience": [ { "title": "string", "org": "string", "period": "string", "intro": "optional one line", "bullets": ["achievement-led bullets, most relevant first"] } ],
  "achievements": ["awards/honours from the CV"],
  "education": ["string"],
  "certifications": ["string"],
  "skills": ["technical skills from the CV"],
  "match": { "score": 0, "verdict": "Very High | High | Mid | Low", "matched": [""], "missing": [""], "advice": ["2-4 honest, specific tips"] }
}
Omit a section (empty array or empty string) if the CV has nothing for it. score is 0-100.
${o.notes ? `Candidate's extra instructions: ${o.notes}\n` : ""}
=== JOB ADVERT ===
${job}

=== BASE CV ===
${cv}`,
  };
}

function coverPrompt(cv, job, o) {
  return {
    system: `You are an executive career coach writing a concise, confident cover letter for a senior candidate.
${GUARDRAILS}
Tone: ${o.tone || "confident, warm, professional"}. Length: 250-380 words across 3-5 paragraphs. Spelling: ${o.spelling || "British/Singapore English"}.
Open with a specific hook tied to the role, prove fit with 2-3 concrete achievements from the CV mapped to the advert's needs, and close with a clear call to action. No clichés like "I am writing to apply".`,
    user: `Return JSON with exactly this shape:
{"senderName":"","senderContact":[""],"date":"${o.date || today()}","recipient":[""],"subject":"Application for <role title>","greeting":"Dear ...,","paragraphs":[""],"closing":"Yours sincerely,","signature":""}
${o.company ? `Company: ${o.company}\n` : ""}${o.notes ? `Candidate's extra instructions: ${o.notes}\n` : ""}
=== JOB ADVERT ===
${job}

=== BASE CV ===
${cv}`,
  };
}

async function craft(body, env) {
  const kind = body.kind;
  const cv = String(body.cv || "").trim().slice(0, MAX_CV);
  const job = String(body.job || "").trim().slice(0, MAX_JOB);
  const o = body.options || {};
  if (!["resume", "cover"].includes(kind)) throw httpError("kind must be 'resume' or 'cover'", 400);
  if (cv.length < 200) throw httpError("Base CV is missing or too short. Upload or paste your CV first.", 400);
  if (job.length < 80) throw httpError("Job description is missing or too short. Paste the full advert text.", 400);
  const r = await askJson(env, kind === "resume" ? resumePrompt(cv, job, o) : coverPrompt(cv, job, o));
  return { kind, engine: r.engine, doc: r.doc };
}

async function fetchJob({ url }) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw httpError("Enter a valid job URL", 400);
  }
  if (!/^https?:$/.test(u.protocol)) throw httpError("Only http(s) URLs are supported", 400);
  const res = await fetch(u.toString(), {
    headers: { "user-agent": "Mozilla/5.0 (OpportHunters job reader)", accept: "text/html,application/xhtml+xml" },
    redirect: "follow",
  });
  if (!res.ok) throw httpError(`The site returned ${res.status}. Paste the advert text instead.`, 502);
  const html = await res.text();
  const text = htmlToText(html).slice(0, MAX_JOB);
  if (text.length < 200) throw httpError("That page needs a browser or sign-in (common for LinkedIn). Paste the advert text instead.", 422);
  return { text, title: (html.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1]?.trim() || "" };
}

export function htmlToText(html) {
  return html
    .replace(/<(script|style|noscript|svg|nav|footer|header)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)[^>]*>/gi, "\n")
    .replace(/<li[^>]*>/gi, "\n• ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&rsquo;/g, "'")
    .replace(/&quot;|&ldquo;|&rdquo;/g, '"')
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim();
}

// =====================================================================================
// c) WEEKLY LANDSCAPE
// =====================================================================================

async function landscape(body, env) {
  const regions = Array.isArray(body.regions) && body.regions.length ? [...body.regions].sort() : ["overseas", "sg", "uae"];
  const week = isoWeek();
  return cached(env, `landscape:${week}:${regions.join("+")}`, 8 * 86400, !!body.refresh, async () => {
    const r = await askJson(env, {
      web: true,
      maxTokens: 5000,
      system: `You are a talent-intelligence analyst writing a weekly hiring-market briefing for a senior cybersecurity leader (SOC/IR, AI security, cyber strategy) based in Singapore. Today is ${today()}, week ${week}.
${env.ANTHROPIC_API_KEY ? "Use web search for news, hiring and layoff reports, salary guides and job-board signals from the last 7-14 days. Cite what you use." : "You have NO live web access: base this on general knowledge, say so in 'caveat', and do not claim specific recent events."}
Be concise, specific and honest. Never invent statistics. Return ONE JSON object only.`,
      user: `Regions: ${regionText(regions)}
JSON shape:
{"headline":"one-line take on this week's market",
 "pulse":"Hot|Warm|Steady|Cooling",
 "regions":[{"name":"","summary":"2-3 sentences","hiring":["who is hiring / notable moves"],"signals":["salary, demand or policy signals"]}],
 "hotRoles":["role types in demand for this profile"],
 "skillsInDemand":["skills/certs employers keep asking for"],
 "watchouts":["layoffs, freezes, risks"],
 "forYou":["3-5 concrete actions for this candidate this week"],
 "caveat":"limits of this briefing"}`,
    });
    return { week, live: r.live, engine: r.engine, doc: r.doc, sources: r.sources };
  });
}

// =====================================================================================
// d) CV HEALTH CHECK
// =====================================================================================

async function cvCheck(body, env) {
  const cv = String(body.cv || "").trim().slice(0, MAX_CV);
  if (cv.length < 200) throw httpError("Upload your base CV first (Base CV tab).", 400);
  const regions = Array.isArray(body.regions) && body.regions.length ? body.regions : ["sg", "uae"];
  const r = await askJson(env, {
    web: true,
    maxTokens: 5000,
    system: `You are a blunt executive career coach and ATS expert. Today is ${today()}.
Judge how relevant this CV is to TODAY's job market for senior cybersecurity / AI-security leadership roles in: ${regionText(regions)}.
${env.ANTHROPIC_API_KEY ? "Use web search to check what current senior job adverts and recent salary/skills reports ask for, and cite them." : "You have NO live web access: rely on general knowledge and say so in 'caveat'."}
Only judge what is in the CV; never assume experience that isn't written. Return ONE JSON object only.`,
    user: `JSON shape:
{"score":0,
 "verdict":"Market-ready|Competitive|Needs work|Outdated",
 "summary":"2-3 sentence honest overall view",
 "strengths":["what in this CV is in demand right now, and why"],
 "missingKeywords":["terms current adverts use that this CV lacks"],
 "outdated":["phrases, tools or framing that read as dated"],
 "certifications":[{"name":"","why":"","priority":"Now|Next 6 months|Later"}],
 "atsIssues":["formatting/ATS problems, typos, unclear lines (quote them)"],
 "quickFixes":["specific edits to make this week"],
 "marketFit":[{"region":"","fit":"High|Medium|Low","note":""}],
 "caveat":""}
score is 0-100 relevance to today's market.

=== CV ===
${cv}`,
  });
  return { live: r.live, engine: r.engine, doc: r.doc, sources: r.sources };
}
