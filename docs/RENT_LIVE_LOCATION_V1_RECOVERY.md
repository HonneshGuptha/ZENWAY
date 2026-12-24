# Rent Live Location V1 — recovery release candidate

## Baseline and provenance
- Production source baseline: `be36a9bc95a825a4083b3e9907a579d01cb2c8f8`.
- Prior reported staging commit `459e30deceacfdd67cecfe427c82de7141998a67` is not fetchable and its branch was absent from GitHub during this recovery. Vercel's existing staging deployment contains only built static assets, not the original TypeScript source.
- The two migration files were restored from the already-applied staging migration history. Statement contents are preserved; statement delimiters and trailing whitespace are normalized. They are not claimed to be byte-identical copies of the lost files.
- Frontend is a new implementation against that recovered database contract. It is not the prior tested frontend and requires its own staging QA.
- Production database and deployment have not been modified. Staging already has both migrations; do not re-run them there.

## Behaviour
- Only an eligible verified renter with explicit consent starts a foreground share. The renter can stop without completing the transaction.
- Each start uses a new opaque token; updates require that token. A stop waits behind an in-flight publish to prevent late start resurrection. Permission failures, backgrounding and route closure stop new updates; if revocation cannot be acknowledged, the server's latest fix expires after 90 seconds.
- Owner must open the location panel. Private broadcast carries only an invalidation, and polling is a fallback. No direct reads of the location table, no route history, no automatic map tiles. The optional OpenStreetMap view sends map-tile requests only after the owner opens it; the renter is informed of this before sharing.
- Backend enforces participant roles, verified/approved standing, lifecycle and expiry. Staging catalog inspection confirms RLS enabled, no student or anonymous direct table access, no anonymous access to the three public RPCs, no student access to helper RPCs, owner broadcast policy and enabled lifecycle trigger.
- The recovered cleanup function purges expired rows opportunistically on subsequent location RPCs. Expired positions cannot be read after the visibility window; physical deletion during complete system inactivity is not guaranteed by these migrations. A scheduled cleanup needs separate review if strict retention requires it.

## Release gates
- Local automated session and UI regression tests: explicit start, correct RPC shape, role-specific UI, duplicate start, late start/stop race, permission/network failure, hidden tab, expired position, completion gate and map opt-in.
- Isolated PostgreSQL/WASM contract: 10/10 checks passed using the actual two SQL migrations, synthetic profiles and booking, PostgreSQL role grants/RLS, and a minimal recording stub for Supabase Realtime. This is not a full Supabase service integration test. Reproduce with `npm install --prefix /tmp/zenway-pgtest @electric-sql/pglite@0.6.4`, then `RENTAL_PG_MODULE=/tmp/zenway-pgtest/node_modules/@electric-sql/pglite/dist/index.js node docs/qa/rental-location-contract.mjs`; no live DB is accessed.
- Map CSP permits only the canonical tile host as an image source, preserving existing script and connection restrictions.
- Before production: isolated staging build, two authorized QA test accounts and a synthetic active bicycle rental. Test renter start, owner read/refresh, unrelated account denied, renter cannot read owner endpoint, owner cannot publish, stop token isolation, expiry, completion/cancellation, reconnect, permission denial and mobile background behaviour. Confirm no coordinate payload in realtime messages and no map requests before consent.
- Do not alter live user data. Do not promote preview, merge, or apply production migration until explicit owner release approval.
