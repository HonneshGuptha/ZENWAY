# Admin verification queue — staging delta QA

Baseline: draft PR #14, commit `670db48ae1e49ad1ea2747d8bb4d371d2ee6f839`. The previous full verification (395 tests and 66 migrations) remains applicable to unchanged service flows. No production access or database change.

## Evidence and correction
- Existing verified synthetic renter opened the staging `/admin/verifications` route in the browser; redirected to `/admin/login` and the restricted verification content did not mount. No privileged session was provisioned or impersonated.
- Read-only staging catalogue evidence: `get_admin_verifications`, `get_admin_vehicle_verifications`, `get_admin_verification_audit_logs`, and `check_admin_session` exist; all four report anonymous EXECUTE false, authenticated EXECUTE true and contain the active-admin-session check. DL SELECT RLS is `(user_id = auth.uid()) OR has_active_admin_session()` for authenticated. This means a DL read can succeed with only own records if elevation has expired; the UI now checks elevation before displaying that result. No grants, functions or schema changed.
- Student RPC failure previously fell back to a student-visible table read; this could misrepresent an unavailable queue as empty. The authoritative RPC is now the sole student queue read. All queue read errors display a persistent retry state, not empty compliance assurance or stale review cards.
- Race: the previous effect's `ignore` flag only checked before making asynchronous calls; background results could overwrite newer filters and a shared loading Boolean could be cleared by the first of parallel reads. Active view keys, cleanup and one completed read state now reject stale responses. Expiry monitoring waits for both datasets. Refresh and post-mutation reads follow the current active tab; stale review closes the outdated modal. No mutation parameters or server authorization changed.
- Admin navigation has accessible active route, keyboard focus ring, and a mobile disconnect accessible name. Audit wording describes an access-controlled trail, rather than claiming unimplemented cryptographic audit protection.

## Verification
- 32/32 targeted tests, 4 files (four new rendered queue cases: denied RPC/no fallback + retry, superseded filter and failed refresh, expiry dual-source gating, expired elevation on DL read; existing admin/S1/S2 suites reused for affected boundary). Targeted ESLint 0 errors/20 pre-existing warnings; TypeScript and Vite build PASS.
- Actual authorized-admin review and privately signed document previews are **not** browser-verified in this run: no staging admin session supplied. Do not grant/reuse a student account as admin to bypass this requirement. Mobile GPS device success remains separate.
