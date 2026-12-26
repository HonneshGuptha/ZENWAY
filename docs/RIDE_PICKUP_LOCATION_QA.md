# RIDE pickup coordination — staging scope (25 December 2026)

## Functional contract
- The dedicated accepted booking workspace exposes pickup controls to the driver and booked passenger only. Each participant starts their own foreground GPS share explicitly and may independently stop it. Viewing is opt-in; only the other participant's latest valid fix is returned. No trail.
- Either participant can attest "we have met", which immediately and irreversibly removes both shares for this booking. The second participant's authenticated confirmation completes the pickup milestone. This is a mutual attestation, not OTP, physical proximity proof, or a change to the drop-off/payment state machine.
- Sharing is available after acceptance until the first confirmation, cancellation, one-sided drop-off completion, ride closure, or two hours after scheduled departure (privacy fail-safe). Latest fixes expire at 90 seconds and are opportunistically purged; the page stops publishing when hidden/unmounted. No background GPS.
- Private schema stores per-booking confirmations and one latest row per sharer. All direct client access denied; four authenticated RPCs derive the caller's role server-side. Realtime uses private per-user invalidation with no booking/coordinate data (transport-generated message ID only); UI reads authoritative state. Ten-second foreground read fallback. Map tiles are optional and may disclose approximate area to provider.
- The existing audit trail records one mutual pickup event, share starts and ends, no per-fix events, locations, tokens, or extra admin notifications.

## Evidence
Staging rollback transactions used the two existing synthetic QA identities and a newly created temporary ride. Real create/accept RPC, authenticated reciprocal GPS publish/read, pending/outsider/wrong-token denial, view opt-in, role-specific stop, initial confirmation revoking both shares, restart denial, mutual confirmation and retry idempotency all passed. Booking status stayed accepted for the existing drop-off workflow. Separate rollback checks confirmed exactly one mutual pickup audit event, two share starts and ends, no per-fix logs or coordinate fields, and direct storage denial. Stale capture rejection, stale fix purge/no resume, explicit restart and actual cancellation revocation passed. No test fixture persisted. Security advisor flags authenticated definer RPCs and RLS-enabled private deny-by-default tables; these are intentional; role checks and direct access denial were exercised.

Component tests exercise both participant roles, explicit view and share, peer state change clearing the map/disposing the share controller, and mutual confirmation. RENT location regression tests retain the existing behavior. Physical two-device GPS, native browser permission and websocket latency remain unmeasured. Keep the new Antigravity design integration presentation-only around these contracts.

## Files
- `src/services/ridePickupService.ts`
- `src/components/location/RidePickupPanel.tsx`
- `src/pages/exchange/RidePage.tsx` (accepted dedicated workspace mount, keyed by user/booking)
- `supabase/migrations/20261225101538_ride_pickup_live_location.sql`
- `supabase/migrations/20261225101819_ride_pickup_lifecycle_audit.sql`
