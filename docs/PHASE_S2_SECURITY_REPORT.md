# ZENWAY — Phase S2 Security, Transaction Integrity & Qualification Report

**Branch:** `feat/phase-s2-hardening` (branched from S1 closure `1425422`)  
**Migration:** `supabase/migrations/20261206220001_phase_s2_hardening.sql` (`49` migrations total)  
**Status:** Verified locally (`npm run verify` + `PGlite` 49-migration replay & role/lifecycle qualification); **NOT** deployed to staging or production.

---

## 1. Summary of Changes by Workstream

### S2-A — Authorization & Admin Elevation Lock
- Completed `has_active_admin_session()` enforcement across remaining `public` policies (`campus_localities`, `vehicle_images`, and all 18 `maintenance_block_*` policies across 6 exchange tables) and triggers/RPCs (`guard_maintenance_mode_write`, `trg_vehicles_verification_tamper_and_invalidation`, `trg_renter_dl_tamper_protection`, `protect_rental_request_owner`, `accept_rental_request`, `accept_ride_request`, `accept_carry_offer`, `cancel_transaction_with_reason`).
- Added `admin_moderated`, `moderated_at`, and `moderated_by` columns to `public.vehicles` and updated `admin_moderate_listing()` so moderated listings cannot be reactivated by owners or by rental completion/cancellation (`protect_rental_request_owner()` and `cancel_transaction_with_reason()`).

### S2-B — Transaction Integrity (RENT, RIDE, CARRY)
- Hardened `cancel_transaction_with_reason()` with `FOR UPDATE` row locking, strict caller authorization across `rent`, `ride`, and `carry`, terminal-state/double-cancel guards, and removal of duplicate ride seat increments (relying atomically on `on_ride_request_cancelled()` when `accepted -> cancelled`).
- Hardened `accept_rental_request()` to verify renter driving licence `expiry_date >= (end_time AT TIME ZONE 'Asia/Kolkata')::date`, active vehicle status (`available`), and `admin_moderated = false`.
- Hardened `accept_ride_request()` (`scheduled` status, future `departure_time`, no self-dealing) and `accept_carry_offer()` (future `needed_by`, no self-dealing).

### S2-C — Privacy & Identity Safeguards
- Preserved all P0/S1 privacy protections (`public_profiles` UPI/phone gating, `profiles_select_own_or_admin`, `vehicles` column-level grants).
- Added partial unique index `ux_student_verifications_active_id_number` on `upper(trim(student_id_number))` `WHERE status IN ('pending', 'approved')` to prevent duplicate active student ID submissions while allowing re-submission after `rejected`.

### S2-D — Authentication & Frontend Guards
- Added `src/utils/jwt.ts` (`decodeJwtPayload`) with proper base64url decoding (`-` -> `+`, `_` -> `/`, padding) and UTF-8 handling in `src/context/AuthContext.tsx` and `src/pages/auth/LoginPage.tsx`.
- Added `profileError` state in `src/context/AuthContext.tsx` so profile fetch failures are not misclassified as `isUnverified` when `profile === null`.
- Added synchronous render guards in `src/components/auth/RouteGuard.tsx` so unauthorized, unverified, or `profileError` states render `<MascotLoader />` or a retry UI instead of mounting protected components before `useEffect` navigation completes.
- Fixed `src/pages/auth/LoginPage.tsx` error handling so generic `Error running hook URI` / `custom_access_token_hook` failures are not misclassified as `REGISTRATION_PENDING`.

### S2-E — Reliability & Abuse Prevention
- Hardened `suggest_campus_locality(text)`: revoked `PUBLIC`/`anon` execute grants, required `is_verified_student()`, enforced normalized length `2..80`, prevented non-admins from flipping `rejected -> pending`, capped unreviewed `pending` localities at `50`, and locked `SET search_path = public, extensions, pg_temp`.
- Updated `src/lib/routing.ts` fallback duration estimation to use mode-specific speeds (`walking: 5 km/h`, `bike: 15 km/h`, `driving: 25 km/h`).
- **Known External Limitation:** `src/lib/routing.ts` still calls the public `router.project-osrm.org` demo server when online, which only routes reliably with the `car` profile and sends trip coordinates to a third-party demo endpoint; migrating to a self-hosted or commercial routing API requires owner approval.

---

## 2. Verification Evidence

- **`PGlite` 49-Migration Replay & Role/Lifecycle Qualification:**
  - All `49` migrations (`20261110000001` through `20261206220001`) applied cleanly to an isolated `PGlite` instance.
  - Verified all `18` `maintenance_block_*` policies and zero administrative `is_admin()` policies missing `has_active_admin_session()`.
  - Verified `suggest_campus_locality` auth, length, `rejected -> pending` block, and `50`-pending cap.
  - Verified `ux_student_verifications_active_id_number` blocks duplicate active IDs and allows `rejected` reuse.
  - Verified `accept_rental_request` DL `end_time` expiry check, `admin_moderated` owner/cancellation lock, `cancel_transaction_with_reason` `ride` auth & seat accounting (`pending` cancel preserves seats, `accepted` cancel restores `1 -> 2` without double-counting, double-cancel fails), `accept_ride_request` expiry, `accept_carry_offer` expiry, and P0/S1 `public_profiles` privacy preservation.
- **Branch Verification (`npm run verify`):**
  - `eslint .`: `0` errors
  - `vitest run`: `26` test files, `317` tests passed (including `src/test/phase-s2-hardening.test.ts` with `7` tests)
  - `node validate_migrations.mjs`: `49/49` migrations OK
  - `tsc -b` & `vite build`: exit code `0`
