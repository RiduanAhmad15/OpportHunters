// OpportHunters v2.2 front end · developed by MohdRiduan (no build step, no framework)

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const arr = (x) => (Array.isArray(x) ? x.filter((v) => v != null && String(v).trim() !== "") : x ? [x] : []);
const safeUrl = (u) => (/^https?:\/\//i.test(String(u || "")) ? String(u) : "");

// ---------------------------------------------------------------- per-user storage
let USER = null;
const store = {
  k: (k) => `oh22:${USER || "_"}:${k}`,
  get(k, d) {
    try {
      const v = localStorage.getItem(this.k(k));
      return v == null ? d : JSON.parse(v);
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(this.k(k), JSON.stringify(v));
      return true;
    } catch {
      toast("Couldn't save in this browser (private mode or storage full).", true);
      return false;
    }
  },
  del(k) {
    try { localStorage.removeItem(this.k(k)); } catch {}
  },
};

const state = { cv: { text: "" }, log: [], resume: null, cover: null, out: "resume", health: null };

// ---------------------------------------------------------------- UI helpers
let toastTimer;
function toast(msg, err = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.className = "toast on" + (err ? " err" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = "toast"), err ? 6500 : 3200);
}
let loaderTimer;
function loading(on, lines = ["Locking on…"]) {
  $("#loader").classList.toggle("on", on);
  clearInterval(loaderTimer);
  if (on) {
    let i = 0;
    $("#loaderText").textContent = lines[0];
    if (lines.length > 1) loaderTimer = setInterval(() => ($("#loaderText").textContent = lines[++i % lines.length]), 2600);
  }
}
const scoreColor = (s) => (s >= 75 ? "#22c55e" : s >= 55 ? "#a3e635" : s >= 35 ? "#f59e0b" : "#ef4444");
function gauge(score, label) {
  const s = Math.max(0, Math.min(100, Number(score) || 0));
  const c = scoreColor(s);
  const C = 2 * Math.PI * 58;
  return `<div class="gauge"><svg viewBox="0 0 150 150"><circle cx="75" cy="75" r="58" fill="none" stroke="#29342d" stroke-width="13"/>
    <circle cx="75" cy="75" r="58" fill="none" stroke="${c}" stroke-width="13" stroke-linecap="round" stroke-dasharray="${(C * s) / 100} ${C}" transform="rotate(-90 75 75)"/>
    <g stroke="#ece7dc" stroke-width="3"><line x1="75" y1="4" x2="75" y2="26"/><line x1="75" y1="124" x2="75" y2="146"/><line x1="4" y1="75" x2="26" y2="75"/><line x1="124" y1="75" x2="146" y2="75"/></g>
    <text x="75" y="86" text-anchor="middle" font-size="32" font-weight="700" fill="#ece7dc" font-family="Oswald, Impact, sans-serif">${s}</text></svg>
    <div class="verdict-txt" style="color:${c}">${esc(label || "")}</div></div>`;
}
const list = (items) => (arr(items).length ? `<ul>${arr(items).map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : `<p class="hint">—</p>`);
function sourcesBlock(sources) {
  const s = arr(sources).filter((x) => safeUrl(x.url)).slice(0, 24);
  if (!s.length) return "";
  return `<div class="sources"><b>Sources</b><ol>${s.map((x) => `<li><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title || x.url)}</a></li>`).join("")}</ol></div>`;
}
const regionsOf = (id) => $$(`#${id} .chipbtn.on`).map((b) => b.dataset.region);

// ---------------------------------------------------------------- API
async function api(path, body) {
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({ error: `Server returned ${res.status}` }));
  if (res.status === 401 && !path.startsWith("/api/login") && USER) {
    showAuth("login");
    throw new Error(data.error || "Please sign in again.");
  }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// ================================================================= AUTH
function showAuth(which = "login") {
  USER = null;
  document.body.classList.remove("booting");
  $("#app").hidden = true;
  $("#auth").hidden = false;
  $("#loginForm").hidden = which !== "login";
  $("#forgotForm").hidden = which !== "forgot";
  $("#resetForm").hidden = which !== "reset";
  (which === "login" ? $("#lu") : which === "forgot" ? $("#fu") : $("#np")).focus();
}

async function enterApp(user) {
  USER = user;
  document.body.classList.remove("booting");
  $("#auth").hidden = true;
  $("#app").hidden = false;
  state.cv = store.get("cv", { text: "" });
  state.log = store.get("log", []);
  const draft = store.get("draft", null);
  state.resume = draft?.resume || null;
  state.cover = draft?.cover || null;
  $("#job").value = draft?.job || "";
  $("#company").value = draft?.company || "";
  $("#role").value = draft?.role || "";
  $("#cvText").value = state.cv.text || "";
  $("#whoText").textContent = `Signed in as ${user}`;
  renderCvState();
  renderOutputs();
  updateCounts();
  showOut("resume");
  renderRadar(store.get("radar", null));
  renderLandscape(store.get("landscape", null));
  state.health = null;
  route();
  engineStatus();
}

async function engineStatus() {
  try {
    const h = await (await fetch("/api/health")).json();
    $("#engineDot").className = "dot " + (h.liveSearch ? "ok" : h.engine !== "none" ? "warn" : "bad");
    $("#engineText").textContent = h.liveSearch
      ? "Engine: Claude + live web search"
      : h.engine === "workers-ai"
      ? "Engine: Workers AI (no live search)"
      : "Engine not configured";
    state.liveSearch = h.liveSearch;
  } catch {
    $("#engineDot").className = "dot bad";
  }
}

function wireAuth() {
  $$(".eye").forEach((b) =>
    b.addEventListener("click", () => {
      const i = $("#" + b.dataset.eye);
      i.type = i.type === "password" ? "text" : "password";
    })
  );
  $("#loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("#loginErr").textContent = "";
    $("#loginBtn").disabled = true;
    try {
      const r = await api("/api/login", { username: $("#lu").value, password: $("#lp").value });
      $("#lp").value = "";
      enterApp(r.user);
    } catch (err) {
      $("#loginErr").textContent = err.message;
    } finally {
      $("#loginBtn").disabled = false;
    }
  });
  $("#forgotLink").addEventListener("click", (e) => (e.preventDefault(), showAuth("forgot")));
  $$(".backToLogin").forEach((a) => a.addEventListener("click", (e) => (e.preventDefault(), history.replaceState(null, "", "/"), showAuth("login"))));
  $("#forgotForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const m = $("#forgotMsg");
    m.className = "err";
    m.textContent = "Sending…";
    try {
      const r = await api("/api/forgot", { username: $("#fu").value });
      m.className = "err ok";
      m.textContent = r.message;
    } catch (err) {
      m.textContent = err.message;
    }
  });
  $("#resetForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const m = $("#resetMsg");
    m.className = "err";
    if ($("#np").value !== $("#np2").value) return (m.textContent = "The two passwords don't match.");
    try {
      const token = (location.hash.match(/reset=([a-f0-9]+)/) || [])[1];
      const r = await api("/api/reset", { token, password: $("#np").value });
      m.className = "err ok";
      m.textContent = r.message;
      history.replaceState(null, "", "/");
      setTimeout(() => showAuth("login"), 1800);
    } catch (err) {
      m.textContent = err.message;
    }
  });
  const logout = async () => {
    await fetch("/api/logout", { method: "POST" }).catch(() => {});
    location.hash = "";
    showAuth("login");
  };
  $("#logoutBtn").addEventListener("click", logout);
  $("#logoutBtn2").addEventListener("click", logout);
}

// ================================================================= ROUTING
const PAGES = ["radar", "prep", "landscape", "health", "cv", "log"];
function route() {
  if (!USER) return;
  let page = (location.hash || "#radar").slice(1);
  if (!PAGES.includes(page)) page = "radar";
  PAGES.forEach((p) => ($("#page-" + p).hidden = p !== page));
  $$("[data-nav]").forEach((a) => a.classList.toggle("active", a.dataset.nav === page));
  if (page === "log") renderLog();
  if (page === "health" && !state.health) renderHealth(null);
  window.scrollTo({ top: 0 });
}

// ================================================================= a) JOB RADAR
async function runRadar(refresh = false) {
  const regions = regionsOf("radarRegions");
  if (!regions.length) return toast("Pick at least one region.", true);
  loading(true, ["Scanning the horizon…", "Checking Singapore boards…", "Sweeping Dubai & the Gulf…", "Verifying listings…", "Scoring fit…"]);
  try {
    const r = await api("/api/jobs", { regions, focus: $("#rFocus").value, seniority: $("#rSen").value, cv: state.cv.text || "", refresh });
    store.set("radar", r);
    renderRadar(r);
  } catch (e) {
    toast(e.message, true);
  } finally {
    loading(false);
  }
}

function renderRadar(r) {
  const out = $("#radarOut");
  if (!r) return (out.innerHTML = `<div class="empty"><img src="/logo.svg" alt=""><h3>Ready when you are</h3><p>Pick regions and press “Hunt now”.</p></div>`);
  if (!r.live) {
    const groups = { sg: "🇸🇬 Singapore", uae: "🇦🇪 Dubai / UAE", overseas: "🌏 Overseas" };
    out.innerHTML =
      `<div class="notice">Live AI search is off (no Anthropic API key on the server). These quick-search links open each job board pre-filled with your search. Add the key in Cloudflare to get scored, verified listings here.</div>` +
      Object.entries(groups)
        .map(([k, label]) => {
          const ls = r.links.filter((l) => l.region === k);
          return ls.length ? `<p class="regionhead">${label}</p><div class="linkgrid">${ls.map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.name)}<span>↗</span></a>`).join("")}</div>` : "";
        })
        .join("");
    return;
  }
  const jobs = arr(r.jobs);
  out.innerHTML = `
    <p class="meta-line">${jobs.length} openings · ${r.cached ? "from today's cache" : "fresh search"} · ${r.generatedAt ? new Date(r.generatedAt).toLocaleString() : ""}</p>
    ${r.notes ? `<div class="notice">${esc(r.notes)}</div>` : ""}
    <div class="jobs">${jobs
      .map((j, i) => {
        const c = scoreColor(Number(j.fit) || 0);
        const url = safeUrl(j.url);
        return `<article class="job" style="--c:${c}">
          <div class="row"><h3>${esc(j.title)}</h3><span class="score shrink">${esc(j.fit ?? "–")}</span></div>
          <div class="co">${esc(j.company)}</div>
          <div class="meta">📍 ${esc(j.location)} · ${esc(j.workMode || "")} · posted ${esc(j.posted || "unverified")} · ${esc(j.source || "")}</div>
          <div class="meta">💰 ${esc(j.salary || "not listed")}</div>
          <div class="why">${esc(j.why || "")}</div>
          ${j.gaps ? `<div class="gap">Gap: ${esc(j.gaps)}</div>` : ""}
          <div class="foot">
            <span class="verdict">${esc(j.verdict || "")}</span>
            ${url ? `<a class="btn small" href="${esc(url)}" target="_blank" rel="noopener">Open ↗</a>` : ""}
            <button class="btn small primary" data-prep="${i}">📝 Prep for this</button>
          </div></article>`;
      })
      .join("")}</div>${sourcesBlock(r.sources)}`;
  $$("[data-prep]", out).forEach((b) =>
    b.addEventListener("click", () => {
      const j = jobs[Number(b.dataset.prep)];
      $("#company").value = j.company || "";
      $("#role").value = j.title || "";
      $("#jobUrl").value = safeUrl(j.url);
      $("#job").value = "";
      updateCounts();
      location.hash = "#prep";
      toast(j.url ? "Press Fetch to pull the full advert, or paste it in." : "Paste the full job description, then craft.");
    })
  );
}

// ================================================================= c) LANDSCAPE
async function runLandscape(refresh = false) {
  const regions = regionsOf("landRegions");
  if (!regions.length) return toast("Pick at least one region.", true);
  loading(true, ["Reading this week's market…", "Checking hiring news…", "Scanning salary signals…", "Writing your briefing…"]);
  try {
    const r = await api("/api/landscape", { regions, refresh });
    store.set("landscape", r);
    renderLandscape(r);
  } catch (e) {
    toast(e.message, true);
  } finally {
    loading(false);
  }
}

function renderLandscape(r) {
  const out = $("#landOut");
  if (!r) return (out.innerHTML = `<div class="empty"><img src="/logo.svg" alt=""><h3>No briefing yet</h3><p>Press “Get this week's briefing”. It's cached for the week, so it's quick to reopen.</p></div>`);
  const d = r.doc || {};
  const pulseC = { Hot: "#ef4444", Warm: "#f59e0b", Steady: "#a3e635", Cooling: "#60a5fa" }[d.pulse] || "#98a299";
  out.innerHTML = `
    <div class="hero"><div class="big">${esc(d.headline)}</div><span class="pulse" style="--c:${pulseC}">${esc(d.pulse || "")}</span></div>
    <p class="meta-line">Week ${esc(r.week)} · ${r.live ? "live web research" : "general knowledge only (no live search)"} · ${r.cached ? "cached" : "fresh"} · ${r.generatedAt ? new Date(r.generatedAt).toLocaleString() : ""}</p>
    <div class="brief">
      ${arr(d.regions)
        .map(
          (g) => `<div class="card"><h3>${esc(g.name)}</h3><p>${esc(g.summary)}</p>${arr(g.hiring).length ? `<b>Who's hiring</b>${list(g.hiring)}` : ""}${arr(g.signals).length ? `<b>Signals</b>${list(g.signals)}` : ""}</div>`
        )
        .join("")}
      <div class="card"><h3>🔥 Hot roles</h3>${list(d.hotRoles)}</div>
      <div class="card"><h3>🧠 Skills in demand</h3>${list(d.skillsInDemand)}</div>
      <div class="card"><h3>⚠️ Watch-outs</h3>${list(d.watchouts)}</div>
      <div class="card" style="border-color:rgba(255,106,19,.5)"><h3>🎯 For you this week</h3>${list(d.forYou)}</div>
    </div>
    ${d.caveat ? `<p class="hint">ℹ️ ${esc(d.caveat)}</p>` : ""}${sourcesBlock(r.sources)}`;
}

// ================================================================= d) CV HEALTH
async function runHealth() {
  if ((state.cv.text || "").length < 200) {
    location.hash = "#cv";
    return toast("Upload your base CV first.", true);
  }
  loading(true, ["Reading your CV…", "Comparing with today's adverts…", "Checking keywords & certs…", "Writing your report…"]);
  try {
    const r = await api("/api/cv-check", { cv: state.cv.text, regions: regionsOf("healthRegions") });
    state.health = r;
    store.set("health", r);
    renderHealth(r);
  } catch (e) {
    toast(e.message, true);
  } finally {
    loading(false);
  }
}

function renderHealth(r) {
  renderCvState();
  const out = $("#healthOut");
  r = r || store.get("health", null);
  if (!r) return (out.innerHTML = `<div class="empty"><img src="/logo.svg" alt=""><h3>No check yet</h3><p>Press “Check my CV” for a market-relevance score and fixes.</p></div>`);
  const d = r.doc || {};
  out.innerHTML = `
    <div class="card" style="margin-top:14px"><div class="fit">${gauge(d.score, d.verdict)}<div>
      <p style="font-size:16px;margin-top:0">${esc(d.summary)}</p>
      <div class="chips">${arr(d.marketFit).map((m) => `<span class="chip ${m.fit === "High" ? "ok" : m.fit === "Low" ? "miss" : "warn"}" title="${esc(m.note)}">${esc(m.region)}: ${esc(m.fit)}</span>`).join("")}</div>
      <p class="meta-line">${r.live ? "Checked against live market data" : "General knowledge only (no live search)"} · ${new Date().toLocaleDateString()}</p>
    </div></div></div>
    <div class="hc">
      <div class="card"><h3>✅ Still in demand</h3>${list(d.strengths)}</div>
      <div class="card"><h3>🔑 Missing keywords</h3><div class="chips">${arr(d.missingKeywords).map((k) => `<span class="chip miss">${esc(k)}</span>`).join("") || "—"}</div></div>
      <div class="card"><h3>🕰 Reads as dated</h3>${list(d.outdated)}</div>
      <div class="card"><h3>🎓 Certifications</h3>${arr(d.certifications).map((c) => `<div class="cert"><span><b>${esc(c.name)}</b><br><span class="hint">${esc(c.why)}</span></span><span class="chip warn">${esc(c.priority)}</span></div>`).join("") || "—"}</div>
      <div class="card"><h3>🤖 ATS & typo issues</h3>${list(d.atsIssues)}</div>
      <div class="card" style="border-color:rgba(255,106,19,.5)"><h3>🛠 Quick fixes this week</h3>${list(d.quickFixes)}</div>
    </div>
    ${d.caveat ? `<p class="hint">ℹ️ ${esc(d.caveat)}</p>` : ""}${sourcesBlock(r.sources)}`;
}

// ================================================================= BASE CV
async function readDocx(file) {
  const zip = await window.JSZip.loadAsync(await file.arrayBuffer());
  const xml = await zip.file("word/document.xml").async("string");
  const dom = new DOMParser().parseFromString(xml, "application/xml");
  const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const lines = [];
  const walk = (node) => {
    for (const el of node.children) {
      if (el.localName === "p") {
        const text = [...el.getElementsByTagNameNS(W, "*")]
          .map((n) => (n.localName === "t" ? n.textContent : n.localName === "tab" ? "\t" : n.localName === "br" ? "\n" : ""))
          .join("")
          .trim();
        if (text) lines.push((el.getElementsByTagNameNS(W, "numPr").length ? "• " : "") + text);
      } else if (el.localName === "tbl") {
        for (const tr of el.getElementsByTagNameNS(W, "tr")) {
          const cells = [...tr.getElementsByTagNameNS(W, "tc")].map((tc) => [...tc.getElementsByTagNameNS(W, "t")].map((t) => t.textContent).join("").trim());
          if (cells.some(Boolean)) lines.push(cells.join(" | "));
        }
      } else if (el.children?.length) walk(el);
    }
  };
  walk(dom.getElementsByTagNameNS(W, "body")[0]);
  return lines.join("\n");
}

async function readPdf(file) {
  const pdfjs = await import("/vendor/pdf.min.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = "/vendor/pdf.worker.min.mjs";
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const out = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const tc = await (await pdf.getPage(i)).getTextContent();
    let line = "";
    for (const it of tc.items) {
      line += it.str;
      if (it.hasEOL) (out.push(line.trim()), (line = ""));
    }
    if (line.trim()) out.push(line.trim());
  }
  return out.filter(Boolean).join("\n");
}

async function handleFile(file) {
  if (!file) return;
  const name = file.name.toLowerCase();
  loading(true, ["Reading your CV…"]);
  try {
    let text;
    if (name.endsWith(".docx")) text = await readDocx(file);
    else if (name.endsWith(".pdf")) text = await readPdf(file);
    else if (name.endsWith(".txt") || name.endsWith(".md")) text = await file.text();
    else throw new Error("Unsupported file. Use .docx, .pdf, .txt or .md (save old .doc files as .docx first).");
    if (text.trim().length < 100) throw new Error("Couldn't read much text. If it's a scanned PDF, upload the .docx instead.");
    $("#cvText").value = text;
    state.cv = { text, file: file.name, savedAt: new Date().toISOString() };
    store.set("cv", state.cv);
    updateCounts();
    renderCvState();
    $("#fileInfo").textContent = `Loaded ${file.name}: ${text.length.toLocaleString()} characters.`;
    toast("Base CV loaded and saved on this device.");
  } catch (e) {
    toast(e.message, true);
  } finally {
    loading(false);
  }
}

function renderCvState() {
  const has = (state.cv.text || "").length > 200;
  const first = has ? state.cv.text.split("\n").find((l) => l.trim()) : "";
  const html = has
    ? `✅ <div><b>${esc(first.slice(0, 60))}</b><br><span class="hint" style="margin:0">${esc(state.cv.file || "pasted text")} · ${state.cv.text.length.toLocaleString()} chars</span></div>`
    : `⚠️ No base CV yet. <a href="#cv">Add it in Base CV</a>.`;
  ["#cvState", "#cvState2"].forEach((s) => {
    const el = $(s);
    if (el) (el.className = "cvstate" + (has ? " ok" : "")), (el.innerHTML = html);
  });
}
function updateCounts() {
  $("#cvCount").textContent = `${$("#cvText").value.length.toLocaleString()} characters`;
  $("#jobCount").textContent = `${$("#job").value.length.toLocaleString()} characters`;
}

// ================================================================= b) PREP KIT
function showOut(name) {
  state.out = name;
  $$(".pill").forEach((p) => p.setAttribute("aria-selected", String(p.dataset.out === name)));
  ["resume", "cover", "fit"].forEach((n) => ($("#out-" + n).hidden = n !== name));
  $("#docToolbar").style.display = name === "fit" ? "none" : "flex";
  $("#template").style.display = name === "resume" ? "" : "none";
}
const emptyState = (t, s) => `<div class="empty"><img src="/logo.svg" alt=""><h3>${esc(t)}</h3><p>${esc(s)}</p></div>`;

function renderResume(d, template) {
  if (!d) return emptyState("Your tailored resume appears here.", "Paste the job description, then press “Craft resume”.");
  const all = ["summary", "competencies", "experience", "achievements", "education", "certifications", "skills"];
  const order = arr(d.sectionOrder).filter((s) => all.includes(s));
  const seq = [...order, ...all.filter((s) => !order.includes(s))];
  const T = { summary: "Professional Profile", competencies: "Core Competencies", experience: "Professional Experience", achievements: "Honours & Awards", education: "Education", certifications: "Certifications", skills: "Technical Expertise" };
  let h = `<h1>${esc(d.name)}</h1>`;
  if (d.headline) h += `<div class="headline">${esc(d.headline)}</div>`;
  if (arr(d.contact).length) h += `<div class="contact">${arr(d.contact).map(esc).join("  ·  ")}</div>`;
  for (const s of seq) {
    if (s === "summary" && d.summary) h += `<h2>${T[s]}</h2><p>${esc(d.summary)}</p>`;
    else if (s === "competencies" && arr(d.competencies).length) h += `<h2>${T[s]}</h2><ul class="comp">${arr(d.competencies).map((c) => `<li>${esc(c)}</li>`).join("")}</ul>`;
    else if (s === "experience" && arr(d.experience).length) {
      h += `<h2>${T[s]}</h2>`;
      for (const x of arr(d.experience)) {
        h += `<div class="role"><span>${esc(x.title)}</span><span class="period">${esc(x.period)}</span></div>`;
        if (x.org) h += `<div class="org">${esc(x.org)}</div>`;
        if (x.intro) h += `<p>${esc(x.intro)}</p>`;
        if (arr(x.bullets).length) h += `<ul>${arr(x.bullets).map((b) => `<li>${esc(b)}</li>`).join("")}</ul>`;
      }
    } else if (["achievements", "education", "certifications"].includes(s) && arr(d[s]).length) h += `<h2>${T[s]}</h2><ul>${arr(d[s]).map((b) => `<li>${esc(b)}</li>`).join("")}</ul>`;
    else if (s === "skills" && arr(d.skills).length) h += `<h2>${T[s]}</h2><p>${arr(d.skills).map(esc).join(" • ")}</p>`;
  }
  return `<div class="paperwrap"><div class="paper ${template === "ats" ? "ats" : "executive"}" contenteditable="true" spellcheck="true">${h}</div></div>`;
}

function renderCover(d) {
  if (!d) return emptyState("Your cover letter appears here.", "Press “Craft cover letter” once the job description is in.");
  let h = `<div class="sender"><h1>${esc(d.senderName)}</h1><div class="contact">${arr(d.senderContact).map(esc).join("  ·  ")}</div></div>`;
  h += `<p>${esc(d.date || new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }))}</p>`;
  if (arr(d.recipient).length) h += `<p>${arr(d.recipient).map(esc).join("<br>")}</p>`;
  if (d.subject) h += `<p class="subject">${esc(d.subject)}</p>`;
  h += `<p>${esc(d.greeting || "Dear Hiring Manager,")}</p>` + arr(d.paragraphs).map((p) => `<p>${esc(p)}</p>`).join("");
  h += `<p>${esc(d.closing || "Yours sincerely,")}</p><p><b>${esc(d.signature || d.senderName)}</b></p>`;
  return `<div class="paperwrap"><div class="paper letter executive" contenteditable="true" spellcheck="true">${h}</div></div>`;
}

function renderFit(d) {
  const m = d?.match;
  if (!m) return emptyState("Fit analysis appears after you craft a resume.", "Score, matched requirements, gaps and advice.");
  return `<div class="fit">${gauge(m.score, m.verdict)}<div>
    ${d.format ? `<div class="fmt"><b>Format chosen:</b> ${esc(d.format.name)}<br><span class="hint" style="margin:0">${esc(d.format.reason)}</span></div>` : ""}
    <b>You clearly meet</b><div class="chips">${arr(m.matched).map((x) => `<span class="chip ok">✓ ${esc(x)}</span>`).join("") || "—"}</div>
    <b>Gaps (not in your CV, so not added)</b><div class="chips">${arr(m.missing).map((x) => `<span class="chip miss">✗ ${esc(x)}</span>`).join("") || "None flagged"}</div>
    <b>Advice</b>${list(m.advice)}</div></div>`;
}

function renderOutputs() {
  $("#out-resume").innerHTML = renderResume(state.resume, $("#template").value);
  $("#out-cover").innerHTML = renderCover(state.cover);
  $("#out-fit").innerHTML = renderFit(state.resume);
}

async function craft(kinds) {
  const cv = (state.cv.text || "").trim();
  const job = $("#job").value.trim();
  if (cv.length < 200) return (location.hash = "#cv"), toast("Add your base CV first.", true);
  if (job.length < 80) return toast("Paste the job description (at least a few lines).", true);
  const options = { tone: $("#tone").value, length: $("#length").value, notes: $("#notes").value.trim(), company: $("#company").value.trim(), date: new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }) };
  loading(true, ["Locking on…", "Reading the advert…", "Matching your evidence…", "Sharpening bullets…", "Checking the truth guard…"]);
  try {
    const results = await Promise.allSettled(kinds.map((kind) => api("/api/craft", { kind, cv, job, options })));
    const errors = [];
    results.forEach((r, i) => (r.status === "fulfilled" ? (state[kinds[i]] = r.value.doc) : errors.push(r.reason.message)));
    renderOutputs();
    if (!$("#role").value && state.cover?.subject) $("#role").value = state.cover.subject.replace(/^Application for\s*/i, "");
    showOut(kinds.includes("resume") && state.resume ? "resume" : "cover");
    errors.length ? toast(errors.join(" · "), true) : toast("Crafted. Tap the page to fine-tune it.");
    store.set("draft", { resume: state.resume, cover: state.cover, job: $("#job").value, company: $("#company").value, role: $("#role").value });
  } finally {
    loading(false);
  }
}

const paperFor = (kind) => $(`#out-${kind} .paper`);

async function downloadDocx() {
  const kind = state.out === "cover" ? "cover" : "resume";
  const paper = paperFor(kind);
  if (!paper) return toast("Craft a document first.", true);
  const D = window.docx;
  if (!D) return toast("Word export didn't load. Use PDF instead.", true);
  const exec = paper.classList.contains("executive");
  const NAVY = exec ? "0B1F3A" : "000000", ACCENT = exec ? "B5480C" : "000000";
  const kids = [];
  const runs = (el, o = {}) => {
    const out = [];
    const walk = (n, b = false, i = false) => {
      for (const c of n.childNodes) {
        if (c.nodeType === 3) c.textContent && out.push(new D.TextRun({ text: c.textContent, bold: b || o.bold, italics: i || o.italics, color: o.color, size: o.size }));
        else if (c.nodeName === "BR") out.push(new D.TextRun({ break: 1 }));
        else walk(c, b || /^(B|STRONG)$/.test(c.nodeName), i || /^(I|EM)$/.test(c.nodeName));
      }
    };
    walk(el);
    return out;
  };
  for (const el of paper.children) {
    const cls = el.classList;
    if (cls.contains("sender")) {
      kids.push(new D.Paragraph({ children: runs(el.querySelector("h1"), { bold: true, size: 36, color: NAVY }) }));
      const c = el.querySelector(".contact");
      if (c) kids.push(new D.Paragraph({ spacing: { after: 240 }, children: runs(c, { size: 19, color: "4A524D" }) }));
    } else if (el.tagName === "H1") kids.push(new D.Paragraph({ children: runs(el, { bold: true, size: 44, color: NAVY }) }));
    else if (cls.contains("headline")) kids.push(new D.Paragraph({ children: runs(el, { bold: true, size: 23, color: ACCENT }) }));
    else if (cls.contains("contact")) kids.push(new D.Paragraph({ spacing: { after: 160 }, children: runs(el, { size: 19, color: "4A524D" }) }));
    else if (el.tagName === "H2")
      kids.push(new D.Paragraph({ spacing: { before: 240, after: 80 }, border: { bottom: { color: ACCENT, space: 1, style: D.BorderStyle.SINGLE, size: 8 } }, children: [new D.TextRun({ text: el.textContent.toUpperCase(), bold: true, size: 22, color: NAVY, characterSpacing: 20 })] }));
    else if (cls.contains("role")) {
      const [t, p] = el.children;
      kids.push(new D.Paragraph({ spacing: { before: 120 }, tabStops: [{ type: D.TabStopType.RIGHT, position: 9900 }], children: [...runs(t, { bold: true }), new D.TextRun({ text: "\t" }), ...(p ? runs(p, { color: "4A524D" }) : [])] }));
    } else if (cls.contains("org")) kids.push(new D.Paragraph({ children: runs(el, { italics: true }) }));
    else if (el.tagName === "UL" && cls.contains("comp")) kids.push(new D.Paragraph({ spacing: { after: 80 }, children: [new D.TextRun({ text: [...el.children].map((li) => li.textContent.trim()).join("  |  ") })] }));
    else if (el.tagName === "UL") for (const li of el.children) kids.push(new D.Paragraph({ numbering: { reference: "bullets", level: 0 }, spacing: { after: 40 }, children: runs(li) }));
    else if (el.tagName === "P" || el.tagName === "DIV") kids.push(new D.Paragraph({ spacing: { after: 140 }, children: runs(el, cls.contains("subject") ? { bold: true } : {}) }));
  }
  const doc = new D.Document({
    creator: "OpportHunters v2.2",
    styles: { default: { document: { run: { font: "Calibri", size: 21 } } } },
    numbering: { config: [{ reference: "bullets", levels: [{ level: 0, format: D.LevelFormat.BULLET, text: "•", alignment: D.AlignmentType.LEFT, style: { paragraph: { indent: { left: 360, hanging: 260 } } } }] }] },
    sections: [{ properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1000, bottom: 1000, left: 1000, right: 1000 } } }, children: kids }],
  });
  const who = (paper.querySelector("h1")?.textContent || "CV").trim().split(/\s+/).slice(-2).join("_");
  const co = ($("#company").value || "target").trim().replace(/[^\w]+/g, "_").replace(/^_+|_+$/g, "");
  saveBlob(await D.Packer.toBlob(doc), `${who}_${kind === "cover" ? "CoverLetter" : "Resume"}_${co}.docx`);
}

function saveBlob(blob, name) {
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name });
  document.body.appendChild(a);
  a.click();
  setTimeout(() => (URL.revokeObjectURL(a.href), a.remove()), 1000);
}

// ================================================================= HUNT LOG
function saveToLog() {
  if (!state.resume && !state.cover) return toast("Craft something first.", true);
  const m = state.resume?.match || {};
  state.log.unshift({
    id: Date.now().toString(36),
    savedAt: new Date().toISOString(),
    company: $("#company").value.trim() || "—",
    role: $("#role").value.trim() || state.resume?.headline || "—",
    score: m.score ?? null,
    verdict: m.verdict || "",
    status: "Drafted",
    url: safeUrl($("#jobUrl").value.trim()),
    job: $("#job").value,
    resume: state.resume,
    cover: state.cover,
    resumeHtml: paperFor("resume")?.innerHTML || "",
    coverHtml: paperFor("cover")?.innerHTML || "",
  });
  if (store.set("log", state.log)) toast("Saved to Hunt Log.");
}
const vClass = (v, s) => ((v || "").toLowerCase().startsWith("very") || s >= 75 ? "vh" : v === "High" || s >= 55 ? "h" : v === "Mid" || s >= 35 ? "m" : "l");
function renderLog() {
  $("#logEmpty").style.display = state.log.length ? "none" : "block";
  $("#logBody").innerHTML = state.log
    .map(
      (e) => `<tr data-id="${esc(e.id)}"><td>${new Date(e.savedAt).toLocaleDateString()}</td>
      <td>${e.url ? `<a href="${esc(e.url)}" target="_blank" rel="noopener">${esc(e.company)}</a>` : esc(e.company)}</td><td>${esc(e.role)}</td>
      <td>${e.score != null ? `<span class="badge ${vClass(e.verdict, e.score)}">${esc(e.score)}</span>` : "—"}</td>
      <td><select data-act="status">${["Drafted", "Applied", "Interview", "Offer", "Rejected", "Withdrawn"].map((s) => `<option ${s === e.status ? "selected" : ""}>${s}</option>`).join("")}</select></td>
      <td style="white-space:nowrap"><button class="btn small" data-act="open">Open</button> <button class="btn small ghost danger" data-act="del">✕</button></td></tr>`
    )
    .join("");
}

// ================================================================= WIRE UP
function wireApp() {
  window.addEventListener("hashchange", () => {
    if (/reset=/.test(location.hash)) return showAuth("reset");
    route();
  });
  $$(".chips-select .chipbtn").forEach((b) => b.addEventListener("click", () => b.classList.toggle("on")));

  $("#radarGo").addEventListener("click", () => runRadar(false));
  $("#radarRefresh").addEventListener("click", () => runRadar(true));
  $("#landGo").addEventListener("click", () => runLandscape(false));
  $("#landRefresh").addEventListener("click", () => runLandscape(true));
  $("#healthGo").addEventListener("click", runHealth);

  // base CV
  const drop = $("#drop"), file = $("#file");
  drop.addEventListener("click", () => file.click());
  file.addEventListener("change", () => handleFile(file.files[0]));
  ["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => (e.preventDefault(), drop.classList.add("over"))));
  ["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => (e.preventDefault(), drop.classList.remove("over"))));
  drop.addEventListener("drop", (e) => handleFile(e.dataTransfer.files[0]));
  $("#cvText").addEventListener("input", updateCounts);
  $("#saveCv").addEventListener("click", () => {
    const text = $("#cvText").value.trim();
    if (text.length < 200) return toast("That CV looks too short.", true);
    state.cv = { text, file: state.cv.file || "pasted text", savedAt: new Date().toISOString() };
    store.set("cv", state.cv);
    renderCvState();
    toast("Base CV saved.");
  });
  $("#clearCv").addEventListener("click", () => {
    if (!confirm("Remove the base CV from this device?")) return;
    state.cv = { text: "" };
    store.del("cv");
    $("#cvText").value = "";
    updateCounts();
    renderCvState();
  });

  // prep kit
  $("#job").addEventListener("input", updateCounts);
  $$(".pill").forEach((p) => p.addEventListener("click", () => showOut(p.dataset.out)));
  $("#fetchJob").addEventListener("click", async () => {
    const url = $("#jobUrl").value.trim();
    if (!url) return toast("Paste a job URL first.", true);
    loading(true, ["Tracking the advert…"]);
    try {
      const r = await api("/api/fetch-job", { url });
      $("#job").value = r.text;
      if (!$("#role").value && r.title) $("#role").value = r.title.split(/[|\-–]/)[0].trim().slice(0, 80);
      updateCounts();
      toast("Advert pulled in. Trim anything irrelevant before crafting.");
    } catch (e) {
      toast(e.message, true);
    } finally {
      loading(false);
    }
  });
  $("#craftResume").addEventListener("click", () => craft(["resume"]));
  $("#craftCover").addEventListener("click", () => craft(["cover"]));
  $("#craftBoth").addEventListener("click", () => craft(["resume", "cover"]));
  $("#template").addEventListener("change", () => {
    const p = paperFor("resume");
    if (p) p.className = `paper ${$("#template").value === "ats" ? "ats" : "executive"}`;
  });
  $("#dlDocx").addEventListener("click", () => downloadDocx().catch((e) => toast("Export failed: " + e.message, true)));
  $("#printPdf").addEventListener("click", () => {
    const p = paperFor(state.out === "cover" ? "cover" : "resume");
    if (!p) return toast("Craft a document first.", true);
    p.classList.add("printing");
    window.print();
    setTimeout(() => p.classList.remove("printing"), 500);
  });
  $("#copyText").addEventListener("click", async () => {
    const p = paperFor(state.out === "cover" ? "cover" : "resume");
    if (!p) return toast("Craft a document first.", true);
    try {
      await navigator.clipboard.writeText(p.innerText);
      toast("Copied.");
    } catch {
      toast("Clipboard blocked. Select the text and copy manually.", true);
    }
  });
  $("#saveLog").addEventListener("click", saveToLog);

  // log
  $("#logBody").addEventListener("click", (ev) => {
    const tr = ev.target.closest("tr[data-id]");
    if (!tr) return;
    const i = state.log.findIndex((e) => e.id === tr.dataset.id);
    const e = state.log[i];
    if (ev.target.dataset.act === "del") {
      if (!confirm("Delete this entry?")) return;
      state.log.splice(i, 1);
      store.set("log", state.log);
      renderLog();
    } else if (ev.target.dataset.act === "open") {
      state.resume = e.resume;
      state.cover = e.cover;
      $("#company").value = e.company === "—" ? "" : e.company;
      $("#role").value = e.role === "—" ? "" : e.role;
      $("#job").value = e.job || "";
      $("#jobUrl").value = e.url || "";
      renderOutputs();
      if (e.resumeHtml && paperFor("resume")) paperFor("resume").innerHTML = e.resumeHtml;
      if (e.coverHtml && paperFor("cover")) paperFor("cover").innerHTML = e.coverHtml;
      updateCounts();
      location.hash = "#prep";
      showOut(e.resume ? "resume" : "cover");
    }
  });
  $("#logBody").addEventListener("change", (ev) => {
    const e = state.log.find((x) => x.id === ev.target.closest("tr[data-id]")?.dataset.id);
    if (e) (e.status = ev.target.value), store.set("log", state.log);
  });
  $("#exportLog").addEventListener("click", () => saveBlob(new Blob([JSON.stringify(state.log, null, 2)], { type: "application/json" }), `opporthunters-${USER}-log-${new Date().toISOString().slice(0, 10)}.json`));
  $("#importLog").addEventListener("change", async (ev) => {
    try {
      const data = JSON.parse(await ev.target.files[0].text());
      if (!Array.isArray(data)) throw new Error("Not a Hunt Log export");
      const ids = new Set(state.log.map((e) => e.id));
      state.log = [...data.filter((e) => e && e.id && !ids.has(e.id)), ...state.log];
      store.set("log", state.log);
      renderLog();
      toast(`Imported ${data.length} entries.`);
    } catch (e) {
      toast("Import failed: " + e.message, true);
    }
  });
}

async function boot() {
  wireAuth();
  wireApp();
  if (/reset=/.test(location.hash)) return showAuth("reset");
  try {
    const me = await api("/api/me");
    await enterApp(me.user);
  } catch {
    showAuth("login");
  }
}
boot();
