# ZENWAY P0 — Emergency Production Containment Plan

- **Base Production Revision:** `ea5eec2` (`main`, 35 migrations `20261110000001`–`20261127000001`)
- **Containment Branch:** `fix/p0-prod-containment` (worktree `ZENWAY-P0`)
- **Target Production Project:** `laqkpxmxwtjqjcmucygt` (untouched during preparation)

## 1. Containment Scope & Exact Changes
1. **Migration (`supabase/migrations/20261128000001_p0_emergency_prod_containment.sql`):**
   - Revokes `EXECUTE` from `PUBLIC, anon, authenticated` (retaining `service_role`) on `get_presentation_backup_data()`, `execute_presentation_clean_slate_reset(text)`, `clean_slate_demo_reset(text)`, `confirm_test_user_email(text)`, `send_inapp_notification(...)`, and `create_audit_log(...)`. Hardens `get_presentation_backup_data()` and `confirm_test_user_email(text)` to fail closed in production.
   - Replaces `profiles_select_public` (`qual: true`) with `profiles_select_own_or_admin` (`id = auth.uid() OR public.is_admin()`), closing `anon` and unrelated `authenticated` access to `email`, `upi_id`, and `registration_rejection_reason`. Revokes `SELECT (email, upi_id)` on `public.profiles` from `PUBLIC, anon, authenticated`, and adds `get_admin_verifications(text)` for admin pending queues.
   - Revokes table-level `SELECT` on `public.vehicles` from `PUBLIC, anon, authenticated` and grants only non-document columns (preserving `grandfather_expires_at` for `RentPage`), adding `get_admin_vehicle_verifications()` for `AdminVerificationsPage`.
   - Drops `authenticated_insert_audit_logs` on `public.audit_logs` and `disputes_insert_reporter` on `public.disputes` (replacing with `disputes_insert_system` `WITH CHECK (false)` + `REVOKE INSERT`). Adds `log_exchange_cancellation()` (bound to `status = 'cancelled'` + deduplicated), `submit_safety_report()` (target-existence validated), and hardens `submit_transaction_dispute()` (participant + eligible lifecycle validation + atomic `payment_status = 'disputed'` transition).
   - Rebuilds `public.public_profiles` with `has_active_admin_session()` and fixes the completed-ride UPI predicate to `AND rq.status = 'accepted'` (blocking rejected/pending/cancelled passengers on completed rides).
   - Updates `notify_exchange_on_insert()` and `notify_exchange_on_update()` to read `notify_exchange_webhook_secret` and `notify_exchange_url` from `vault.decrypted_secrets` (fallback `app.settings.*`), removing `service_role_key` and hardcoded production URLs.
2. **B1-Compatible Edge Function (`supabase/functions/notify-exchange/`):**
   - `POST`-only, fail-closed `503` if `NOTIFY_EXCHANGE_WEBHOOK_SECRET` is unset, constant-time `X-Zenway-Webhook-Secret` validation (`401`), authoritative DB lookup on `rental_requests`/`ride_requests`/`carry_requests` (no S1-only table dependencies), HTML escaping, `APP_URL` validation, and PII-free logs.
3. **Minimal B1 Frontend Adaptations:**
   - `src/context/AuthContext.tsx`: reads own `upi_id` from `public_profiles`.
   - `src/components/profile/StudentPublicProfileModal.tsx`: queries `public_profiles`.
   - `src/pages/admin/AdminDashboardPage.tsx`: calls `get_admin_verifications`.
   - `src/pages/admin/AdminVerificationsPage.tsx`: calls `get_admin_vehicle_verifications`.
   - `src/components/exchange/CancellationModal.tsx`: calls `log_exchange_cancellation`.
   - `src/components/safety/ReportModal.tsx`: calls `submit_safety_report`.

## 2. Compatibility & Qualification
- **Migration Ordering:** `20261128000001` sorts strictly after B1 (`20261127000001`) and strictly before B2/B3 (`20261129000001`) and S1 (`20261204000001`).
- **Embedded PostgreSQL (`PGlite`) Qualification (`13/13` PASS):**
  - Executed `B1 -> P0` (`36` migrations) and `B1 -> P0 -> B2/B3 -> S1 -> 20261206113845` (`47` migrations) against isolated `@electric-sql/pglite` instances with `btree_gist` and `pgcrypto`.
  - Verified P0-01 (`log_exchange_cancellation()` rejects uncancelled rentals, persists 1 row on cancelled rental, rejects duplicate), P0-02/P0-03 (`submit_transaction_dispute()` restores `payment_status = 'disputed'`, rejects cancelled/non-participant calls, direct `INSERT INTO public.disputes` denied), and P0-04 (`public_profiles` exposes `owner@upi` to accepted ride passenger and `null` to rejected passenger on completed ride).
  - Reconciled `B1 -> P0 -> B2/B3 -> S1 -> 20261206113845`: `rental_requests_update_lifecycle` and `carry_requests_update_parties` preserve `has_active_admin_session()` matching `7cada71`. Note: `20261205224501` in `7cada71` still contains `OR r.status = 'completed'` in `public_profiles`, so S2 integration must carry forward P0's `AND rq.status = 'accepted'` fix.
- **Unresolved Hosted Requirements & `PGlite` Stubs:** `PGlite` stubbed `auth.*`, `storage.*`, `vault.decrypted_secrets`, `net.http_post()`, and `20261110000012` `GRANT USAGE ON ALL TYPES`.
- **Live Production Gate Check (`laqkpxmxwtjqjcmucygt`, 2026-12-06):**
  - **Project & Baseline:** `laqkpxmxwtjqjcmucygt` (`ap-southeast-1`, PostgreSQL `17.11.0.018`), `35` migrations (`20261110000001`–`20261127000001`).
  - **Extensions Present:** `btree_gist` `1.7`, `pg_net` `0.20.4`, `pgcrypto` `1.3`, `supabase_vault` `0.3.1`.
  - **Edge Secrets Present:** `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `SUPABASE_*`. **Missing:** `NOTIFY_EXCHANGE_WEBHOOK_SECRET`, `APP_URL` (`https://zenway.runs-on.dev`).
  - **Vault Secrets:** `notify_exchange_webhook_secret` and `notify_exchange_url` (`https://laqkpxmxwtjqjcmucygt.supabase.co/functions/v1/notify-exchange`) are **NOT yet provisioned** (`0` rows).
  - **Backups:** `walg_enabled: true`, `pitr_enabled: false`, `backups: []` — **no managed backup listed**; a verified pre-deploy `pg_dump` / Dashboard backup is a mandatory gate before migration.

## 3. Preserved Access Log Summary & Incident-Assessment Limitations
- **Production Read-Only Metadata Snapshot (2026-12-06):**
  - `supabase logs --service function-edge --since 24h`: `0` invocations.
  - `supabase logs --service edge --since 24h`: `0` hits for `get_presentation_backup_data`, `execute_presentation_clean_slate_reset`, `send_inapp_notification`, or `create_audit_log`.
  - `public.audit_logs` aggregate counts: `PRESENTATION_CLEAN_SLATE_RESET` (`9`, `2026-11-22`–`2026-12-03`), `ADMIN_ACCESS_KEY_CHANGED` (`1`, `2026-11-21`), `ADMIN_ACCESS_KEY_VERIFIED` (`25`, `2026-11-21`–`2026-12-03`).
- **Limitations:** Hosted `supabase logs` retain/query a 24h window and `pg_stat_user_functions` is disabled (`track_functions = none`), so unlogged `anon` RPC or webhook calls older than 24h cannot be ruled out.

## 4. Coordinated Deployment, Maintenance Window, Smoke Tests & Recovery
1. **Pre-Deploy Backup (Mandatory Gate):** Take and verify a pre-deploy `pg_dump` / Supabase Dashboard snapshot of `laqkpxmxwtjqjcmucygt` (`backups: []` currently). Preserve the 24h incident log summary above.
2. **Controlled Maintenance Window & Secrets:**
   - Announce a brief maintenance window (5–10 min).
   - Set Edge Function secrets on `laqkpxmxwtjqjcmucygt`: `NOTIFY_EXCHANGE_WEBHOOK_SECRET=<strong-random-hex>`, `APP_URL=https://zenway.runs-on.dev` (`BREVO_API_KEY` & `BREVO_SENDER_EMAIL` already present).
   - Insert Vault secrets on `laqkpxmxwtjqjcmucygt`: `notify_exchange_webhook_secret` (matching `NOTIFY_EXCHANGE_WEBHOOK_SECRET`) and `notify_exchange_url` (`https://laqkpxmxwtjqjcmucygt.supabase.co/functions/v1/notify-exchange`).
3. **Lockstep Rollout:**
   - Deploy P0 `notify-exchange` (`npx supabase functions deploy notify-exchange --remote=laqkpxmxwtjqjcmucygt --no-verify-jwt`).
   - Apply `20261128000001_p0_emergency_prod_containment.sql` (`npx supabase db push --remote=laqkpxmxwtjqjcmucygt --dry-run`, then `--yes`).
   - Promote `fix/p0-prod-containment` frontend build to Vercel (`https://zenway.runs-on.dev`).
4. **Post-Deployment Permission Checks & Synthetic Smoke Tests:**
   - **Metadata/Permission Checks (`--read-only`):** Verify `anon_exec=false, auth_exec=false` on `get_presentation_backup_data`, `execute_presentation_clean_slate_reset`, `clean_slate_demo_reset`, `confirm_test_user_email`, `send_inapp_notification`, `create_audit_log`; `anon_sel=false, auth_sel=false` on `profiles.email`, `profiles.upi_id`, and `vehicles` document columns; `disputes_insert_reporter` removed; `notify-exchange` returns `405` on `GET` and `401` on unauthenticated `POST`.
   - **Synthetic Smoke Tests:** Verified student login & `public_profiles` own `upi_id` hydration; RENT browse (`grandfather_expires_at` present, doc columns blocked); RIDE/CARRY request + `notify-exchange` delivery; cancellation (`cancel_transaction_with_reason` + `log_exchange_cancellation`), dispute (`submit_transaction_dispute` -> `payment_status='disputed'`), safety report (`submit_safety_report`); Admin elevation + `get_admin_verifications` / `get_admin_vehicle_verifications`.
5. **Existing Browser Sessions & Recovery Rule:**
   - Cached pre-P0 browser tabs calling direct `profiles(upi_id)`, `audit_logs.insert`, `disputes.insert`, or `vehicles(registration_number)` will fail until refreshed onto the new Vercel bundle.
   - `AdminDashboardPage` demo clean-slate reset is intentionally disabled in production.
   - **Never** restore `anon`/`authenticated` grants on backup/reset/notification/audit/dispute RPCs or tables, `profiles.email`/`upi_id`, or unauthenticated webhook access. Resolve any regression via a forward-only compensating RPC/UI patch.
6. **Minimal Immediate Containment Option (If Full Coordinated Rollout Is Blocked):**
   - If frontend promotion or Vault/secret provisioning is delayed, apply a DB+Edge-only emergency lock: (a) `REVOKE EXECUTE` on the 6 exposed RPCs + `DROP POLICY authenticated_insert_audit_logs` + `DROP POLICY disputes_insert_reporter` + `DROP POLICY profiles_select_public` (replace with `profiles_select_own_or_admin`) + `REVOKE SELECT` on `vehicles` doc columns from `anon`, and (b) deploy `notify-exchange` with `NOTIFY_EXCHANGE_WEBHOOK_SECRET` (or temporarily fail closed `503`). Operational impact: `AdminDashboardPage` pending email queue, `AdminVerificationsPage` vehicle papers tab, `CancellationModal` audit log, and `ReportModal` degrade until the P0 frontend is promoted, while all core student/booking/security protections take effect immediately.

## 5. S2 Backlog (Deferred Beyond Emergency Containment)
1. **Cancellation Concurrency:** Make `cancel_transaction_with_reason()` and cancellation audit logging atomic in a single RPC/transaction to prevent partial-state races.
2. **Audit Attribution & Integrity:** Standardize all admin/user audit writes through server-side RPCs with `has_active_admin_session()` and strict `actor_id = auth.uid()` binding.
3. **End-to-End Test Coverage:** Add full browser-level button-by-button RENT/RIDE/CARRY cancellation, dispute, safety-report, and notification E2E tests.
4. **S1 `public_profiles` UPI Regression:** Carry forward P0-04's `AND rq.status = 'accepted'` predicate into S1/S2 (`20261205224501` in `7cada71` still contains `OR r.status = 'completed'`).

## 6. Required Owner Approvals
1. Approval to take a verified pre-deploy backup of `laqkpxmxwtjqjcmucygt`.
2. Approval to provision `NOTIFY_EXCHANGE_WEBHOOK_SECRET`, `APP_URL=https://zenway.runs-on.dev`, and Vault secrets (`notify_exchange_webhook_secret`, `notify_exchange_url`).
3. Approval to deploy P0 `notify-exchange`, push `20261128000001_p0_emergency_prod_containment.sql`, and promote `fix/p0-prod-containment` to Vercel.
4. Approval to enable Auth Leaked Password Protection in Supabase Dashboard.
