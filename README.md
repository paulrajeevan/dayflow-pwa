# DayFlow Hub — Passkey-Protected Personal Productivity PWA

Your private, installable Progressive Web App running on **Cloudflare Workers + D1 + Workers Static Assets** (with an optional local Node/SQLite server in `server/`).

**Live URL:** `https://dayflow-pwa.paulrajeevannimal.workers.dev`

## What's Inside
- **Passkey Login (WebAuthn/FIDO2):** Windows Hello, Touch ID, Face ID, Android fingerprint, or hardware security key.
- **Daily Journal Documents (`Docs`):** Browse, read, edit, create, and run **Finalise Day** inside Google Drive folder `1I8e9Xtlv6KBp5b19hhSgzqZCZNQlNjv0`.
- **Keep-Style Notes Workspace (`Notes`):** Daily `Journal Notes - [Month Day, Year]`, Gemini polish (`STEM club` → `STEAM club`), Paste & Google Takeout `.json` import, Drive sync, and 1-click **Finalise**.
- **Budget Tracker Sheet (`Budget`):** Live two-way manager for `1cCv6HQvKx1ouTVA61VUCWixYDHrE-4l-1LgwjAMOcoY` (`LKR / Rs.`) with formula-safe Planned Budget editing (`SUMIFS`/`SUM`/`SPARKLINE` protected).
- **Rapid Teach:** 1–3 min break micro-lessons pulled dynamically from your notes, reviews, and profile without repeating topics.

> **Why Keep Notes uses a Keep-style board + import:** Google restricts the official Google Keep API exclusively to Enterprise Google Workspace accounts (`@gmail.com` consumer accounts get `Error 400: invalid_scope`).

---

## Cloudflare Production Secrets (One-Time Setup)

`ENCRYPTION_SECRET` is already set on the Worker. To enable Google Docs/Drive/Sheets sync and Gemini AI on Cloudflare, run these commands (you will be prompted securely for each value):

```powershell
npx.cmd wrangler secret put GOOGLE_CLIENT_ID --name dayflow-pwa
npx.cmd wrangler secret put GOOGLE_CLIENT_SECRET --name dayflow-pwa
npx.cmd wrangler secret put GEMINI_API_KEY --name dayflow-pwa
```

### Google Cloud OAuth 2.0 Setup
1. Open [Google Cloud Console](https://console.cloud.google.com/) and enable:
   - **Google Drive API**
   - **Google Docs API**
   - **Google Sheets API**
2. Under **OAuth consent screen**, add your `@gmail.com` as a Test User.
3. Under **Credentials → OAuth client ID → Web application**:
   - Authorized JavaScript origins:
     - `https://dayflow-pwa.paulrajeevannimal.workers.dev`
     - `http://localhost:5173`
   - Authorized redirect URIs (exact match):
     - `https://dayflow-pwa.paulrajeevannimal.workers.dev/api/google/callback`
     - `http://localhost:4000/api/google/callback`
4. Open `https://dayflow-pwa.paulrajeevannimal.workers.dev`, register your Passkey, then open **Settings → Connect Google**.

---

## CI/CD Pipeline

- **CI (`.github/workflows/ci.yml`):** Runs on every `push` and `pull_request` to `main`:
  - `client`: installs, typechecks, builds PWA, and verifies `index.html`, `manifest.webmanifest`, and `sw.js`.
  - `server`: installs and compiles the local Node/Express backend.
  - `worker`: validates D1 SQL migrations (`npm run check:migrations`), typechecks the Cloudflare Worker, and runs `npx wrangler deploy --dry-run`.
- **CD (Cloudflare Workers Builds + `.github/workflows/cd.yml`):**
  - Pushes to `main` automatically build and deploy via **Cloudflare Workers Builds** (no double-deploys).
  - After push, GitHub Actions waits briefly for rollout and runs `scripts/smoke-test.mjs` against `https://dayflow-pwa.paulrajeevannimal.workers.dev`.
  - Optional manual deploy from GitHub Actions: trigger **CD Verify & Manual Deploy** with `run_deploy = true` after adding `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets (also applies remote D1 migrations automatically).
- **Dependabot (`.github/dependabot.yml`):** Weekly dependency update PRs for root, `client`, `server`, and `github-actions`.

### Useful Commands
```powershell
npm.cmd run check              # Full local CI check (client + worker + migrations + server + dry-run)
npm.cmd run check:migrations   # Validate worker/migrations/*.sql in-memory
npm.cmd run db:migrate:remote  # Apply pending D1 migrations to production
npm.cmd run smoke              # Probe live production endpoints
```

---

## Local Development

### Option A: Cloudflare Workers local dev
```powershell
npm.cmd run build
npx.cmd wrangler dev
```

### Option B: Express + Vite dev servers
```powershell
npm.cmd run dev
```
- Frontend PWA: `http://localhost:5173`
- Express API: `http://localhost:4000`
