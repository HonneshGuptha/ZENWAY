# ZENWAY — Final Hardening, Email Policy, Auth & PWA QA Report

- **Branch:** `fix/staging-final-hardening` (based on `origin/release/december-integration` @ `390f742`)
- **Staging Supabase:** `uzazqbxexdawcumrwfbm` (78 migrations through `20261228115001_fix_verification_trigger_is_current.sql`)
- **Staging Edge Function:** `notify-exchange` (`--no-verify-jwt`, deployed to `uzazqbxexdawcumrwfbm`)
- **Staging Preview URL:** `https://zenway-dnd0s76bi-zenway2.vercel.app` (`dpl_4SdA3cxmbXDkJxwwiRAspNH4JzPQ`, `environment: "preview"`)
- **Production Status:** Untouched (`laqkpxmxwtjqjcmucygt` / `https://zenway.runs-on.dev`)

## Implemented Changes

1. **Final Functional Hardening (`20261228105501_final_functional_hardening.sql`)**
   - `log_exchange_cancellation()` made idempotent when `cancel_transaction_with_reason()` has already inserted `TRANSACTION_CANCELLED` into `public.audit_logs` (eliminates HTTP 400 and duplicate audit rows).
   - `review_student_verification()`, `review_vehicle_documents()`, and `review_renter_dl()` now record `STUDENT_VERIFICATION_*`, `VEHICLE_VERIFICATION_*`, and `DL_VERIFICATION_*` in `public.audit_logs`.
   - `CarryPage.tsx`: fixed `320px`/`390px` card title/badge clipping (`min-w-0 flex-1`, `shrink-0 whitespace-nowrap`).
   - `ActivityPage.tsx`: parallelized independent service queries via `Promise.all` (initial Activity load reduced from `~6.1s` to `~2.85s`).

2. **Email Policy Enforcement (`20261228113501_enforce_email_policy_allowlist.sql` + `20261228115001_fix_verification_trigger_is_current.sql` + `supabase/functions/notify-exchange/`)**
   - Dropped routine exchange email triggers (`notify_exchange_insert`, `notify_exchange_update`, `record_notification_event`) from `rental_requests`, `ride_requests`, and `carry_requests`.
   - Restricted `record_notification_event_intent()` and `notify_exchange_on_update()` to `student_verifications` and `renter_driving_licences` (`approved` / `rejected` transitions only), using `to_jsonb(NEW)->>'is_current'` for cross-table safety.
   - Enforced strict Edge Function allowlist in `supabase/functions/notify-exchange/security.ts` & `index.ts`: routine exchange tables return HTTP `403`; only `student_verifications` and `renter_driving_licences` `UPDATE` events dispatch via Brevo with `notification_event_intents` + `claim_notification_dispatch` deduplication.

## Verification Evidence (Staging)

- **Automated Tests:** `email-policy-enforcement.test.ts` (2/2), `phase-s1-security-hardening.test.ts` (11/11), `phase-s1-webhook-delivery.test.js` (5/5), `final-functional-hardening.test.tsx` (5/5); `eslint .` (0 errors), `validate_migrations.mjs` (78/78 OK), `tsc -b` (0), `vite build` (5.53s).
- **Live Staging Email Policy Acceptance:**
  - Complete RENT, RIDE, and CARRY lifecycles generated **16 in-app notifications** and **0** `notification_event_intents` / `notification_dispatch_log` email dispatches.
  - `review_student_verification` (`approved`) dispatched `student_verifications:DECISION_APPROVED:<id>` (`delivery_state: "sent"`, `attempt_count: 1`).
  - `review_renter_dl` (`approved`) dispatched `renter_driving_licences:DECISION_APPROVED:<id>` (`delivery_state: "sent"`, `attempt_count: 1`).
  - Supabase Auth `signup`, `magiclink` (OTP), and `recovery` link generation verified.
