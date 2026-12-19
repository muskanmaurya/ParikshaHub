# ParikshaHub engineering guide

Build a paper recruitment exam platform for the fictional Saptagiri board. Use synthetic data only. Keep credentials, real personal data and the private assessment out of Git. Planning target 20 Dec 2026, 17:00 IST. Confirm the form deadline separately.

## Delivery order

1. Prove a fresh clone boots with one Docker Compose command, including stores, broker, migrations, demo seed and fault simulators for payments, SMS, WhatsApp, scanning hub and department. Require only a container runtime. Support independent scale, stop, kill and restart.
2. Minimum review gate requires at least three services and two worker types communicating through events and queues, plus tested live runner scenarios 1, 2, 4, 7 and 10 and documented reasoning. See docs/solution.md. Keep UI simple.
3. Strong targets add 3, 5, 9, 11, 12, 13, 16, randomized invariants 2-4, independent result reads, deployment and measured operations. Cover 6 and 8 too. Outstanding emphasizes 14, 15, 17, 18 and end-to-end tracing. Keep all invariants in scope throughout.

Review order is failure correctness, architecture, problem understanding, test evidence, scope judgement, then code and operations. Expect unfamiliar scenarios and live code changes.

## Boundaries and conventions

Use npm workspaces, React/Vite, Node.js/Express with strict TypeScript, PostgreSQL with per-service Prisma migrations, Redis, RabbitMQ and MinIO. Follow the four owners in docs/solution.md. Separate logical databases and credentials. Never query another owner's tables. Share versioned contracts and infrastructure helpers only. Validate external inputs and enforce role and record ownership at every boundary. Keep handlers thin, core calculations pure, money in integer paise, scores in exact decimals and timestamps in UTC with explicit IST display. Inject time and seed randomness. Use stable total ordering.

Commit domain changes and outbox entries atomically. Relay persistent messages with routing checks and publisher confirms to durable queues. Deduplicate by event and business key in the same transaction as local effects. Acknowledge manually after commit. Reconcile external effects using stable operation IDs. Handle duplicates, stale versions, gaps and mixed schemas. Propagate correlation IDs through requests, jobs, events and structured logs. Exclude private payloads.

Scale each worker independently. Bound prefetch and concurrency, throttle vendors, reserve urgent capacity, retry transient failures with bounded exponential backoff and jitter, isolate permanent failures in monitored dead-letter queues with safe replay. Keep objects private in MinIO. Retain replayable history independently of outbox cleanup. Redis is disposable.

## Evidence and submission

Automate all 18 scenarios and ten invariants including failures. Provide container commands for suite, seeded live scenario runner (select any scenario, inject faults, check all invariants) and small result lookup load test. Generate random action sequences for at least one invariant. Record seed, scale, throughput, latency, errors and saturation. Never label skipped checks as passing.

Maintain meaningful commits when authorized. Final public GitHub repository must include all source and tests plus

- README with startup, tests, runner, load, worker scaling, role demo logins, document index, public deployment and video links.
- docs/solution.md with decisions, diagram, tradeoffs, scenario evidence, limitations and AI use and verification.
- docs/openapi.yaml for public and department endpoints and docs/events.md for queue and event schemas, versions, producers, consumers, retries and department signature verification.
- docs/operations.md covering deployment, measured card and result peaks, scaling, bottlenecks, queue drain, financial and score integrity, alerts and monthly cost estimate.

Deploy synthetic demo with every role. Record at most three minutes covering architecture, one candidate through publication via events and a live worker kill in 4 or 11 with invariant checks. Share viewable Drive or Loom link. Verify repo, deployment and video in a private window. Submit all three links via form and upload only resume. No pushes after confirmed cutoff.
