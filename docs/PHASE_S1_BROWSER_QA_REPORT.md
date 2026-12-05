# ZENWAY — Phase S1 Browser QA & CSP Verification Report

- **Target Tested:** Integrated B2/B3 + S1 build (`feat/b2-b3-s1-integration-rc` @ `f43e722`) served with `vercel.json` security headers on `http://127.0.0.1:4173` against `uzazqbxexdawcumrwfbm` (`ZENWAY Staging`).
- **Browser Automation:** Antigravity `browser` subagent (Chromium headless), host-verified origin `http://127.0.0.1:4173`, `blocked_origins: none`.

## 1. Test Case Matrix

| ID | Feature / Scenario | Role | Expected Behavior | Actual Observed Behavior | Result |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **BQA-01** | Landing page (`/`) & Geist fonts | `anon` | Renders hero, 3-service cards, workflow, safety, footer; HTTP 200 | All sections & `.woff2` fonts loaded HTTP 200; 0 console/CSP errors | **PASS** |
| **BQA-02** | Strict CSP `script-src 'self'` & `/theme-init.js` | `anon` | Theme toggle persists across reload without `'unsafe-inline'` | `/theme-init.js` loaded HTTP 200; Dark theme persisted across reload; 0 CSP violations | **PASS** |
| **BQA-03** | Desktop (`1280x800`) & Mobile (`390x844`) layout | `anon` | Clean responsive layout, zero horizontal overflow | Verified on `/`, `/login`, `/register` (`body` 375.2px–390.4px) | **PASS** |
| **BQA-04** | Unauthenticated exchange route guard | `anon` | Redirect to `/login?redirect=...`; Supabase REST allowed by CSP | `/rent`, `/ride`, `/carry` fired Supabase `200` requests and redirected to `/login` | **PASS** |
| **BQA-05** | Authenticated `/profile` hydration & refresh | Synthetic verified student | `/profile` hydrates cleanly and persists across `page.reload()` | Profile (`S1 Browser QA`, `Verified Student`, `MSRUAS`, `+91 9876543210`) hydrated and survived reload cleanly | **PASS** |
| **BQA-06** | Authenticated `/rent`, `/ride`, `/carry` & OSM Map Tiles under CSP | Synthetic verified student | All 3 modules load; Leaflet `tile.openstreetmap.org` tiles render with 0 CSP blocks | `/rent` (`16` vehicles), `/ride` (`15` rides), `/carry` (`1` request) loaded; OSM tiles returned HTTP `200` with **0 CSP violations** | **PASS** |
| **BQA-07** | `/activity`, Notifications dropdown & Sign Out | Synthetic verified student | `/activity` & notifications load; Sign Out clears session to `/` | `/activity` & notifications dropdown opened cleanly; Sign Out redirected to `/` (`LOGIN`, `GET STARTED`) | **PASS** |
| **BQA-08** | Pending-registration login block | Synthetic pending student | Pending student is rejected with `REGISTRATION_PENDING` and signed out | Rejected with `REGISTRATION_PENDING` and signed out (minor UX note: `/login` form reset without visible banner) | **PASS (UX note)** |
| **BQA-09** | Positive Admin Portal & Dual-Session Admin Browser Flow | Authorized Admin | Admin login + `TEST_ADMIN_KEY` unlocks portal; second session isolated | Blocked in browser: `TEST_ADMIN_PASS` & `TEST_ADMIN_KEY` are empty in `.env.test.local`/`.env.test.example` (covered at DB/RPC layer by `staging_lockout_verify.mjs` 4/4 PASS) | **BLOCKED (Missing Admin Credentials)** |

## 2. Minor Console / Network Observations (Non-Security)
- **1 Console Error on Route Transition:** `Uncaught (in promise) TypeError: Cannot read properties of undefined (reading 'appendChild')` observed once when closing `/ride` `Carpool Route Visualization` map modal and navigating to `/carry` (async Leaflet DOM mount after modal unmount).
- **Sign-out Redirect Abort:** `POST .../auth/v1/logout?scope=global` returned `HTTP 204` with a duplicate/in-flight `net::ERR_ABORTED` during immediate redirect to `/`.
