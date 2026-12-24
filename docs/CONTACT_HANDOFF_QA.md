# On-demand contact handoff

## Evidence and scope

During staging Manage Rentals QA, accepted/completed history contained dozens of contact cards. The previous `ContactHandoffCard` executed `get_accepted_contact` on mount in each card even when the student never needed the contact. This was an N-per-card RPC pattern and unnecessarily displayed private contact details.

The shared component now starts collapsed, requests the existing authorized RPC only when the signed-in verified student explicitly opens the panel, and erases rendered contact data on hide. Reopening requests a fresh server decision. The booking/payment behavior is unchanged. A separate hardening migration retains the existing RPC signature and permitted states, requires current verified and approved standing from both parties, explicitly revokes anon execution, and pins the function search path. Call, WhatsApp and email remain available after reveal; existing exchange-specific contact controls remain unchanged. The component is keyed by viewer, service and request ID, and ignores late responses after closing or unmounting. Raw backend diagnostics are not shown.

## Verification

- Component regression test mounts 60 contact cards: zero contact RPCs; clicking one makes exactly one correctly parameterized call. Under the old source each mounted card invoked the RPC (one per card); this is a source/test-level comparison, not a measured network timing or production performance claim.
- Fresh lookup after hide/reopen, no-row and error states, retry, late response after hide/account change, verified viewer absent, and existing WhatsApp link rendering are covered.
- Follow-up browser QA: confirm a history page defaults to collapsed contact details; open authorized synthetic contact and hide without sending external messages. Test the same shared component across RENT/RIDE/CARRY. Do not reveal or transmit real student contacts.

## Database hardening

- Staging migration `20261224221522_harden_contact_handoff.sql` applied and registered. Verified metadata: anonymous EXECUTE false, authenticated EXECUTE true, both standing checks present, search path pinned to pg_catalog and pg_temp. Production unchanged.
- Local PostgreSQL/WASM contract ran the actual existing and hardened migrations: 10 checks passed, including all service aliases, status gates, unrelated users, current standing for both parties, anonymous/no-session and direct profile access denial. Local claims are synthetic; no live JWT impersonation.
- Reproduce: install `@electric-sql/pglite@0.6.4` outside the repository, then run `CONTACT_PG_MODULE=/absolute/path/to/pglite/dist/index.js node docs/qa/contact-handoff-contract.mjs`.
