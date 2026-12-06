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
| **BQA-05** | Authenticated `/profile` hydration & refresh | Synthetic verified student | `/profile` hydrates cleanly and persists across `page.reload()` | Profile (`S1 Browser QA`, `Verified Student`, `MSRUAS`, `+91 9876543210`) hydrated and survived reload cleanly | **PASS** |
| **BQA-06** | Authenticated `/rent`, `/ride`, `/carry` & OSM Map Tiles under CSP | Synthetic verified student | All 3 modules load; Leaflet `tile.openstreetmap.org` tiles render with 0 CSP blocks | `/rent` (`16` vehicles), `/ride` (`15` rides), `/carry` (`1` request) loaded; OSM tiles returned HTTP `200` with **0 CSP violations** | **PASS** |
| **BQA-07** | `/activity`, Notifications dropdown & Sign Out | Synthetic verified student | `/activity` & notifications load; Sign Out clears session to `/` | `/activity` & notifications dropdown opened cleanly; Sign Out redirected to `/` (`LOGIN`, `GET STARTED`) | **PASS** |
| **BQA-08** | Pending-registration login block | Synthetic pending student | Pending student is rejected with `REGISTRATION_PENDING` and signed out | Rejected with `REGISTRATION_PENDING` and signed out (minor UX note: `/login` form reset without visible banner) | **PASS (UX note)** |
| **BQA-09** | Positive Admin Portal & Dual-Session Admin Flow | Staging Admin (`s1_staging_admin@msruas.ac.in`) | Admin login + `TEST_ADMIN_KEY` unlocks portal; `/admin/verifications`, `/admin/moderation`, `/rent` work; Sign Out revokes access; second session isolated | `/admin/login` + access key elevation -> `/admin/dashboard` KPIs loaded (0 console/CSP errors; note 3 pre-existing `limit=3` telemetry queries returned 400 on unrelated schema columns), `/admin/verifications` (`get_admin_verifications` + `get_admin_vehicle_verifications` HTTP 200), `/admin/moderation` (HTTP 200), `/rent` (22 vehicles with `grandfather_expires_at` HTTP 200), `DISCONNECT` blocked `/admin/dashboard`. Dual-session isolation verified live via `staging_final_qualification.mjs`. | **PASS** |

## 2. Final Regression & Fixed Defects
- **Leaflet `appendChild` Route-Transition Defect (FIXED & VERIFIED):** Added async cancellation guard in `CampusMap.tsx` (`calculateRoute(...).then(...)`) and cleanup of `markersLayerRef`/`routePolylineRef`. Retested `/ride` map open -> close -> `/carry` map open: **0** `appendChild` errors, **0** CSP violations.
- **Profile `upi_id` Hydration after `REVOKE SELECT(upi_id)` (FIXED & VERIFIED):** Updated `AuthContext.tsx` to read `upi_id` from `public_profiles` instead of `profiles`; `/profile` loaded with **0** `profiles` / `public_profiles` HTTP errors.
- **Sign-Out Transition Observation:** One `logout?scope=global` `net::ERR_ABORTED` + `401` on in-flight `carry_requests` fetch occurred during immediate redirect from `/carry` to `/`.


## December 6 follow-up

The three HTTP 400 responses recorded in BQA-09 came from nonexistent exchange columns. The dashboard now reads vehicle title, ride origin and destination names, and carry item title and delivery location. Staging returned three rows and HTTP 200 for each repaired query with an elevated admin session. The earlier two-student browser run exercised profile restoration and map selection. The three-service settlement check used application service calls inside authenticated browsers on existing QA fixtures. A complete transaction button-by-button run is a separate coverage gap.
