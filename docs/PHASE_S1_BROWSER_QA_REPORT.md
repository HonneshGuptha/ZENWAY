# ZENWAY — Phase S1 Browser QA & CSP Verification Report

- **Target Tested:** Integrated B2/B3 + S1 build (`feat/b2-b3-s1-integration-rc`) served with `vercel.json` security headers on `http://127.0.0.1:4173` against `uzazqbxexdawcumrwfbm` (`ZENWAY Staging`).
- **Browser Automation:** Antigravity `browser` subagent (Chromium headless), host-verified origin `http://127.0.0.1:4173`, `blocked_origins: none`.

## 1. Test Case Matrix

| ID | Feature / Scenario | Role | Expected Behavior | Actual Observed Behavior | Result |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **BQA-01** | Landing page (`/`) & Geist fonts | `anon` | Renders hero, 3-service cards, workflow, safety, footer; HTTP 200 | All sections & `.woff2` fonts loaded HTTP 200; 0 console/CSP errors | **PASS** |
| **BQA-02** | Strict CSP `script-src 'self'` & `/theme-init.js` | `anon` | Theme toggle persists across reload without `'unsafe-inline'` | `/theme-init.js` loaded HTTP 200; Dark theme persisted across reload; 0 CSP violations | **PASS** |
| **BQA-03** | Desktop (`1280x800`) & Mobile (`390x844`) layout | `anon` | Clean responsive layout, zero horizontal overflow | Verified on `/`, `/login`, `/register` (`body` 375.2px–390.4px) | **PASS** |
| **BQA-04** | Unauthenticated exchange route guard | `anon` | Redirect to `/login?redirect=...`; Supabase REST allowed by CSP | `/rent`, `/ride`, `/carry` fired Supabase `200` requests and redirected to `/login` | **PASS** |
| **BQA-05** | Authenticated login, `/activity`, `/verification-status`, Sign Out | Synthetic student | Login succeeds; activity & verification status load; Sign Out clears session | Login succeeded; `/activity` & `/verification-status` loaded (`200`); Sign Out returned to `/` | **PASS** |
| **BQA-06** | Unverified student exchange gate | Synthetic unverified student | `/rent`, `/ride`, `/carry` redirect to `/verify-student` | All three redirected to `/verify-student` as expected | **PASS** |
| **BQA-07** | `/profile` direct navigation during auth settle | Synthetic student | Profile page loads or redirects cleanly | Observed `"Loading student profile..."` + `401` on `profiles` during direct full-page `goto('/profile')` settle | **PARTIAL / AUTH-SETTLE** |
| **BQA-08** | Live OSM map tiles (`tile.openstreetmap.org`) & dual-session admin UI | Verified student / Admin | Map tiles render under CSP; second admin session prompts for key | `tile.openstreetmap.org` verified in CSP `img-src` header; live map & dual-session admin UI unexercised in browser (covered by SQL/RPC tests) | **UNVERIFIED IN BROWSER** |
