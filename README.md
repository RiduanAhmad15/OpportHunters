<p align="center"><img src="public/logo.svg" width="120" alt="OpportHunters crosshair logo"></p>

# OpportHunters v2.2

**Lock on. Tailor. Apply.** A private job-hunting app on Cloudflare Workers.
*Developed by MohdRiduan.*

| | Feature | What it does |
|---|---|---|
| 🎯 | **Job Radar** | One button scans for strong, relevant openings, with Singapore first, then Dubai/UAE and overseas. Each listing gets a fit score, a verdict, the main gap and a link, plus **Prep for this**. |
| 📝 | **Prep Kit** | Paste the job description you picked to craft a **tailored resume** and **cover letter** from your base CV. You can edit the result, then export it as .docx or PDF. |
| 📊 | **Weekly Landscape** | A briefing on this week's hiring market: who's hiring, hot roles, skills in demand, watch-outs and actions for you. It's cached for the week. |
| 🩺 | **CV Health Check** | Is your CV relevant today? You get a score, strengths, missing keywords, dated phrasing, certifications to get, ATS and typo issues, and quick fixes. |

There's also a sign-in page for two users (`ridlearn`, `ridwork`), password reset by email, a Base CV store that's private to each user and browser, a Hunt Log, and an installable app (add it to your phone's home screen).

**Truth guard:** the AI may only re-order, re-word and emphasise what's already in your CV. It never invents titles, dates, certifications or metrics. Anything an advert asks for that your CV doesn't show is listed as a gap.

---

## Security model
- **Sign-in is checked on the server.** Passwords are stored only as salted PBKDF2-SHA256 hashes, never in plain text. A session is a signed, HttpOnly, Secure, SameSite=Strict cookie that lasts 7 days.
- **Lockout:** after 6 failed sign-ins from one IP address, sign-in is blocked for 15 minutes.
- **Forgot password:** emails a one-time link, valid for 30 minutes, to the owner inbox (`RESET_EMAIL`). Resetting the password signs out that user's other sessions.
- **Change the initial password** with "Forgot password" once email is set up. Both users start with the same password.
- Your CV, Hunt Log and drafts stay in your browser, separately for each user. The server only sees your CV or a job advert when you press a button, and doesn't store them. The only things kept on the server are password hashes, reset tokens and the weekly and daily result caches, all in KV.

---

## Deploy with no terminal (Cloudflare dashboard)

`dist/opporthunters-worker.js` is the whole app in one file.

**1. Create the Worker**
1. Go to **Workers & Pages → Create → Start with Hello World**, name it `opporthunters`, and click **Deploy**.
2. Click **Edit code**. Select everything in `worker.js`, paste in `dist/opporthunters-worker.js`, and click **Deploy**.

**2. Bindings** (open the Worker, then **Settings → Bindings → Add binding**)
| Type | Name | Value |
|---|---|---|
| Workers AI | `AI` | (none) |
| KV namespace | `OH_KV` | `opporthunters-kv` (already created in your account) |
| Send email | `SEND_EMAIL` | (none). Needs Email Routing, see step 4 |

**3. Variables and secrets** (**Settings → Variables and Secrets → Add**)
| Type | Name | Value |
|---|---|---|
| **Secret** | `SESSION_SECRET` | any long random string, e.g. 40+ random characters. **Required.** |
| **Secret** | `ANTHROPIC_API_KEY` | your key from console.anthropic.com. **Needed for live job search, the weekly briefing and the market-based CV check.** |
| Text | `MAIL_FROM` | `noreply@listedin.org` (or any address on your Email Routing domain) |
| Text | `RESET_EMAIL` | the owner inbox that receives reset links |

**4. Email for password reset**
1. Go to **listedin.org → Email → Email Routing → Get started / Enable**. This adds the email DNS records automatically.
2. Under **Destination addresses**, add your owner inbox and click the verification link Cloudflare emails you.
3. If you added the email-spoofing protection records earlier (SPF `-all` and null MX), Email Routing replaces them with its own MX and SPF. Accept its records and keep your DMARC record.

**5. Open your app**
- At `https://opporthunters.<your-subdomain>.workers.dev`, or add a custom domain: **Settings → Domains & Routes → Add → Custom domain**, e.g. `hunt.listedin.org`.
- The bottom-left corner shows the engine: 🟢 **Claude + live web search**, or 🟡 **Workers AI**, which has no live search. On Workers AI, Job Radar shows quick-search links to the job boards instead of scored listings.

**Without an Anthropic key**, everything still works except live search. The Prep Kit uses Workers AI (free daily allowance), and the Weekly Landscape and CV Health Check run on general AI knowledge and say so on screen.

**Running costs** (approximate): Workers, KV and Email Routing fit in the free tiers. With Claude, each Job Radar or briefing run is typically a few US cents of tokens plus web searches at about $10 per 1,000 searches. Results are cached (Job Radar for 6 hours per search, the briefing for the week) to keep this low.

---

## Deploy with Wrangler (terminal)
```bash
npm install
npx wrangler login
npx wrangler secret put SESSION_SECRET
npx wrangler secret put ANTHROPIC_API_KEY     # recommended
# set MAIL_FROM and RESET_EMAIL in wrangler.toml [vars] or the dashboard
npm run deploy
```
`wrangler.toml` already points at the `opporthunters-kv` namespace.

## Develop locally
```bash
npm run local   # http://localhost:8787. Mock AI, in-memory KV, reset emails printed to the terminal
npm test        # worker self-tests: auth, lockout, reset, caching, all four features
npm run build:single   # regenerate dist/opporthunters-worker.js after editing source files
```

### Where to tweak
- **AI prompts and truth guard:** `src/worker.js`, in `GUARDRAILS`, `jobRadar`, `landscape` and `cvCheck`
- **Users:** `DEFAULT_USERS` in `src/worker.js`. To add a user, generate a hash with `hashPassword()`.
- **Regions and job boards:** `REGION_LABEL` and `searchLinks()` in `src/worker.js`
- **Look and feel:** `public/styles.css` (colour variables at the top)

## Version history
- **v2.2:** sign-in (2 users), password reset by email, Job Radar, Weekly Landscape, CV Health Check, a new app layout with a mobile bottom bar, and installable-app support
- **v2.0:** Cloudflare app with CV upload, tailored resume and cover letter, Fit analysis, .docx/PDF export and Hunt Log
- **v1:** single-page job-match assessor
