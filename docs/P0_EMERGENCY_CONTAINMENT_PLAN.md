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
- **Unresolved Hosted Requirements & `PGlite` Stubs:** `PGlite` stubbed `auth.*`, `storage.*`, `vault.decrypted_secrets`, `net.http_post()`, and `20261110000012` `GRANT USAGE ON ALL TYPES`. Live hosted Supabase Vault (`notify_exchange_webhook_secret`, `notify_exchange_url = https://laqkpxmxwtjqjcmucygt.supabase.co/functions/v1/notify-exchange`), `pg_net` async HTTP delivery, and Deno Edge Runtime (`APP_URL = https://zenway.in`, `NOTIFY_EXCHANGE_WEBHOOK_SECRET`, `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`) require live verification upon owner-approved rollout.

## 3. Preserved Access Log Summary & Incident-Assessment Limitations
- **Production Read-Only Metadata Snapshot (2026-12-06):**
  - `supabase logs --service function-edge --since 24h`: `0` invocations.
  - `supabase logs --service edge --since 24h`: `0` hits for `get_presentation_backup_data`, `execute_presentation_clean_slate_reset`, `send_inapp_notification`, or `create_audit_log`.
  - `public.audit_logs` aggregate counts: `PRESENTATION_CLEAN_SLATE_RESET` (`9`, `2026-11-22`–`2026-12-03`), `ADMIN_ACCESS_KEY_CHANGED` (`1`, `2026-11-21`), `ADMIN_ACCESS_KEY_VERIFIED` (`25`, `2026-11-21`–`2026-12-03`).
- **Limitations:** Hosted `supabase logs` retain/query a 24h window and `pg_stat_user_functions` is disabled (`track_functions = none`), so unlogged `anon` RPC or webhook calls older than 24h cannot be ruled out.

## 4. Coordinated Deployment, Session Impact & Recovery Sequence
1. **Pre-Deploy Backup:** Take a Supabase managed DB snapshot / `pg_dump` backup via Dashboard before applying `20261128000001`.
2. **Maintenance Window & Secrets:** Enable brief maintenance mode if desired (or deploy lockstep during low traffic), set `NOTIFY_EXCHANGE_WEBHOOK_SECRET`, `APP_URL`, `BREVO_API_KEY`, `BREVO_SENDER_EMAIL` on `notify-exchange`, and set `notify_exchange_webhook_secret` + `notify_exchange_url` in `vault.decrypted_secrets`.
3. **Lockstep Rollout:**
   - Deploy P0 `notify-exchange` (`--no-verify-jwt`) to `laqkpxmxwtjqjcmucygt`.
   - Apply `20261128000001_p0_emergency_prod_containment.sql` (`supabase db push --dry-run` then `--yes`).
   - Deploy `fix/p0-prod-containment` frontend to Vercel.
4. **Existing Browser Sessions & Service Impact:**
   - Existing student sessions keep working; however, cached pre-P0 browser tabs calling direct `profiles(upi_id)`, `audit_logs.insert`, or `vehicles(registration_number)` will fail until refreshed onto the new Vercel bundle.
   - `AdminDashboardPage` demo clean-slate reset is intentionally disabled in production.
   - `DisputeModal` now relies solely on hardened `submit_transaction_dispute()` (with participant verification) and removes the insecure `audit_logs.insert` fallback.
5. **Recovery / Rollback Rule:** **Never** restore `anon`/`authenticated` grants on backup/reset/notification/audit RPCs, `profiles.email`/`upi_id`, or unauthenticated webhook access. Any regression must be resolved via a forward-only compensating RPC/UI patch.

## 5. Required Owner Approvals
1. Approval to apply `20261128000001_p0_emergency_prod_containment.sql` to `laqkpxmxwtjqjcmucygt`.
2. Approval to deploy P0 `notify-exchange` and provision Vault / Edge secrets.
3. Approval to merge/deploy the P0 frontend build to production.
4. Approval to enable Auth Leaked Password Protection in Supabase Dashboard.
