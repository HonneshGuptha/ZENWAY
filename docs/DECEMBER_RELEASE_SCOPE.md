# December staging release scope / evidence

Release branch: `release/december-integration`. Draft PR #14 incorporates the earlier auth, rental-location recovery and route-splitting PRs #11–13; do not merge them independently on top. Production promotion and database migration remain owner-gated.

| Scope | Evidence to reuse | Open release concern |
|---|---|---|
| Auth / registration / profile | Existing auth tests; keyboard fix; earlier two synthetic verified sessions restored; new directory contract verifies own onboarding row | Newly changed directory access needs existing-session profile/receipt smoke; actual new registration/admin verification not rerun |
| RENT eligibility & booking | Existing B1 gate/rental contracts; staging new bicycle, accepted reserve and authoritative class blocker; duplicate fixture ID fix | Current staging smoke after UI integration; no real payments |
| RENT lifecycle / one-use listing | Two-account staging accepted active interval, both return confirmations and pause; exact pre-existing fixture restored | Actual successful physical GPS fix, owner map and mobile permission/stop/expiry QA not yet witnessed; browser denied geolocation |
| RIDE | Prior two-account realtime last-seat/cancellation, departure cutoff and mutual-completion/payment evidence; current shared contact panel collapses | No fresh ride transaction needed for presentation-only/signature changes; final route smoke |
| CARRY | Existing delivery/offer lifecycle tests and realtime integration; current shared contact panel collapses | No fresh parcel transaction needed for presentation-only/signature changes; final route smoke |
| Activity / receipts / UPI | Prior mutual completion and receipt tests; local profile-directory contract preserves outstanding UPI and masks settled handles | Confirm receipt and history render in staging with new view |
| Contact / profile privacy | Actual contact migration: anonymous execute false, authenticated true; both standing gates; local contract 10 checks; staging synthetic reveal/hide works; profile directory migration and 7 local checks | Authenticated profile and listing smoke; no broad user-data inspection |
| Notifications / admin / reporting | Existing S1/S2 authorization, notification and maintenance tests; code paths preserved | Current admin UI and verification queue are not claimed browser-reverified without an authorized staging admin session |
| Performance / architecture | Initial static graph reduction from route split measured previously; 60 contact cards now 0 automatic RPCs vs one per card; boundary-scheduled rental timer; parallel dashboard lookups; no speculative architecture rewrite | No real-user performance timings or production benchmark claimed; remaining backlog candidates need evidence |
| Frontend / accessibility | Selected Signature direction reimplemented in main app using existing owned layouts/assets; real routes, labels and verification states preserved; no demo data. Automated component tests | Actual staged visual check; physical mobile device and full assistive technology testing remain separate |
| Support & trust | Fake success timer replaced with user-initiated email draft; privacy and settlement descriptions aligned with implementation | No support SLA or legal certification; owner/operator, retention and jurisdiction/age policy review still needed |
| Release safety | Staging-only schema changes registered; Vercel preview intended to target staging; hosted guard rejects mismatch; final exact compiled URL check | Production release is NO-GO until real-device QA, necessary authorized admin/staging verification and owner approval. No merge, promotion, production migration or payment initiated |

Reuse prior evidence where the code and deployed behavior have not changed. Test changed boundaries and one consolidated regression suite; do not invent defects, duplicate previous QA fixtures or redevelop completed functionality.
