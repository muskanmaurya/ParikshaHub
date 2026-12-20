# Event transport

Active subscriptions cover infrastructure probes, candidate fee reconciliation, eligibility, allocation, card campaigns, scan ingestion, scoring inputs and publication imports. Department callbacks remain future work.

## Contract

```json
{
  "eventId": "9cff111d-756e-4cf4-bc27-7872da378e58",
  "eventType": "infra.probe",
  "schemaVersion": 1,
  "occurredAt": "2026-12-19T12:00:00.000Z",
  "producer": "application-service",
  "correlationId": "demo-run-01",
  "payload": { "label": "local check" }
}
```

Use a new UUID once per logical event. Copy the request correlation ID across the workflow. Use optional causationId (parent event UUID), aggregateId (nonempty string) and aggregateVersion (nonnegative integer) when applicable. occurredAt uses UTC ISO 8601 with Z. Inject systemClock or TestClock and use now().toISOString(). Broker expiry and SQL leases use infrastructure time.

Zod validates the envelope, retaining unknown fields. Payload must be an object. The handler validates the event type and payload before committing. Probe label is a string of at most 100 characters. Malformed envelopes, unsupported versions (anything other than 1) and PermanentFailure go straight to quarantine. Extra probe fields are ignored. No schema translation, aggregate ordering or gap repair yet.

## Routing

| Resource | Role |
|---|---|
| ph.events | Durable topic exchange shared by four owner relays |
| infra.probe.v1 | Exact binding for infra.probe from any owner relay |
| ph.infra.probe.v1 | Durable quorum queue for probe-worker, using application_db |
| ph.infra.probe.v1.retry.1000, .retry.5000, .retry.30000 | Private per-consumer delay queues, suffix in milliseconds |
| ph.infra.probe.v1.dead | Durable quorum quarantine for this consumer |

Name routes domain.action.vN and queues ph.domain.consumer.vN. Add distinct queues for independent subscribers. Scale replicas on the same queue. Declare all required bindings before enabling a producer. Mandatory routing only proves at least one queue matched. A missing second subscriber cannot be detected by confirms alone.

## Durable writes and publication

1. Within the owner's Prisma $transaction, write state then await enqueue(tx, event, routingKey). A thrown error rolls back both. Generate stable event IDs outside retried transactions.
2. Each owner relay polls its database. A single SQL statement claims up to ten due rows with FOR UPDATE SKIP LOCKED, a UUID token and 120-second lease. The transaction ends before AMQP I/O. Only the current token can complete a row. Stale claims expire. A crash after publish can duplicate delivery.
3. Publish persistent JSON with mandatory routing on a confirm channel, one outstanding write per channel. Wait for confirmation and drain when required. A returned message overrides a positive confirm. On nack, timeout (5 seconds), disconnect or return, retain the event and record failure. Retry indefinitely at 0.5, 1, 2, 4 seconds and so on up to 60 seconds. Inspect attempts, lastError and nextAttempt for stuck rows. Correct bindings or connectivity to recover. Never purge published history automatically.
4. Sessions reconnect with exponential delay from 500 ms to 15 seconds plus up to 200 ms jitter. Workers recreate channels, bindings and subscriptions. SIGTERM/SIGINT stop intake and allow current work to finish within 8.5 seconds. Unacknowledged work is recoverable after connection loss.

## Consumer policy

Await db.$transaction(tx => once(tx, stableConsumerName, event, apply)). The composite inbox key is inserted with ON CONFLICT DO NOTHING. Competing transactions wait on PostgreSQL uniqueness. Only the winner runs apply(tx). Throw to roll back both receipt and effect. Resolve only after commit. The worker acknowledges committed work and completed duplicates. The probe records just its receipt.

Transient failures use confirmed mandatory sends through RabbitMQ's default exchange directly to that consumer's retry queue. Preserve body, identifiers and headers. Add ph-original-key, ph-error, ph-failed-at and ph-attempt (one-based destination attempt). Acknowledge the original only after handoff. Failure closes the session and leaves the delivery unacknowledged. A crash after handoff can duplicate work.

Default MAX_ATTEMPTS=4 includes the initial delivery. RETRY_MS=1000,5000,30000 selects fixed TTL queues, reusing the final delay if needed. Quorum retry queues use reject-publish overflow and at-least-once dead-letter forwarding back to the source queue. Main queues use the same protection for broker delivery-limit dead lettering. Broker redeliveries are separate from application attempts. Ensure old delay queues drain before retiring bindings. Permanent or exhausted messages are sent to .dead. Inspect restricted DLQ contents and logs, correct the cause, then replay via a confirmed send to the original consumer queue with the same event and correlation IDs and reset attempt count. Acknowledge the DLQ copy only after success. No automatic redrive.

CONCURRENCY controls serial consumer slots, PREFETCH bounds buffered messages per slot (both default 1). priorityLane adds separate .urgent and .bulk queue and routing suffixes. Assign separate workers to reserve urgent capacity on RabbitMQ 4.1 quorum queues. Running jobs cannot be preempted. The card worker uses database priority lanes instead of this optional broker configuration.

## Boundaries

At-least-once delivery does not guarantee exactly-once external effects. Add business uniqueness for different IDs describing the same operation. Use stable vendor keys and reconciliation for money, object writes and notifications. This local single-node broker cannot survive volume loss. Demo AMQP uses shared credentials and plaintext inside Compose. Use TLS, scoped identities, protected DLQ access and monitored backlog before production. Never put secrets or real personal data in events or errors.

## Candidate workflow v1

application-service commits a History row, increments Application.version and inserts an OutboxEvent for every transition below in the same PostgreSQL transaction. Exchange ph.events, routing key candidate.<eventType>.v1. Envelope aggregateId is the application UUID and aggregateVersion is its incremented integer version. All events include applicationId, examId and stage. Payment events also include paymentId. Never publish identifying profile data, credentials, raw images or payment secrets. HTTP correlation IDs flow into the outbox. Reconciliation events use the original payment request correlation ID.

| Event type | Meaning | Stage |
|---|---|---|
| application.created | Draft saved with profile and preferences | DRAFT |
| application.updated | Draft details changed | DRAFT |
| application.photographed | Private photo reference committed | DRAFT |
| application.submitted | Submitted with outstanding fee | SUBMITTED |
| application.waived | Submitted under full waiver | WAIVED |
| payment.requested | Unique payment operation reserved | SUBMITTED |
| payment.unknown | Timeout or inaccessible provider | SUBMITTED |
| payment.failed | Failed gateway query | SUBMITTED |
| payment.review | Contradictory observations | SUBMITTED |
| payment.succeeded | Fee receipt and ledger entry committed | PAID |

payment-worker binds candidate.# to durable quorum queue ph.candidate.reconciliation.v1, with the standard .retry.1000, .retry.5000, .retry.30000 and .dead suffixes. The relay retains publications when this binding is not ready. The worker records inbox receipts for all these transitions. Only payment.requested activates the persistent reconciliation job in the same transaction as its receipt. Delayed activation is conditional on a pending, inactive payment. Replayed jobs retain a stable reference. A separate loop in that worker claims due work for 15 seconds. It polls unresolved operations every three seconds, independently of bounded broker handoff retries.

Allocation uses the dedicated complete snapshot below. The payment queue remains independent.

## Exam integration v1

All routes use ph.events. Application and exam startup declare the bindings before serving requests. The allocation worker reasserts subscription topology on reconnect. Each subscriber uses the standard inbox and retry/DLQ policy. Correlation IDs pass from application transition or reviewer request through the outbox.

| Routing key | Producer → durable quorum queue | Meaning |
|---|---|---|
| eligibility.confirmed.v1 | application-service → ph.exam.eligibility.v1 | Full eligible application projection |
| exam.allocation.requested.v1 | exam-service → ph.exam.allocate.v1 | Inbox transaction moves a queued job to READY |
| exam.allocation.completed.v1 | exam-service → ph.exam.completed.v1 | Durable handoff to card-worker |

Event types are routing keys without the .v1 suffix. Eligibility aggregateId is application UUID and aggregateVersion is the owner version. Payload contains exam, application, candidate, submitted and qualified UTC timestamps, three ordered integer preferences, ground and scribe booleans and PAID or WAIVED stage. No photo, name, secret or amount. The one terminal eligibility event uses the application UUID as its stable event ID. Existing eligible records without this ID get an outbox event at startup. Older and equal snapshots cannot replace newer data. Versions may skip unrelated application transitions because the payload is complete. Eligibility revocation is outside this slice and would require a new version and event ID.

Both allocation payloads contain exam, run UUID and integer version. The completed payload adds output (canonical SHA-256). Aggregate ID is exam, version is allocation version, and the two event types carry distinct event IDs. The completion event commits with activation only.

## Card generation

The existing exam.allocation.completed.v1 binding feeds ph.exam.completed.v1. The card worker checks the producer, event type and run identifier, then locks the demo examination and resolves its current completed allocation. The inbox record and campaign creation commit together before acknowledgement. Old, inactive and benchmark completions have no generation effect. Startup also reconciles the demo pointer. Broker retries and dead letters follow the shared consumer policy above.

No new PII-bearing event or per-card broker message is required. The campaign is the durable handoff to the exam-owned PostgreSQL job queue. Run and part identify a bounded candidate range. The run correlation ID accompanies processing logs. Each free demo slot checks the URGENT lane before requesting bulk work. Reviewer redrive uses this lane. Already running work cannot be preempted. Ordinary failed processing returns to the delayed bulk queue after 2, 4 or 8 seconds. A fourth failure parks the job in FAILED with CardFailure history. A lost worker leaves a 30-second lease. A successful claim after repeated expirations enforces the attempt ceiling before rendering. Redrive resets attempts and retains failure history. Future photo reissues can use the urgent lane but require a new immutable revision and source contract.


## Scan ingestion v1

Evaluation-service declares both durable quorum bindings on ph.events before serving requests. Both events use a fresh event UUID, correlation ID from the first accepted upload, producer evaluation-service, sheet UUID as aggregate ID, and payload {sheet, exam, run, shift}. Images, candidate names, raw answers and credentials stay out of the broker.

| Routing key | Event type | Aggregate version | Queue and transaction |
|---|---|---:|---|
| scan.sheet.stored.v1 | scan.sheet.stored | 1 | ph.evaluation.ingest.v1. First logical sheet insert, receipt, audit, counter and outbox commit together. |
| scan.sheet.ready.v1 | scan.sheet.ready | 2 | ph.evaluation.scoring.v1. Fenced recognition, answers, audit and outbox commit together. Scoring inbox projection from Step 8. |

The ingestion consumer records its inbox entry and activates STORED → QUEUED atomically. Acknowledgement follows commit. The standard delayed retry queues and DLQ protect the broker handoff. SQL workers independently claim due rows with SKIP LOCKED. Unreadable sheets enter REVIEW without a ready event. Transient read failures back off approximately 2, 4 and 8 seconds with jitter before FAILED. A 30-second expired lease can be reclaimed with a fresh fence. First acceptance under another batch ID links a new receipt to the original sheet. No duplicate stored or ready event is issued. Future scoring must enforce its own unique sheet and key-version effect and attendance checks.

## Scoring v1

scoring-worker now consumes ph.evaluation.scoring.v1. It verifies the original READY sheet and commits immutable recognition snapshot 1 and the inbox receipt before ack. Sheet identity also handles duplicate events with new IDs. Existing scans populate inputs only. A reviewer key command creates an exam-owned durable calculation job in evaluation_db. Completion atomically seals scores, statistics and ranks and enqueues two events on ph.events.

Both evaluation.scoring.completed.v1 and evaluation.calculation.completed.v1 route to the durable quorum queue ph.publication.calculations.v1. The envelope producer is evaluation-service, schema version 1, aggregate exam and aggregate version calculation number. Payload contains exam, run, calculation UUID, keyVersion, formula, expected, scored, complete and final. No DOB, answers or marks are broadcast. The binding is evaluation.*.completed.v1. Neither event authorizes release. Attendance is a calculation input, not a separate closure event.

## Publication consumer

publication-worker consumes ph.publication.calculations.v1. It ignores provisional and scoring-only notices. For final calculation completion it reads the authenticated immutable evaluation snapshot, verifies IDs, counts and rank uniqueness, then commits the publication inbox receipt, Edition and all Result rows together. Duplicates are harmless. A late event can populate history but cannot schedule a release. The existing evaluation outbox remains the replay source.

## Routing notes and synthetic payload examples

Use the envelope above with schemaVersion 1. Each example below is the payload only. Substitute fixture identifiers consistently. The routing key includes the suffix, the event type omits it. Candidate routes also omit the candidate prefix from the event type.

~~~json
{
  "payment.succeeded": {"applicationId":"00000000-0000-4000-8000-000000000001","examId":"board-demo","stage":"PAID","paymentId":"00000000-0000-4000-8000-000000000002"},
  "eligibility.confirmed": {"exam":"board-demo","application":"00000000-0000-4000-8000-000000000001","candidate":"00000000-0000-4000-8000-000000000003","stage":"PAID","preferences":[3,1,2],"ground":true,"scribe":false,"submitted":"2026-12-01T00:00:00.000Z","qualified":"2026-12-01T00:01:00.000Z"},
  "exam.allocation.requested": {"exam":"board-demo","run":"00000000-0000-4000-8000-000000000004","version":1},
  "scan.sheet.ready": {"sheet":"00000000-0000-4000-8000-000000000005","exam":"board-demo","run":"00000000-0000-4000-8000-000000000004","shift":1},
  "evaluation.calculation.completed": {"exam":"board-demo","run":"00000000-0000-4000-8000-000000000004","calculation":"00000000-0000-4000-8000-000000000006","keyVersion":2,"formula":"population-z-v1","expected":60,"scored":60,"complete":true,"final":true}
}
~~~

The allocation worker consumes both eligibility and allocation requests. The ingestion worker consumes stored sheets. Each durable consumer uses its own retry and dead-letter queues as described above. Queue order across retries and consumers is not a correctness guarantee. Rely on inbox identity, version checks and authoritative reads. Job leases in owner databases are distinct from broker delivery attempts. Scheduling and timed lookup do not emit a department event.

**Signatures.** Only the internal gateway callback uses this verification protocol. Application-service computes HMAC-SHA256 over the original JSON bytes, decodes the hexadecimal X-Signature and compares equal-length buffers using timingSafeEqual. A valid signature alone does not establish settlement. Repeated receipts are possible. No department signing, delivery, verification endpoint or key exchange exists. A future department protocol would need an agreed key ID, signed raw body and timestamp, freshness checks, durable event deduplication and revision ordering before acknowledgment. There is no current department contract to verify.
