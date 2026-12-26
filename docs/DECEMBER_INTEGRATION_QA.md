# December integration staging QA — 24–25 Dec 2026 (IST)

## Scope and evidence

Initial integrated GitHub commit `3923409e3372b094c2599e5251cbea3d8f079bbb` (draft PR #14) combined auth keyboard accessibility, the recovered Rent Live Location V1 and route-level splitting. The actual Vercel preview was READY. Its compiled entry JS contained the staging Supabase URL and publishable key; neither the production URL nor placeholder was present. The branch alias and immutable deployment URL were separate browser origins for two synthetic verified student sessions. No production environment or database was changed.

| Check | Result |
| --- | --- |
| Verified owner and renter sign-in; dashboard and lazy Rent route | PASS in both browsers |
| New synthetic bicycle listing visible in renter feed | PASS |
| Pending bicycle classification booking attempt | BLOCKED as intended; UX flaw: card initially said Available and offered Reserve |
| Approved existing synthetic bicycle, fresh request and acceptance | PASS, propagated between sessions without manual reload |
| Before scheduled start | Neither location control was shown |
| Active window | Renter explicit Start Sharing and owner View Shared Location showed; owner saw no current location before sharing |
| Browser geolocation permission | Browser returned denied even with owner authorization for this staging test; correct denial message, no location published |
| Renter confirms return first | Both location controls removed immediately after synchronization |
| Owner confirms return | Both sessions completed; DB recorded both confirmations, payment pending, vehicle paused, zero location rows |
| Cleanup | New synthetic booking, new listing, related notifications and location rows verified absent. Pre-existing test bicycle was restored through the authenticated owner Relist UI after the duplicate-title ID fix. Read-only staging DB check confirmed the exact fixture available and the other identical-title fixture still paused. No security bypass attempted. No real payment performed. |

Actual successful browser GPS capture, owner live coordinates/map, stop/expiry and physical mobile QA remain OPEN. The isolated local SQL contract harness and automated UI/session tests cover simulated successful fixes, permissions, role gates, token lifecycle and stale data, but are not a substitute for real device/browser verification.

## Follow-up changes based on QA

- Listing cards now distinguish vehicle-side booking blockers from student-specific DL status using the existing eligibility engine. Pending classification or unresolved scooter policy is shown before users choose a schedule; approved motorized listings still use the existing student licence and authoritative RPC checks. No database, RLS or security rule changed.
- Duplicate paused listing titles show a short listing ID, permitting an owner to identify the correct fixture before Relist.
- Location control scheduling wakes at the start/end boundary (with bounded minute checks), rather than scheduling a one-second interval on each historical accepted booking. Owner location panel retains its existing visibility expiry and polling behavior.

Follow-up commit `0a2303d827314ee2e6785e3c6acdf2bc61fd3a9f`: 375/375 tests, 64 migrations, 0 lint errors, TypeScript and build pass. Its immutable Vercel preview was READY and the compiled entry contained only the staging backend. Authenticated renter verified blocked and approved listing cards and all four lazy exchange routes. Owner verified duplicate IDs and correctly relisted only the original fixture; storage/booking/contact cleanup verified. No production promotion, migration or merge without owner approval.
