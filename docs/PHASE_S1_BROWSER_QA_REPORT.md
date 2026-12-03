# ZENWAY — Phase S1 Browser QA & CSP Verification Report

- **Target Tested:** Integrated B2/B3 + S1 build (`feat/b2-b3-s1-integration-rc`) served with `vercel.json` security headers on `http://127.0.0.1:4173` against `uzazqbxexdawcumrwfbm` (`ZENWAY Staging`).
- **Browser Automation:** Antigravity `browser` subagent (`CHROME` / Chromium headless), host-verified origin `http://127.0.0.1:4173`, `blocked_origins: none`.

## 1. CSP & Security Header Verification
- **Strict `script-src 'self'`:** `/theme-init.js` loaded with HTTP `200` on initial load and reloads; toggling Light/Dark theme persisted across reload with **0 CSP violations** and **0 JS console errors**.
- **Supabase Integration under CSP:** `OPTIONS` + `GET` requests to `https://uzazqbxexdawcumrwfbm.supabase.co/rest/v1/` (`vehicles`, `vehicle_images`, `rides`, `campus_localities`, `carry_requests`) succeeded with HTTP `200` and zero CSP blocks.
- **Fonts & Local Assets:** Geist `.woff2` fonts, `index-*.css`, and local `/assets/img/*.jpg` loaded with HTTP `200`.

## 2. Route & Responsive Coverage
| Area | Viewport(s) | Result | Notes |
| :--- | :--- | :--- | :--- |
| Home Landing (`/`) | `1280x800`, `390x844` | **PASS** | Intro animation, hero, 3-service cards, workflow, safety, footer, and mobile bottom dock rendered with zero horizontal overflow (`body` `375.2px`). |
| Theme Toggle | `1280x800` | **PASS** | Switched `light` -> `dark`, persisted across reload via `/theme-init.js`. |
| Sign In (`/login`) | `1280x800`, `390x844` | **PASS** | Form and `Campus Administrator Portal` link rendered cleanly (`body` `390.4px`). |
| Register (`/register`) | `1280x800`, `390x844` | **PASS** | Single-column mobile stacking (`body` `375.2px`), zero clipping. |
| Exchange Routes (`/rent`, `/ride`, `/carry`) | `1280x800` | **PASS (Auth-Gated)** | Fired Supabase REST queries (`200`), then redirected unauthenticated session to `/login?redirect=...`. |
| Authenticated Multi-Session & Map Tile Runtime | — | **UNVERIFIED IN BROWSER** | Auth-gated exchange maps (`tile.openstreetmap.org` / `router.project-osrm.org`), authenticated RENT/RIDE/CARRY flows, and dual-session admin UI were not interactively driven in browser here (covered by SQL/RPC staging checks & B2/B3 prior browser QA). |
