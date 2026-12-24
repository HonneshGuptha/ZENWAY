# Signature UI adaptation and release gate

## Scope
Approved design reference: existing ZENWAY Signature demo (cinematic public 3A + lifestyle authenticated 3B). Exact demo source was unavailable through the Vercel project connector (403) and no matching GitHub repository was returned. Reimplemented its visual direction using current application components and repository-licensed illustrative campus photography; no mock student, mocked service counts, demo routes, new dependency, or audio. Kept existing theme choice, ZENWAY logo, mascot, route guards, auth inputs, payments, notifications, real exchange data, internationalized accessible labels and keyboard flows. Desktop navigation uses a rail; mobile uses the existing dock with visible labels. Public hero offers the real three service routes and registration; the illustrative price/route example is labelled, not presented as live. Dashboard's fake 5-star standing replaced by actual verification state.

Dashboard pending-request queries preserve original filters but execute independent listing requests in parallel, followed by the three optional count requests in parallel. Result scoped to viewer ID; old viewer counts never rendered on switch; no claim of measured network latency improvement.

## Additional confirmed gaps
- Hosted builds now validate preview/production target and matching Supabase URL and public key shape, failing closed for placeholder, wrong environment or a privileged legacy key. Local unhosted builds remain usable without configured credentials for offline tests. Opaque publishable keys cannot be linked to a project from shape alone; confirm actual compiled target and authorized session after deployment.
- The previous Contact form merely showed a success toast after a timer. Replaced it with honest user-initiated email draft using the existing public support address. Does not send email, store the message, or claim receipt. No new outgoing email type. Support response time and institutional desk affiliation not asserted.
- Privacy/terms text reconciles factual application behavior (private documents, permission-gated latest location, contact and direct payment confirmation, verified-student eligibility and reporting). Not legal certification, not new acceptance/age enforcement. Legal/operator/retention review remains owner-dependent.

## Targeted tests
Signature navigation/real route actions, dashboard account isolation and parallel lookup, hosted environment boundaries, email draft construction; prior contact/location/booking/payment/regression evidence retained. Final consolidated verify and actual staging smoke documented separately.
