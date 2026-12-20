# ParikshaHub | Submission evidence

Local benchmarks and a separate public demonstration through scheduled publication. Scenarios 1, 2, 4, 7 and 10 exercise financial retries, allocation, crash recovery, upload integrity and versioned recalculation first. See [operations](operations.md) for the deployed environment and [README](../README.md) for access and video status.

## Derived requirements and architecture

Around 900,000 applicants compete for roughly 3,200 posts across 30 districts, 450 centres (200-1,200 seats), three shifts over two days. Each shift has a distinct 150-question paper.

~~~mermaid
flowchart LR
  UI[React / Vite] --> A[application-service]
  UI --> X[exam-service]
  UI --> E[evaluation-service]
  UI --> P[publication-service]
  A <--> B[RabbitMQ]
  X <--> B
  E <--> B
  P <--> B
  B <--> W[Independent owner-specific workers]
  W --> M[MinIO]
  A --> AD[(application_db)]
  X --> XD[(exam_db)]
  E --> ED[(evaluation_db)]
  P --> PD[(publication_db)]
  P -->|session check| A
  E -->|roster| X
  X -->|card sources| A
  W -->|publication import| E
  P -. readiness .-> R[Redis]
~~~

Each service owns a logical PostgreSQL database accessible only by its API and workers.

| Owner | Authority and rationale | Independent workers |
|---|---|---|
| application-service | Accounts, profiles, applications, waiver and fee ledger share one transaction boundary | Payment reconciliation |
| exam-service | Inventory, assignments and cards share validity rules | Eligibility, allocation and card generation |
| evaluation-service | Scan manifests, exceptions, keys and marks share provenance | Ingest, score, recompute statistics and rank |
| publication-service | Schedules and immutable editions isolate reads from scoring | Import final snapshots |

**Decision 1.** RabbitMQ supports durable queues, manual acknowledgements and publisher confirms. Reserve separate urgent capacity and bound prefetch. Commit outbox events with state, confirm routing before marking sent and use transactional inboxes plus unique effect keys on replay. Include event ID, aggregate sequence, schema version, correlation and causation IDs. Accept additive envelope fields and quarantine unsupported versions. No general gap buffer or legacy adapter. Inspect dead letters manually.

**Decision 2.** Keep immutable objects in private MinIO and checksums and references in PostgreSQL. Reconcile incomplete writes and orphans. Read current card validity from exam state and released results from publication tables. Redis is probed for readiness. Result lookup does not depend on a Redis cache. Require authoritative validity checks for revocable artifacts and fail closed when freshness is uncertain.

## Stakeholder conflicts and invariant checks

These are derived obligations and proposed policies, including unbuilt work. The evidence matrix below defines actual coverage.

1. **Finance.** Charge INR 500 once per applicant and exam or record a full eligible waiver. Charge INR 100 per challenged question. Use one gateway key per obligation and one refund key per upheld objection. Deduplicate callbacks. Query uncertain outcomes and quarantine conflicting evidence without charging again. Assume provider idempotency and eventual authoritative reconciliation.
2. **Capacity.** Enforce unique physical seats per centre and shift. Model ground-floor and scribe resources explicitly. Verify feasibility before activating a complete plan.
3. **Fairness.** Assume preference rounds 1-3, then application time and stable ID within each round. Use deterministic preference rounds with reserved accessible inventory and a fixed shift and seat order. Require one assignment per eligible candidate in an active snapshot. Atomically switch snapshots. Freeze unaffected assignments on cancellation. Clarify fallback districts, scribe capacity and infeasible demand.
4. **Hubs.** Expect 200,000 images nightly across 30 hubs. Persist whole-sheet checkpoints and verify checksums before acceptance. Deduplicate by exam, shift and sheet ID across hubs. Flag conflicting images. Require confirmed attendance before scoring, flag absent conflicts and route unreadable sheets to review. Other sheets proceed. Enforce one score per sheet and scoring version.
5. **Experts and helpdesk.** Retain image digest, reviewed responses, key version, raw breakdown and normalisation version. Award +1 for any accepted answer, -0.25 for wrong, zero for blank and +1 for dropped questions even if blank. Compute (raw - shift mean) / shift SD * overall SD + overall mean. Assume population SD over confirmed scored candidates and half-up rounding to two decimals at the end. Use the overall mean for zero shift SD. Rank descending, then fewer wrong, earlier birth date. Confirm residual ties and post assignment policy.
6. **Chairman versus review backlog.** Freeze expected sheets from reconciled attendance. A final key event starts a durable run. Rescore affected sheets, verify every shift against the final key, recompute global and shift statistics, then ranks and a sealed snapshot. Resume failed stages by run ID. Block incomplete runs including unresolved reviews and alert if late. Gate all reads on shared injected time and active release metadata, including cache hits. Assume provisional comparisons remain private until authorized release. Size for 2 million first-hour lookups (about 556/s average) with scoring offline.
7. **Corrections.** Append numbered revisions with reasons and candidate deltas. Persist signed, ordered selection changes for roughly 40 departments. Retry offline endpoints, retain pending deliveries for replay and require deduplication and acknowledgement. Immediate receipt during downtime is impossible.
8. **Revocation.** Generate one versioned PDF with photo, centre, shift and opaque online QR per candidate. Check current card or selection version on every verification and download. Invalidate before issuing replacements. Printed copies require online verification. Plan for 900,000 downloads in 48 hours and show pending status.
9. **IT versus cost.** 900,000 notifications in 30 minutes require 500/s. SMS at 100/s permits only 180,000 attempts with about 2% silent loss. Route at least 720,000 directly to alternate channels plus fallback for missing receipts. Track delivery by candidate, revision and channel. Require provider deduplication, sufficient WhatsApp throughput and reliable receipts. Late receipts may cause cross-channel overlap. Confirm budget and whether the deadline means dispatch or confirmed delivery.
10. **Privacy versus public QR.** Return validity only to anonymous callers. Authorize candidate-specific reads, restrict reviewers and departments to assigned records and keep personal data out of URLs and logs.

## Scenario register

| ID | Acceptance target | Status |
|---|---|---|
| 1 | Payment timeout and duplicate success, one an hour late | PASS (Step 4, simulated hour) |
| 2 | 900k accessible assignments, capacity and identical rerun | PASS (Step 5, two full runs) |
| 3 | 900 displaced three days before exam, minimal moves, revoke, reissue and notify once | NOT IMPLEMENTED |
| 4 | 900k background cards, kill midway, no gaps or duplicates | PASS (Step 6, 900,000 PDFs) |
| 5 | Photo change prioritizes just one replacement | NOT IMPLEMENTED |
| 6 | Thousands download during generation with progress | PARTIAL (status and download exist, no thousand-client test) |
| 7 | Resume interrupted upload and deduplicate repeated batch | PASS (Step 7, two hubs) |
| 8 | 3,000 manual reviews with independent scoring continuing | PARTIAL (REVIEW isolation only, no 3,000-sheet human queue) |
| 9 | 12k paid objections and one refund per upheld item | NOT IMPLEMENTED |
| 10 | Three changed answers and one drop, rescore, renormalise and explain differences | PASS (Step 8, three shifts) |
| 11 | Crash during 300k rescores and recover | PARTIAL (60-sheet recovery only) |
| 12 | Simultaneous timed peak release with scoring offline | PARTIAL (scaled outage verified, peak unmet) |
| 13 | 900k SMS workload, rate cap, silent drops, fallback and channel deduplication | NOT IMPLEMENTED |
| 14 | Correct one shift, rerank and reach department offline for a day | PARTIAL (versioned release and rank changes supported, no formula repair or department delivery) |
| 15 | Late reordered attendance and absent-sheet conflict | PARTIAL (attendance gates only, no offline feed) |
| 16 | Quarantine corrupt image, alert and continue | PARTIAL (invalid input rejected and ambiguous marks isolated, no alert or corrupt-queue proof) |
| 17 | Mixed event versions coexist | NOT IMPLEMENTED |
| 18 | Rebuild deleted merit list exactly from history | NOT IMPLEMENTED |

## Evidence and limitations

**5 PASS, 7 PARTIAL, 0 IMPLEMENTED BUT UNVERIFIED, 6 NOT IMPLEMENTED.** PASS refers to recorded executions on local Docker Compose with synthetic fixtures. PARTIAL requires a working subset. Infrastructure hooks alone do not qualify. Runners are separate commands, without a common seed or universal invariant checker. The AWS walkthrough is functional evidence only. No 900,000-person end-to-end test exists. The public walkthrough uses a linked synthetic merit fixture separately from the candidate application and card. Local results were recorded on a development machine using Linux containers and Docker Compose. Host CPU and RAM quotas were not consistently recorded. The best short lookup stage reached 280.4/s against 555.6/s required, with rising tail latency. See [stage measurements and caveats](operations.md).

### Architecture gaps against the brief

The shared clock supports injected tests. There is no global runtime time-control interface. Correlation IDs help trace requests and jobs, but complete propagation through all service calls is unverified. Scoring and normalization share one evaluation campaign, followed by a completion event and explicit reviewer schedule. The formula identifier and statistics are persisted but formula logic is in code. Schema v1 tolerates extra envelope fields without general cross-version translation. Card status and QR checks require exam-service. Result lookup still requires application-service. Rebuilding all three views from retained history has not been demonstrated.

### Invariant evidence

| PDF | Mechanism and executed evidence | Remaining boundary |
|---|---|---|
| 1 | Unique obligation, stable gateway reference and ledger. Scenario 1 and payment sequences checked one debit at most and no duplicate success. | No objection refunds. External safety depends on vendor idempotency. |
| 2 | Seat uniqueness and capacity checks on run activation. Scenario 2 checked 900,000 assignments. | No cancellation workflow or randomized capacity suite. |
| 3 | One active allocation pointer, stable ordering and checksums. Scenario 2 compared two complete runs. | Insufficient supply leaves explicit unallocated decisions. No guarantee of feasibility. |
| 4 | Unique sheet identity and calculation-specific score. Scenario 7 compared objects after resume and replay. Scenario 10 checked 120 score rows across two versions. | No randomized ingestion test or regional disaster test. |
| 5 | Image checksum, answer snapshot, paper version and calculation identify each mark. Scenario 10 independently compared raw and normalized marks and explanations. | Synthetic recognition and a maximum roster of 500. |
| 6 | Final snapshot count and time gate. Publication tests checked 60 identities at T−1 ms and T. Scenario 12 exercised scoring outage. | Attested roster, clock accuracy and session service required. Peak unmet. |
| 7 | Immutable editions and key reasons. Publication regression verified explanations and stale replay. | Latest released edition per exam in candidate view. No department revision delivery. |
| 8 | Online current-version check on QR and download. Card tests cover obsolete cards. | No selection service or recall of offline copies. |
| 9 | No delivery implementation or passing test. | Vendor receipts and channel deduplication remain open. |
| 10 | Owner-scoped APIs, restricted objects and validity-only QR. Candidate, card, scan authorization and publication tests exercised access boundaries. | Shared demo roles, no independent security audit. |

**Randomized evidence.** The independent local rerun of seeds 101–110 passed 10/10, 200 actions in 28.15 s. Candidate regressions passed 9/9. The model checks payment state, fees, history and eligibility outbox after settled actions. It does not test downstream allocation or all ten invariants. See [commands](../README.md#seeded-payment-integration-tests).

**Trade-offs.** Direct database joins would reduce calls but couple ownership. Session checks and authenticated snapshot APIs preserve ownership at an availability cost. A single synchronous write to SQL and RabbitMQ could leave a committed change without an event. Retained outboxes cost storage and permit redelivery. Deterministic preference rounds favor explainability over global optimization. Full recalculation avoids inconsistent global statistics at the cost of bounded scale. A separate publication copy costs import time and space but avoids live scoring joins. A read-time UTC gate avoids dependence on a timer job at release.

**AI disclosure.** AI assisted requirements extraction, design, implementation, tests, debugging and documentation. Checks included executed scenario assertions, independent score comparisons, worker kills, regression suites and inspection against routes and schemas. The submitter independently reran payment tests and manually verified the deployed candidate and reviewer paths through publication and explanations. These checks do not constitute exhaustive human code review.

## Step 2 infrastructure decisions

- Use one locked npm workspace build and a common Node 22 image to avoid compiling four copies. Each container starts its own service with its own database URL. Only the database initializer receives all database passwords. PostgreSQL ownership and revoked public CONNECT isolate the four databases. Prisma migrations now include service-owned domain tables.
- Use a digest-pinned netvark/minio community build because the upstream image pulls failed. Review provenance and maintenance before any deployment. The SDK initializer creates missing buckets and enforces private access without deleting objects. The APIs receive no storage administrator keys.
- Nginx serves the Vite build and resolves proxy targets via Docker DNS. Dependency probes currently open short-lived connections. Revisit pooling and narrow each readiness contract when real workflows exist, particularly independent publication reads. MinIO readiness measures server availability, not per-role object permissions.
- Local verification covered npm installation, client generation, type checking, builds, Compose startup, direct and proxied HTTP checks, four owner connections, twelve rejected cross-database connections and repeat bucket initialization with anonymous HTTP 403. These checks do not establish scenario correctness.

## Step 3 decision records

- **RabbitMQ.** Topic bindings decouple subscribers. Quorum queues provide durable retry forwarding and manual acknowledgement with bounded prefetch. The single-node demo has no host failover.
- **Transactional outbox.** A direct network send cannot commit atomically with PostgreSQL. Save the envelope in the same transaction and relay after commit. Expiring claims avoid network waits inside SQL locks. Retain published history.
- **Idempotent consumers.** A process may die between broker confirmation and updating the outbox or between SQL commit and acknowledgement. A unique inbox key and the effect share one transaction. Duplicate delivery is expected.
- **Independent workers.** Scale relays and consumers separately from HTTP traffic and reserve distinct urgent queues for future work. Separate payment and allocation workers now run alongside the probe.
- **External effects.** Local SQL cannot prove what a vendor did after a timeout. Require provider operation keys, queryable outcomes and reconciliation before claiming stronger guarantees.

See [events](events.md) for transport semantics. AI assisted the implementation and integration tests. These infrastructure checks do not cover business invariants or scenario 17.

## Step 4 | Application and fee decisions

The assessment on page 4 says “An applicant pays. The gateway times out, then sends the success callback twice, one of them an hour late.” Finance requires one exam fee per applicant. Page 3 sets INR 500, full eligible waiver and potentially inconsistent callback and query results. Invariant 1 governs charging and invariant 10 protects candidate records. Objection fees and their refunds belong to Scenario 9 and remain unimplemented. The form deadline printed in the brief differs from the supplied planning deadline of 20 December 2026, 17:00 IST. Neither defines candidate eligibility dates.

### Policy assumptions

- One account per normalized email, one application per account and examination. The demo has one exam. Email verification, identity deduplication across multiple accounts, age limits and documentary eligibility are unspecified and excluded. The reviewer configures full waiver eligibility before submission. Scribe and ground-floor flags are recorded separately. Three distinct numbered preferences represent the fictional 30 districts.
- UTC server clock, inclusive opening and exclusive cutoffs. Sample application window [2026-01-01, 2030-01-01), new fee initiation before 2030-01-02. A timely operation may settle later. Repeated requests return the existing reference even after the cutoff. Injected clock checks cover both boundaries. The simulator clock only advances the selected operation's callback timestamp.
- DRAFT permits profile, district and photo edits. Submission requires all details and a stored photo. It changes the application to SUBMITTED with a fee due or WAIVED with no payment. Only successful reconciliation changes SUBMITTED to PAID. Row locks serialize edits, submission and initiation. The submitted photo is frozen in this slice. Scenario 5 needs a separate versioned replacement workflow.
- JPEG or PNG up to 1 MiB and 16 million decoded pixels are demonstration limits. Sharp verifies and re-encodes to JPEG, removes metadata and bounds image dimensions. The application role can only get and put candidate photo objects. MinIO upload precedes metadata commit. A failed commit or replaced draft can leave an unreferenced private object. Future cleanup should compare object keys with Photo.object, protect in-flight uploads with a grace interval and recheck references before deletion. No automated deletion is active.

### Money and reconciliation

1. Payment.id identifies the single job. A unique application foreign key prevents competing initiations. The immutable reference is the gateway operation key. Initiation commits PENDING, history and payment.requested together. The RabbitMQ inbox activates the job, then the worker claims it without holding a SQL transaction over HTTP.
2. The simulator uses Node's built-in SQLite on its private volume to keep a single operation per reference independent of the service databases. It records the debit before a timeout. A replay increments call count without repeating the debit. The same operation key is reused when no operation can be found. This is a local simulator contract, with no claim of guaranteed real vendor behavior.
3. HTTP acceptance keeps PENDING. Transport failure or timeout becomes UNKNOWN. HMAC-SHA256 callbacks append individual Receipt rows and wake active polling. The worker queries the authenticated gateway and records observations in Attempt. Pending evidence remains open. Consistent FAILED ends the attempt. Conflicting terminal evidence before settlement enters REVIEW, including a later success callback after a failed query. A verified SUCCESS query for the same operation, 50,000 paise and one charge permits settlement absent opposing evidence. Late negative callbacks after settlement are retained without reversal. FAILED and REVIEW block further debits. Their manual resolution and legitimate fresh retries after definitive failure are future work.
4. SUCCEEDED, one Ledger row keyed by payment, application PAID, history and payment.succeeded share one transaction under the application lock. Duplicate success callbacks cannot add another posting. If a worker dies, durable messages or lease expiry permit recovery. Outbox publication and consumption remain at least once. Callback deliveries can be repeated and are separately auditable.
5. Demo risk boundaries include shared local candidate credentials, synthetic-only data, HTTP on loopback, eight-hour server-side sessions with hashed tokens, salted scrypt password hashes, HttpOnly SameSite=Strict cookies and a required custom mutation header without cross-origin grants. Use TLS and Secure cookies, authentication throttling, session expiry cleanup, secret rotation and independent security review before public hosting. The gateway key is generated in a private named volume. The reviewer password is derived locally and must stay out of Git. The MinIO client is from a digest-pinned community build. No external payment or card capture.

### Executed evidence

- Docker runner on a fresh synthetic account observed TIMEOUT after one simulator debit, UNKNOWN with zero local postings, then PAID after the first success. The second authenticated success was delivered with sentAt exactly 3,600,000 ms later. Two receipts, one external charge, one 50,000-paise ledger entry, one success transition and one consumer-confirmed success event. This advances virtual time, without waiting a wall-clock hour.
- Nine candidate tests and eighteen transport tests passed with zero skips. Eight simultaneous initiations returned one operation. Rollback, stale callbacks, conflicting responses, waiver, private image access, malformed uploads and cutoff boundaries were exercised. Separate recovery script stopped the payment worker before initiation and verified one debit and posting after restart. This is distinct from the transport suite's SIGKILL test.
- Browser verification used a fresh synthetic registration, saved preferences, uploaded the generated demo photo, reviewed and submitted, observed pending then paid, refreshed and signed back in to verify the dashboard. Mobile viewport and browser upload via native file chooser were not separately exercised.
- AI assisted implementation, documentation and test execution. Review still needed for production security and unimplemented scenarios.

## Step 5 | Examination centre allocation

Scenario 2 (page 5) says “Allocation runs for 9 lakh applicants. No centre is overfilled, every accessibility need is met, and running it again gives an identical result.” The controller also requires fair, reproducible allocation, ground-floor seats and scribes. Invariants 2 and 3 apply per centre and shift and per active candidate. Invariant 10 limits candidate reads. The brief specifies three district preferences, application time, 450 centres of 200–1,200 seats, 30 districts and three shifts over two days. It gives no runtime threshold, required random seed, fallback order, accessibility quotas or residual tie-breaker.

### Input and authority

- Assume a submitted PAID or WAIVED application is eligible. Use submission time rather than account creation or payment time. Each immutable eligibility event includes a full snapshot. Application-service imports existing terminal applications at startup from its own records. Exam-service applies newer versions transactionally with the inbox. Gaps across non-eligibility transitions are harmless for full snapshots. The projection is eventually consistent. Wait for expected intake before triggering. There is no global registration-close barrier, revocation workflow or automatic rerun after later events.
- Exam-service owns Examination, Eligible, Centre, AllocationRun, Inventory and Decision in migration 202612190003_allocation. The district is a bounded integer on the centre. The slot code is centre times ten plus shift. Shifts 1 and 2 are day one, 3 is day two. Each centre has the same configured capacity each shift. The run copies all three slot inventories. Reviewer edits change the next inventory only.
- Application-service authenticates the forwarded session through /me. No grant comes from a role header. Candidate queries are limited to the session's account and current demo examination. The reviewer sees counts and identifiers without photos, names or payment references.

### Deterministic policy preference-rounds-v1

1. Sort by submission UTC milliseconds then application UUID lexical order. UUIDs are stable business identities for this input, independent of storage position or run ID. Process everyone for choice one, then remaining applicants for choice two and then three. A first choice beats an earlier applicant's second choice. No randomness or seed.
2. For each district, group seat ranges by type, then centre, shift and ascending seat number. Assume numbered seats 1 through scribes include a scribe and ground access, up to ground are ground-floor and the rest ordinary. Scribe requests always use the combined resource. This suite models the scribe as reserved support capacity, without a second candidate seat.
3. Try the least specialized compatible range first. A flexible applicant can use a ground seat only if remaining ground capacity exceeds outstanding ground demand. The same reserve applies to scribes. This works with the nested accessibility categories and the unrestricted fallback below. It does not model arbitrary combinations of accommodations.
4. After preference rounds, try any district in ascending numeric order. This is an explicit demo assumption pending board approval. Store PREFERENCE_1/2/3, FALLBACK or NO_COMPATIBLE_SEAT. No compatible capacity produces an INCOMPLETE run and no active switch. The algorithm is greedy. It does not globally maximize preference satisfaction or minimize travel.
5. Sorting costs O(N log N + S log S) for N candidates and S centre-shifts. Seat cursors advance monotonically. Three preference passes plus fallback cost O(N × D + S) with D = 30 districts. Memory is O(N + S) for the fixed district set. No database calls occur in the pure allocation loop.

### Versioning and failure boundaries

- Each reviewer UUID identifies an idempotent request per exam. The exam row lock serializes version creation, a partial unique index limits each exam to one outstanding job, and the outbox atomically records its request. The durable consumer activates a READY job via the inbox. One allocation-worker can process one large job at a time and replicas can claim different jobs with SKIP LOCKED.
- Claims expire after 120 seconds, renewed between bounded batches. At most three compute attempts use separate attempt numbers. A late worker cannot finalize after losing its attempt. A SQL constraint makes a candidate and physical seat unique per run attempt. The composite inventory foreign key and seat range checks prevent capacity overrun. Earlier staged attempts stay isolated.
- Read the eligible projection in keyset pages. Stage decisions in batches of 15,000 with the full input tuple [application, candidate, submittedMs, qualifiedMs, preferences, ground, scribe, version, stage]. A revision fence under the examination lock rejects intervening eligibility or capacity changes. A failed attempt's partial rows are diagnostic only. Only the current completed attempt is active. The previous active pointer survives failure or shortage. Completion, activation and the completion event commit together.
- The input SHA-256 covers the algorithm version, sorted inventory tuples and sorted candidate snapshots. The isolated exam namespace, run UUID, worker times and database insertion order do not enter it. Output hashes newline-delimited application UUID, candidate UUID, slot × 2048 + seat and preference rank, separated by pipes in the same stable candidate order. Fallback rank is 4 and unallocated code/rank are zero. A second implementation in PostgreSQL recomputes the persisted full-run output. Keep the algorithm version with the snapshot for replay. Historical run inspection is supported, not a separate replay UI.

### Executed full-scale evidence

The dedicated runner imported complete synthetic eligibility facts in 30,000-row batches through the exam-owned fixture. It bypassed individual fee requests and 900,000 broker messages. Separate live API tests exercised paid, waived, unpaid and draft behavior across RabbitMQ. The fixture used deterministic identifiers, tied timestamps and skewed first choices. Each of 450 centres had 700 seats per shift, including 90 ground-floor places with 30 scribe-enabled. Total capacity was 945,000 over 1,350 centre-shifts.

| Metric | Version 1 | Version 2 |
|---|---:|---:|
| Eligible / assigned | 900,000 / 900,000 | 900,000 / 900,000 |
| Unallocated / overfilled slots | 0 / 0 | 0 / 0 |
| Duplicate candidate, application or seat | 0 | 0 |
| Ground requests including scribes / scribe requests | 89,493 / 21,951 | 89,493 / 21,951 |
| Unmet accessibility / preference label errors | 0 / 0 | 0 / 0 |
| Fallback placements | 22,500 | 22,500 |
| Read and parse | 11.331 s | 7.956 s |
| Allocation including canonical hashes | 5.251 s | 9.812 s |
| Decision persistence | 46.678 s | 39.306 s |
| Request to observed completion including polling | 65.039 s | 59.087 s |
| Worker process lifetime peak RSS | 760,308 KiB | 818,224 KiB |

Fixture preparation including login took 31.289 s. Total including both runs, polling and independent SQL checks was 174.565 s. Both versions matched.

- Input SHA-256 `d55bacc2e00333e3c03ebbab47ebae8521564e8a5e47f49d455263fb2c6ed421`
- Output SHA-256 `066875a9a30e48d2fd58481794f07e34bdd3251a7e0ad537d17a65f13cca9d79`

This measures the local Docker stack. Persistence dominated. Retaining snapshots consumes disk on every rerun. The recovery test injected an expired RUNNING lease and one staged decision. It did not kill the full-scale worker. The smaller capacity-shortage case allocated 82 of 90 and preserved the last complete version. AI assisted the implementation and tests.

Final regression checks passed 18 infrastructure, 9 candidate/payment and 6 allocation tests with zero skips. The independent Scenario 1 command again confirmed two receipts and a single 50,000-paise entry. Browser verification on board-demo moved from awaiting allocation to 27/27 active seats twice with identical checksums. A candidate requesting ground access and a scribe saw first-choice District 3, Centre 31, day 1, shift 1, seat 1 in version 2. This small portal demonstration is separate from the full-volume runner.

## Step 6 | Recoverable admit cards

Scenario 4 says “Admit card generation for 9 lakh candidates runs in the background. A worker is killed halfway, and the run finishes with no gaps and no duplicates.” The brief requires one PDF per candidate with photo, centre, shift and publicly checkable QR. Invariants 8 and 10 require online revocation and private candidate access. The 48-hour download forecast is a separate capacity concern.

### Ownership and eligibility

Migration 202612190004_cards adds CardCampaign, CardJob, AdmitCard and CardFailure to exam_db. One campaign belongs to one allocation version. Completion goes through the existing outbox and inbox. Startup reconciles the active board-demo run. Duplicate activation uses the existing campaign. Stale events cannot activate anything. A completed run must be current, non-empty and fully allocated. New activation immediately excludes the previous run from both download and verification, even during event lag.

Keyset pagination over the winning allocation attempt selects assigned PAID and WAIVED snapshots. Each short transaction advances a locked cursor and inserts up to 40 contiguous jobs keyed by run and offset. The normal worker ignores synthetic examinations including historical Step 5 runs. Only the explicit test harness enables a named synthetic campaign and scopes its child processes to it. The benchmark generates real assignments using the Step 5 projection fixture and uses fictional names and a shared synthetic portrait.

Normal jobs retrieve up to 16 sources over POST /internal/card-sources with a private service credential. Application-service checks the immutable submitted profile, eligible state and stored JPEG digest. The worker checks candidate and application identifiers, application version and photo SHA-256 against the response and snapshot. It records the photo digest with the card. There is no cross-database query or substitute on source failure. Profile and photo immutability after submission is a Step 4 assumption. Later reissues need a separate revision within an allocation.

### Recovery and consistency

The independent worker claims one range per slot with SKIP LOCKED, a fresh UUID fence and a 30-second lease. It renders and uploads outside transactions. A timed-out claim can be replaced. Completion checks the fence, unexpired lease and current allocation, inserts all card rows and advances the campaign atomically. A stale owner cannot commit after a new claim. PostgreSQL holds the durable backlog. The broker message is acknowledged after campaign creation. No per-PDF broker acknowledgement is necessary. Failed ranges are retained for diagnosis and authorized retry as detailed in docs/events.md.

Each range stores complete individual PDFs in a private MinIO pack with a run, part and SHA-256 key. The card index holds offsets, lengths and per-file SHA-256. A retry of the same bytes after an ambiguous PUT converges on the same key. Changed bytes yield a distinct object. Only committed references are served. Logical immutability depends on the writer following this convention. MinIO object lock is not enabled. See docs/operations.md for orphan handling.

Application login identifies the owner of GET /mine/card and /mine/card/download under the exam proxy. Pending returns 202. The API uses a read-only MinIO identity, checks range length and hash and rechecks validity before sending a private no-store attachment. The worker has bucket-scoped get and put rights. Each run/candidate pair is unique. Allocation version doubles as card version. QR tokens use a 144-bit truncated HMAC over run and candidate. Public GET /verify/:token checks the unique database record, withdrawal marker, completed run and active pointer on every request. It returns only validity. Public checks survive source and object service outages while exam_db remains available. Authenticated requests still depend on application-service for session validation. No separate highly available read replica or independent replay pipeline was implemented.

The renderer uses pdf-lib, an embedded JPEG and a one-bit QR image. Fixed-size content streams allow template reuse for identical photos and matrix dimensions. The application UUID doubles as roll number. Demo schedule, centre names and street addresses are synthetic assumptions. The built-in font has limited character coverage. Unsupported names fail the batch visibly and need a Unicode font before wider use.

### Acceptance evidence

On 19 December 2026 run a1a13ecd-cefe-4e73-a059-e0d52fd8be09 used four real Node processes and 900,000 candidates. The harness limited claims to the first half, then admitted one more job and stopped it at the post-upload barrier. It observed PID 32 exit by SIGKILL with 450,000 ready and 450,000 unfinished. A different fence completed the 250 interrupted cards at the same key after 30.448 seconds. All cards were ready after 185.980 seconds of generation. The runner reported PASS Scenario 4 in 410,634 ms total.

An allocation join and primary keys established full coverage and uniqueness. The audit read all 3,600 objects and checked all 900,000 slices for contiguous boundaries, hashes, PDF headers, cross-reference offsets, photo and QR resources. Thirteen sampled documents parsed and decoded to valid public URLs. No missing or duplicate rows, one retry and zero terminal failures. The separate live check authenticated a synthetic applicant and compared the downloaded PDF photo with the private source. See docs/operations.md for storage and performance.

Regression evidence includes 18 infrastructure, nine candidate/payment, six allocation and three card test groups with no skips or failures. Scenario 1 passed independently with one charge and one ledger effect. The full Scenario 2 double-run evidence remains from Step 5. Its algorithm was unchanged. The full Scenario 4 run preceded the addition of urgent reviewer retry scheduling. No Scenario 5 or 6 acceptance claim.

After adding urgent scheduling, all three card groups passed again, including the 1,000-card SIGKILL test with 250 reclaimed in 30.460 seconds. Through Nginx the reviewer summary returned 38/38 ready for version 7. A downloaded v7 PDF rendered and its decoded QR validated. The superseded v4 token returned HTTP 404 and false. The candidate dashboard showed a real card and download link in the browser. Browser automation expired at download and timed out on reconnect. The download, reviewer status and QR responses were checked separately over HTTP. A request during container replacement returned 502 and a request during version transition returned pending JSON. Only a current ready PDF should be opened.


## Step 7 | Resumable scanning

The exact scenario reads “A hub's upload breaks halfway, then resumes. Another hub uploads the same batch twice.” No batch size is specified. The agency describes 30 district hubs sharing around 200,000 images per night. This is a capacity expectation. The scenario uses 100 images for a precise midpoint. Invariant 4 requires no lost or twice-scored sheet, 5 requires image provenance and 10 protects sheet privacy. Invariant 6 still requires a future final-key completeness gate.

### Contract and decisions

- Migration 202612190005_scans seeds 30 ScanHub records. Private local credentials are generated by bucket-init. The authenticated roster endpoint in exam-service checks the active completed run and returns only candidate IDs and shifts. A reviewer-only synthetic fixture submits eligible synthetic records for normal allocation. Synthetic runs never trigger card generation. No service reads another owner's database.
- Under /api/evaluation/hubs/{hub}/batches/{batch}, POST an ordered manifest with id, exam, run and up to 500 unique sheets containing candidate UUID, shift and SHA-256 digest. GET returns durable receipt IDs and progress. PUT /{candidate} sends one PNG up to 256 KiB. A hub must present its own bearer credential and register the matching manifest before uploading or reading progress. Any enabled agency hub with the exact manifest may resume. The reviewer simulation uses the /review/hubs prefix and server-verified admin sessions with X-Portal. POST /review/plan generates isolated synthetic scan data. POST /api/exam/admin/scan-fixtures prepares the synthetic allocation.
- ScanBatch pins an immutable manifest to the validated allocation at opening. One allocation per candidate implies one logical AnswerSheet per exam and candidate. Shift and run are checked attributes, so changing shift cannot evade uniqueness. An open batch remains pinned across retries. Operational assumption: freeze allocation for scanning. Reassignment after scanning requires manual reconciliation. Attendance is not yet integrated.
- ScanReceipt is a unique batch/sheet checkpoint. Resume lists completed candidates and sends only missing files. An interrupted image restarts from byte zero. Hub identity and batch ID are excluded from sheet identity. A reused batch ID with altered manifest or an already accepted identity with conflicting content returns 409. Checksum mismatch or invalid image returns 422. ScanAudit retains submission outcomes. Malformed entries leave the batch incomplete but unrelated valid sheets can progress. Corrected bytes need a new manifest ID.
- The write path validates PNG decoding and hash, stores a private content-addressed object under run/candidate/digest, then commits acceptance. A crash before SQL commit can leave an unreferenced object. Retry uses the same key. Concurrent requests with different bytes use different keys and only one wins the unique insert. No distributed transaction or automatic orphan deletion is assumed. The acceptance counter and completion timestamp are updated only for new receipts. Upload completion means durable custody, independently of recognition progress.
- The simulator generates a deterministic PNG with 150 four-choice rows in three columns. Recognition samples the synthetic cells, returns A–D or an empty string per answer, and routes ambiguous marks to REVIEW. This is a fixed-format demonstration. No production OMR, manual adjudication, scoring, key processing or result workflows are included. See docs/events.md for acknowledgement and retry details.


### Scenario 7 acceptance evidence

The packaged runner on 19 December 2026 used batch d87584c4-1b7d-4061-b162-df4d67d2c040. Hub 1 disconnected halfway through the HTTP body of image 51. The server recorded the interruption with 50 durable receipts and no completion timestamp. A fresh client reopened the same manifest and sent only the remaining 50. The first 50 receipt rows remained unchanged. Hub 2 submitted the complete batch twice with 200 duplicate image submissions. The original completion timestamp stayed unchanged. Both a modified manifest and a conflicting image under a new batch ID returned 409. The latter fixture remains incomplete by design.

The runner compared all 100 private objects byte-for-byte, verified every SHA-256 and all 15,000 synthetic answers, and checked 100 unique logical rows, 100 receipts, zero gaps and 200 confirmed distinct outbox publications. It checked the future scoring queue without consuming messages. PASS in 16.626 seconds excluding setup. See docs/operations.md. The recovery test seeds a persisted abandoned processing lease and verifies the live worker reclaims it and the stale owner cannot commit. It does not kill the ingestion worker. No claim of scoring correctness, confirmed attendance, or Scenario 8 completion.

The final regression run passed 18 infrastructure, nine candidate/payment, six allocation, three card and four scan tests (40 total, zero failures or skips). Scenario 1 passed within the candidate tests. The 900,000-record allocation and PDF benchmarks were not repeated. The later deployed walkthrough covered reviewer actions through release.

## Step 8 | Versioned merit preview

Scenario 10 says “The revised key changes 3 answers and drops 1 question. Every affected sheet is re-scored, normalisation is recomputed, and each candidate can see why their marks changed.” No volume is specified. The fixture uses three real allocated shifts of 20 synthetic candidates each, constrained by scribe capacity at the first centre. Deterministic candidate IDs drive the existing PNG simulator. Exam-service supplies explicit synthetic dates and PRESENT facts over the authenticated roster API for this isolated fixture only.

Migration 202612190006_scores adds ScoreInput, Calculation, PaperKey, RawScore and Merit. Recognition version 1 stores the original sheet reference, checksum, ready event and recognized answers. Three immutable keys and a frozen roster belong to each calculation. Reasons, reviewer identity and correlation IDs are retained. Request UUID and expected base version guard retries and concurrent edits. Unique sheet and candidate scores per calculation enforce invariant 4. Question deltas, image provenance and formula history support invariant 5. No mutable update to a sealed calculation, input, paper, raw score or rank is permitted by the migration triggers.

Each paper has 150 items. Store 4 quarters for a correct choice or a dropped item (including blank), 0 for other blanks and −1 for incorrect. Multiple accepted letters count once. Every revision scores all three papers again. For population-z-v1, normalized = ((raw − shift mean) / shift SD) × overall SD + overall mean. Use population SD across the complete PRESENT population, exact integer quarter sums and sums of squares, 40-digit decimal calculations and one final rounding to two decimal places (half away from zero). A constant shift receives the overall mean. Empty shifts block completion. Rank by rounded mark descending, incorrect count ascending, earlier DOB, then lowercase candidate UUID ascending. The last tie-break, SD convention and midpoint rule are assumptions.

Unknown attendance, missing present DOB, absent-sheet conflicts, missing or unreadable inputs and empty shifts prevent activation. Only the highest COMPLETE version is the current reviewer preview. A failed or incomplete successor leaves the prior preview readable. A provisional or older final preview must never be treated as a publication decision. Attendance integration, signed attendance closure, objections and release remain outstanding. Outside the fixture the reviewer must attest all facts against the complete authenticated allocation. This is a bounded demonstration for at most 500 allocated candidates per exam, not a full-volume ranking implementation.

Candidate explanation GET /api/evaluation/explanation/{id}/{candidate} compares a completed final revision with its preceding completed version. It requires the matching session or, only for synthetic merit fixtures, an individual HMAC capability. It returns revision reason, changed items and their contribution, raw movement and normalization effect without totals or ranks. Synthetic links do not expire and are for local review only. The reviewer interface supplies individual links. Public result access remains disabled.

Acceptance evidence for synthetic-scan-merit-d08d3b4d-aa11-445c-9392-bf0b7124e112: shift 1 Q1–3 changed from A/B/C to B/C/D and Q4 was dropped. Independent two-pass statistics, question contributions, all 120 raw rows, normalized marks, merit order and 60 individual explanations matched. One shift 1 raw mark moved 8.75 → 9.75 and normalized 9.15 → 9.50. A shift 2 raw mark stayed 10.50 while normalized moved 10.88 → 11.39. All 40 candidates outside shift 1 changed normalized marks. Duplicate deliveries and simultaneous revision requests produced one version. Version 1 remained unchanged. An UNKNOWN attendance successor blocked and left version 2 effective. Separate SIGKILL testing interrupted a real scoring process after 20 rows and recovered 40 under a new fence. Scenario 11 remains unverified at its required scale.

Verification passed 40 existing tests plus four scoring groups, including 200 seeded random papers. Scenarios 1 and 7 passed again. No large allocation or card benchmark was repeated.

## Step 9 | Scheduled result reads

Reviewer GET /api/publication/admin/{exam} lists editions. POST /api/publication/admin/{id}/schedule requires a current complete final snapshot and one future UTC minute. Authorization freezes that version. The schedule is immutable. Later versions need separate authorization. GET /api/publication/mine uses session identity, no-store and a server-clock check on every read. A single SQL query selects the highest released version per exam before matching the candidate. Marks, rank and per-question and normalization changes come from publication_db. There is no public time override. The old explanation preview now also requires reviewer authentication.

No timed background mutation is needed. The API release boundary is exact, while the UI refreshes every five seconds. Session validation still depends on application-service. The scoring limit is 500 candidates, with reviewer-attested or synthetic attendance. Scenario 12 is PARTIAL. See the outage and load evidence below.

Step 9 integration passed with 60 rows per edition. An isolated HTTP router using TestClock hid results at T minus 1 ms and released them at T. Another candidate saw no rows for this exam. Revised explanations matched. Replaying version 2 could not replace version 3. The original evaluation explanation route is now reviewer-only.

## Scenario 12

“Results go live at the announced minute, for everyone at once. Lookups keep working at peak even with the scoring services stopped.” Run `./scenarios/scenario12.ps1` after startup. The publication test verified all 60 roster IDs with an injected clock at T−1 ms and T, rejected incomplete and provisional scheduling, verified immutable versions and owner access. Both scoring containers exited at 18:22:15 UTC on 19 December 2026. The live owner lookup hid the result before 18:24 UTC and returned the expected version 2, rank, normalized marks and explanation at T+139 ms. A different authenticated user received no result. Both containers remained stopped throughout offline load and were restarted. The 500-candidate scoring limit remains. Full peak unverified, see operations.
