# ZENWAY — Phase S1 Release Readiness & Integration Summary

## 1. Verdict: **READY FOR OWNER REVIEW (Staging Fully Qualified; Live Brevo Delivery & Production Rollout Pending Owner Approval)**

- **B1 Security Hotfix Branch (`fix/phase-s1-security-hardening`):** Includes `20261204000001` through `20261205232501` (`40` migrations on B1+S1 path).
- **Integrated B2/B3 + S1 Candidate (previous qualification at `4b7be1b`):** `npm run verify` **PASS** (`eslint .` **0 errors** / 215 warnings, `23` test files / `304` tests passed, `45/45` migrations OK, `tsc -b && vite build` `4.59s`).
- **PR #2 Reconciliation:** Actual GitHub **PR #2** is `release/b2-b3-rent-ride-carry-rc` at `4c16bb1` (not `chore/workflow-v2-setup`). `feat/b2-b3-s1-integration-rc` cleanly integrates `4c16bb1`, the staged Dec 3 maintenance protections (`20261203000001`–`20261203000002`), and Phase S1 (`20261204000001`–`20261205232501`).
- **Staging (`uzazqbxexdawcumrwfbm`, PostgreSQL 17.12.0.002):** `45/45` migrations and `notify-exchange` Edge Function deployed and verified live: **42/42** security/lockout/audit checks, **17/17** E2E transactions, **14/14** final qualification checks (admin provisioning, `grandfather_expires_at` RentPage browse, `vehicles.registration_number` `42501`, `vehicle_compliance_details` scoping, dual-session isolation, and PostgreSQL `claim_notification_dispatch` fencing/retries/`unknown`), plus full positive Admin Portal (`BQA-09`) and `/rent` browser QA.

## 2. Migration & Upgrade Compatibility Reconciliation
| Environment / Branch | Migration Count | Exact Sequence | Status |
| :--- | :--- | :--- | :--- |
| **Production (`laqkpxmxwtjqjcmucygt`)** | `35` | `20261110000001`–`20261127000001` (B1) | Untouched |
| **`fix/phase-s1-security-hardening`** | `40` | B1 (`35`) + S1 (`20261204000001`, `20261205123307`, `20261205224501`, `20261205231501`, `20261205232501`) | Validated |
| **Staging (`uzazqbxexdawcumrwfbm`)** | `45` | B1 (`35`) + B2/B3 (`20261129`–`20261201`) + `20261203*` (`2`) + S1 (`5`: `20261204000001`–`20261205232501`) | Applied & Verified Live |
| **`feat/b2-b3-s1-integration-rc`** | `45` | Dec 5 staging baseline, 45 migrations | Validated (`45/45`, `npm run verify` PASS) |

- **Upgrade Path 1 (`B1 -> B2/B3 -> S1`):** Executed and verified live on `uzazqbxexdawcumrwfbm`.
- **Superseded static assessment of upgrade path 2 (`B1 -> S1 -> B2/B3`):** Verified statically (`20261204000001`–`20261205232501` sort strictly after `20261201000001`, and B2/B3 migrations do not overwrite any Phase S1 objects).

## 3. Residual Risks & Required Owner Actions Before Production
1. **Live Brevo Email Delivery (`UNVERIFIED` on staging):** Controlled-transport tests (`src/test/phase-s1-webhook-delivery.test.js`, 5/5 PASS) and live PostgreSQL `claim_notification_dispatch` concurrency/fencing/retry/`unknown` checks (`4/4` PASS) verify dispatch safety; live Brevo delivery requires provisioning real Vault (`notify_exchange_webhook_secret`, `notify_exchange_url`) & Edge Function secrets (`NOTIFY_EXCHANGE_WEBHOOK_SECRET`, `APP_URL`, `BREVO_SENDER_EMAIL`, `BREVO_API_KEY`).
2. **Pre-existing UI Telemetry Note (`AdminDashboardPage`):** During `BQA-09`, 3 background `limit=3` telemetry queries (`carry_requests.dropoff_location`, `rental_requests->vehicles.model`, `rides.origin`) returned HTTP `400` due to schema column mismatches (non-security UI query; core KPIs and `/admin/verifications` / `/admin/moderation` loaded cleanly).
3. **Production Admin Key Coordination:** Before enabling `app.settings.force_admin_key_invalidation = 'true'` on production, provision a strong out-of-band key via `provision_admin_access_key()` (without printing/committing secrets).
4. **Repository & Deployment Hygiene (Owner Approval Required):**
   - Review `fix/phase-s1-security-hardening` and `feat/b2-b3-s1-integration-rc`.
   - Reconcile primary checkout (`2742d88` + uncommitted UI work) onto a feature branch before fast-forwarding `main`.
   - Deploy `notify-exchange` + Vault secrets + `20261204000001`–`20261205232501` (and B2/B3 migrations if merging PR #2) lockstep with merging to `main` (Vercel auto-deploy).


## December 6 precision closure

The executable replay found an order dependency in `rental_requests_update_lifecycle` and `carry_requests_update_parties`. B3 restored role-only admin access when applied last. S1 restored older participant transitions when applied last. Release-only migration `20261206113845_reconcile_s1_b3_lifecycle_policies.sql` preserves B3 transitions and requires an active admin session. Apply it after both feature sets. Staging history now contains 46 versions. Both policy predicates were inspected after the push.

Both upgrade orders executed against isolated embedded PostgreSQL databases and produced identical definitions and ACLs for 292 public functions and 99 policies. Replay included real pgcrypto and btree_gist, stub Supabase Auth/Storage infrastructure and an inert network transport. Building the B1 fixture required substituting the explicit type grant from `20261110000013` for the invalid historical `GRANT USAGE ON ALL TYPES` at `20261110000012`, line 656. The existing B1 upgrade is covered. A pristine install of the untouched historical files still stops at that line.

Dashboard queries were corrected in `src/pages/admin/AdminDashboardPage.tsx`. A freshly elevated staging admin received HTTP 200 and three rows from each feed, and HTTP 200 from the users, registrations and disputes RPCs.
