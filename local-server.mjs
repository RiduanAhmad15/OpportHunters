// Local preview without Cloudflare: `npm run local` then open http://localhost:8787
// Serves public/ and routes /api/* to src/worker.js. With no ANTHROPIC_API_KEY in the
// environment it uses a MOCK engine, so you can click through the UI offline.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import worker from "../src/worker.js";

const PORT = Number(process.env.PORT || 8787);
const ROOT = new URL("../public/", import.meta.url).pathname;
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json", ".md": "text/markdown", ".txt": "text/plain", ".png": "image/png", ".webmanifest": "application/manifest+json" };

const ASSETS = {
  async fetch(req) {
    let p = decodeURIComponent(new URL(req.url).pathname);
    if (p.endsWith("/")) p += "index.html";
    const file = normalize(join(ROOT, p));
    if (!file.startsWith(ROOT)) return new Response("Forbidden", { status: 403 });
    try {
      return new Response(await readFile(file), { headers: { "content-type": TYPES[extname(file)] || "application/octet-stream" } });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  },
};

// Very small offline stand-in for Workers AI so the UI can be exercised without the cloud.
const MOCK_AI = {
  async run(_model, { messages }) {
    const user = messages[1].content;
    const cv = user.split("=== BASE CV ===")[1] || "";
    const lines = cv.split("\n").map((l) => l.trim()).filter(Boolean);
    const name = lines[0] || "Candidate";
    if (user.includes('"pulse"'))
      return { response: JSON.stringify({ headline: "MOCK briefing (local preview: no AI called)", pulse: "Steady", regions: [{ name: "Singapore", summary: "Deploy to Cloudflare with an Anthropic key for a live briefing.", hiring: [], signals: [] }], hotRoles: ["MOCK"], skillsInDemand: ["MOCK"], watchouts: [], forYou: ["Deploy the app"], caveat: "Local mock." }) };
    if (user.includes('"missingKeywords"'))
      return { response: JSON.stringify({ score: 50, verdict: "Competitive", summary: "MOCK CV check (local preview).", strengths: ["MOCK"], missingKeywords: ["MOCK"], outdated: [], certifications: [], atsIssues: [], quickFixes: ["Deploy the app"], marketFit: [{ region: "Singapore", fit: "Medium", note: "mock" }], caveat: "Local mock." }) };
    if (user.includes('"paragraphs"')) {
      return { response: JSON.stringify({ senderName: name, senderContact: lines.slice(2, 4), recipient: ["Hiring Manager"], subject: "Application (MOCK engine)", greeting: "Dear Hiring Manager,", paragraphs: ["This is a MOCK cover letter generated locally. Deploy to Cloudflare (Workers AI) or set ANTHROPIC_API_KEY for real writing."], closing: "Yours sincerely,", signature: name }) };
    }
    return { response: JSON.stringify({ format: { name: "ATS reverse-chronological (MOCK)", reason: "Local mock engine: no AI was called." }, name, headline: lines[1] || "", contact: lines.slice(2, 4), summary: lines.find((l) => l.length > 200) || "", competencies: [], experience: [], education: [], certifications: [], skills: [], match: { score: 50, verdict: "Mid", matched: ["MOCK"], missing: ["MOCK"], advice: ["Run on Cloudflare for real analysis."] } }) };
  },
};

const kv = new Map();
const OH_KV = { get: async (k, t) => (kv.has(k) ? (t === "json" ? JSON.parse(kv.get(k)) : kv.get(k)) : null), put: async (k, v) => void kv.set(k, String(v)), delete: async (k) => void kv.delete(k) };
const SEND_EMAIL = { send: async (m) => console.log("\n--- reset email (local preview, not sent) ---\n" + m.raw + "\n---") };
const env = { ASSETS, AI: process.env.ANTHROPIC_API_KEY ? undefined : MOCK_AI, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, SESSION_SECRET: process.env.SESSION_SECRET || "local-dev-only-secret", OH_KV, SEND_EMAIL, MAIL_FROM: "noreply@localhost.test", RESET_EMAIL: process.env.RESET_EMAIL || "owner@localhost.test" };

http
  .createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const request = new Request(`http://localhost:${PORT}${req.url}`, { method: req.method, headers: req.headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks) });
    const r = await worker.fetch(request, env);
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  })
  .listen(PORT, () => console.log(`OpportHunters local preview on http://localhost:${PORT} (${env.AI ? "MOCK engine" : "Claude"})`));
