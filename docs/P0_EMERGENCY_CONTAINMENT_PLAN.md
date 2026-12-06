# ZENWAY P0 — Emergency Production Containment Plan

- **Base Production Revision:** `ea5eec2` (`main`, 35 migrations `20261110000001`–`20261127000001`)
- **Containment Branch:** `fix/p0-prod-containment` (worktree `ZENWAY-P0`)
- **Target Production Project:** `laqkpxmxwtjqjcmucygt` (untouched during preparation)

## 1. Containment Scope & Exact Changes
1. **Migration (`supabase/migrations/20261128000001_p0_emergency_prod_containment.sql`):**
   - Revokes `EXECUTE` from `PUBLIC, anon, authenticated` (retaining `service_role`) on `get_presentation_backup_data()`, `execute_presentation_clean_slate_reset(text)`, `clean_slate_demo_reset(text)`, `confirm_test_user_email(text)`, `send_inapp_notification(...)`, and `create_audit_log(...)`. Hardens `get_presentation_backup_data()` and `confirm_test_user_email(text)` to fail closed in production.
   - Replaces `profiles_select_public` (`qual: true`) with `profiles_select_own_or_admin` (`id = auth.uid() OR public.is_admin()`), closing `anon` and unrelated `authenticated` access to `email`, `upi_id`, and `registration_rejection_reason`. Revokes `SELECT (email, upi_id)` on `public.profiles` from `PUBLIC, anon, authenticated`, and adds `get_admin_verifications(text)` for admin pending queues.
   - Revokes table-level `SELECT` on `public.vehicles` from `PUBLIC, anon, authenticated` and grants only non-document columns (preserving `grandfather_expires_at` for `RentPage`), adding `get_admin_vehicle_verifications()` for `AdminVerificationsPage`.
   - Drops `authenticated_insert_audit_logs` on `public.audit_logs` and adds `log_exchange_cancellation()` and `submit_safety_report()` `SECURITY DEFINER` RPCs.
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
- **Coexistence with B2/B3, S1, S2:** B2/B3 migrations (`20261129000001`, `20261130000001`, `20261201000001`) do not touch `profiles`, `vehicles` grants, `audit_logs` policies, `send_inapp_notification`, `create_audit_log`, or `notify_exchange` triggers. S1 migrations (`20261204000001`–`20261205232501`) use `REVOKE`, `DROP POLICY IF EXISTS`, and `CREATE OR REPLACE` idempotently.
- **Environment Limitation:** Local Docker/PostgreSQL is not installed on this workstation, and both remote projects (`laqkpxmxwtjqjcmucygt` prod, `uzazqbxexdawcumrwfbm` integrated RC) must not be disturbed; therefore live DB execution of `20261128000001` requires an isolated B1-equivalent DB rehearsal or `--dry-run` before persistent push.

## 3. Preserved Access Log Summary & Incident-Assessment Limitations
- **Production Read-Only Metadata Snapshot (2026-12-06):**
  - `supabase logs --service function-edge --since 24h`: `0` invocations.
  - `supabase logs --service edge --since 24h`: `0` hits for `get_presentation_backup_data`, `execute_presentation_clean_slate_reset`, `send_inapp_notification`, or `create_audit_log`.
  - `public.audit_logs` aggregate counts: `PRESENTATION_CLEAN_SLATE_RESET` (`9`, `2026-11-22`–`2026-12-03`), `ADMIN_ACCESS_KEY_CHANGED` (`1`, `2026-11-21`), `ADMIN_ACCESS_KEY_VERIFIED` (`25`, `2026-11-21`–`2026-12-03`).
- **Limitations:** Hosted `supabase logs` retain/query a 24h window and `pg_stat_user_functions` is disabled (`track_functions = none`), so unlogged `anon` RPC or webhook calls older than 24h cannot be ruled out.

## 4. Deployment Sequence, Service Impact & Recovery
1. **Pre-Deploy Backup:** Take a Supabase managed DB snapshot / `pg_dump` backup via Dashboard before applying `20261128000001`.
2. **Provision Secrets:** Set `NOTIFY_EXCHANGE_WEBHOOK_SECRET`, `APP_URL`, `BREVO_API_KEY`, `BREVO_SENDER_EMAIL` on `notify-exchange`, and set `notify_exchange_webhook_secret` + `notify_exchange_url` in `vault.decrypted_secrets`.
3. **Lockstep Deploy:**
   - Deploy `notify-exchange` (`--no-verify-jwt`) to `laqkpxmxwtjqjcmucygt`.
   - Apply `20261128000001_p0_emergency_prod_containment.sql` (`supabase db push --dry-run` then `--yes`).
   - Deploy P0 frontend build to Vercel.
4. **Expected Service Impact:** Zero downtime for student browsing, bookings, rides, carry requests, cancellations, disputes, and safety reports. `AdminDashboardPage` demo clean-slate reset button is intentionally disabled in production.
5. **Recovery / Rollback Rule:** **Never** restore `anon`/`authenticated` grants on backup/reset/notification/audit RPCs, `profiles.email`/`upi_id`, or unauthenticated webhook access. Any regression must be resolved via a forward-only compensating RPC/UI patch.

## 5. Required Owner Approvals
1. Approval to apply `20261128000001_p0_emergency_prod_containment.sql` to `laqkpxmxwtjqjcmucygt`.
2. Approval to deploy P0 `notify-exchange` and provision Vault / Edge secrets.
3. Approval to merge/deploy the P0 frontend build to production.
4. Approval to enable Auth Leaked Password Protection in Supabase Dashboard.
