# Route-level code splitting — measured candidate

Baseline `be36a9b` eagerly imported RENT, RIDE, CARRY and Activity route components from the root app. This meant even public landing/login loaded exchange business UI modules and their shared dependencies before use. The scoped fix uses the existing Suspense route boundary, unchanged RouteGuard and separate dynamic route imports. The authenticated dock (and alternate student mobile nav) prefetch on navigation intent only for verified users and only on visible, non-data-saving connections. No speculative data queries, no new dependencies, no change in permissions, booking or payment rules. Actual mobile first-route latency is not yet measured.

## Reproducible build evidence
Same local environment, lockfile, Node 24 and Vite, `npx vite build --manifest --outDir /tmp/zenway-perf-{before,after}` separately at each revision. Traverse `index.html` and its transitive static `imports` in the manifest (not dynamic imports); sum uncompressed JS lengths and gzip each chunk using Node zlib. Assets/CSS, route-specific login chunk, server headers and runtime network timing are excluded from this measurement.

| Metric | Baseline | Candidate | Reduction |
|---|---:|---:|---:|
| Initial static JS graph (bytes) | 1,410,759 | 954,018 | 32.4% |
| Initial static JS graph, gzip bytes | 403,206 | 284,280 | 29.5% |
| Entry JS chunk (minified kB) | 924.87 | 695.78 | 24.8% |

All four exchange routes now emit separate chunks, absent from the static entry graph. The entry remains over Vite's 500 kB warning threshold; this is a significant but partial optimization, not a claim about LCP or user-perceived speed.

## Regression scope
Tests assert that a public landing render imports none of the four exchange modules, then all four route components render via the lazy loader, and that data-saving/slow/background prefetch policy skips speculative loads. Existing complete verification suite must pass. Before production release, smoke test guest redirects, verified student first and subsequent tab visits, Activity/Receipt, profile, and reduced-motion/mobile behaviour on an isolated preview; compare cold and warm network timings and ensure no excessive route-switch delay. No production deployment authorized.
