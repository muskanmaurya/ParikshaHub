# ParikshaHub

Algohire Technologies full-stack assessment for a fictional state recruitment exam.

**[Live HTTPS demo](https://parikshahub.13.53.46.203.sslip.io)** · **Walkthrough video URL — TODO before submission** (Drive or Loom, view access, at most three minutes).

[Solution and evidence](docs/solution.md) · [OpenAPI](docs/openapi.yaml) · [Events and queues](docs/events.md) · [Operations and benchmarks](docs/operations.md)

React/Vite calls four Express APIs through Nginx. Application owns identity and fees, exam owns seats and cards, evaluation owns scans and merit, and publication serves released editions. Each owns a PostgreSQL database. RabbitMQ connects independent workers through durable events. MinIO stores private images and PDFs. Payment uses a local gateway simulator without real money. Scanning decodes synthetic PNGs, without production OMR. Notification vendors, delivery and department callbacks are absent.

**Evaluator access.** Request the deployed demo passwords for `candidate@example.test` and `reviewer@example.test` privately from the submitter via the assessment contact. Supply both separately from the public repository and video. Use separate browser profiles and synthetic data only. The shared reviewer can change demo state. Do not use local credentials on the live site or run benchmarks there.

1. Register a fresh synthetic candidate for application, photo, submission and simulated payment. As reviewer run allocation, then as candidate check the seat and download the generated card. Check the QR online.
2. Use the reviewer scan panel for interrupted uploads. For merit and publication use the **separate** 60-sheet fixture linked to the seeded candidate. Follow Step 9 below and check the released rank and explanation as that account. A newly registered applicant does not automatically acquire a scored sheet.
3. Mandatory local runners are `docker compose run --rm scenario1`, `docker compose run --rm scenario2`, `docker compose run --rm scenario4`, `docker compose run --rm scenario7` and `docker compose run --rm scenario10`. Run individually after startup. Read the storage notes before 2 and 4. Test suites and worker commands appear under each module below. See [release load](#scenario-12-and-result-load) and [randomized payments](#seeded-payment-integration-tests).

## Local startup

Install Git and Docker with Compose v2 or newer running Linux containers. From the parent directory run

```sh
git clone https://github.com/muskanmaurya/ParikshaHub.git
cd ParikshaHub
docker compose up --build -d
```

Allow time for first downloads, compilation and initialization. Check `docker compose ps -a` for healthy APIs and infrastructure, running relays and workers including publication-worker, and two successful one-shot jobs (db-init and bucket-init). Open [ParikshaHub](http://127.0.0.1:5173). No host npm installation or .env required.

| Express service | Loopback port | Same-origin prefix | Database |
|---|---|---|---|
| application-service | 4001 | /api/application | application_db |
| exam-service | 4002 | /api/exam | exam_db |
| evaluation-service | 4003 | /api/evaluation | evaluation_db |
| publication-service | 4004 | /api/publication | publication_db |

Append GET /health for liveness or GET /ready for database, RabbitMQ, Redis and MinIO probes. Try [direct liveness](http://127.0.0.1:4001/health) and [proxied readiness](http://127.0.0.1:5173/api/application/ready). Expect HTTP 503 on dependency failure. Inspect logs with `docker compose logs -f application-service`.

Stop with `docker compose down`. Named volumes persist. Reuse the startup command to rebuild after edits.

## Layout and configuration

- apps/web contains React and Vite. Nginx serves the compiled page and proxies API requests.
- services contains four independently started APIs, each with its own Prisma schema, generated client and PostgreSQL role. packages/shared provides HTTP lifecycle, validation, Pino logging, correlation and probe helpers.
- infrastructure holds database and private bucket initialization plus proxy configuration. PostgreSQL, Redis, RabbitMQ with management and MinIO use the Compose network without host port mappings.
- workers contains the shared process entry point. tests contains real PostgreSQL and RabbitMQ integration tests. simulators contains the payment gateway. scenarios contains the mandatory runners and the Scenario 12 orchestration script. load-tests exercises authenticated result reads.

Defaults in .env.example are disposable local demo values. Override via ignored .env before first initialization. Use URL-safe values. Existing database and broker credentials do not rotate on restart. Never reuse these defaults in production or expose this stack publicly.

## Optional host development

Use Node 22.20 and npm 10. Run `npm ci`, `npm run generate`, `npm run typecheck` and `npm run build` in order. Root `npm run dev` runs Compose in the foreground. To edit the landing page alone use `npm run dev -w apps/web` on a free port. API proxying is configured in Compose.

Each service deploys its own OutboxEvent and ProcessedEvent migration. Application records belong to application-service. Eligibility projections, allocations and cards belong to exam-service. Evaluation owns scans and calculations. Publication owns imported result editions and schedules. For future changes use a disposable PostgreSQL development instance with shadow database privileges. Set DATABASE_URL for that service only. From its service directory run `npx --no-install prisma migrate dev --name describe_change`. Review and version the generated prisma/migrations directory with the schema. Rebuild Compose to generate clients and apply checked-in migrations using migrate deploy before listening. Never use db push.

See [solution and scenario status](docs/solution.md) and [engineering guidance](AGENTS.md).

## Event infrastructure

From the running stack, execute the isolated Node test suite in Docker. No local Node installation is needed.

```sh
docker compose run --rm tests
```

Run the startup command first to build the shared image. The suite creates a random schema in application_db, its own exchange and quorum queues, then removes only its fixtures. It kills a dedicated child process. A hard interruption can leave test resources prefixed it_.

Each service has an independent relay named after the domain, for example application-relay. The probe-worker consumes diagnostic events only. Inspect or scale from the running stack with

```sh
docker compose logs --tail 30 application-relay probe-worker
docker compose up -d --no-deps --scale probe-worker=2 probe-worker
docker compose stop probe-worker
docker compose start probe-worker
```

See [event contracts and recovery](docs/events.md) for retry configuration, queue names and limits.

## Candidate portal and local gateway

Open [the portal](http://127.0.0.1:5173) after startup. This local demonstration accepts synthetic data only. The default examination runs from 1 January 2026 to 1 January 2030 UTC (exclusive), with payment initiation closing 2 January 2030 UTC. These are sample dates, independent of the assessment submission deadline.

1. Register with a new synthetic address such as a unique name at example.test and a disposable password of at least ten characters. A seeded candidate is also available as `candidate@example.test` with local-only password `Candidate-demo-2026`. Use a fresh account to repeat a completed application.
2. Start an application. Save a fictional name, past birth date, three different district choices and any accessibility needs.
3. Upload a synthetic JPEG or PNG up to 1 MiB or select **Use a synthetic demo photo**. Review the details and submit. Submitted records are locked in this version.
4. Select **Simulate ₹500 payment**. No financial details are collected. The worker normally confirms the fee after a status query. Refresh or sign in again to inspect the durable state.

### Reproducible checks

Run these from the repository root after `docker compose up --build -d`.

```sh
docker compose run --rm scenario1
docker compose run --rm candidate-tests
docker compose run --rm tests
```

The first command needs no setup beyond the running stack. It creates a fresh synthetic applicant, triggers a real HTTP timeout after an external debit, sends two authenticated success callbacks an hour apart on a per-operation virtual clock, and checks both databases, event processing and history. Tests retain uniquely named synthetic records. No reset is required.

To test worker downtime separately in PowerShell, run `./tests/recovery.ps1` from the root. It briefly stops only payment-worker, initiates a fee, verifies pending publication, starts the worker in a finally block and checks recovery. Run separately from the other suites.

### Reviewer API

The local reviewer is `reviewer@example.test`. Retrieve the generated demo password only from your own local container. Keep this output private.

```sh
docker compose exec application-service node -p "require('./services/application-service/dist/domain').adminPassword()"
```

The reviewer UI identifies the account. Fault controls are API-only. Prefix the following paths with `/api/application` at the frontend origin. Use JSON, a cookie jar and the `X-Portal: 1` header for mutations. Use separate sessions for reviewer and candidate.

| Method and path | Request or result |
|---|---|
| GET /exam | Exam and UTC windows |
| POST /register, /login | email, password. Sets an eight-hour HTTP-only session cookie |
| GET /me, POST /logout | Current identity or invalidate session with {} |
| GET /applications | Own profile, waiver flag, application, payment and transition history |
| POST /applications, PUT /applications/:id | name, birth (YYYY-MM-DD), districts (three distinct integers 1–30), ground and scribe booleans |
| GET or PUT /applications/:id/photo | Private JPEG read or raw PNG/JPEG upload with matching Content-Type |
| POST /applications/:id/submit, /pay under the same ID | Send {}. Payment returns the same ID and reference on retry |
| POST /admin/configure | Reviewer only. Before submission send {"email":"example@example.test","waiver":false,"mode":"timeout"} for a registered candidate |
| GET /admin/status/:ref | Reviewer only. Gateway status, amount, debit count and call count |
| POST /admin/deliver | Reviewer only. Send {"ref":"payment-reference","status":"SUCCESS","advance":0}, then repeat with advance 3600 |
| POST /gateway/callback | Internal simulator HMAC over raw JSON. Excluded from the public proxy |

Modes are success (default), failed, pending, timeout and conflict. Configure before initiating the fee. For pending send SUCCESS or FAILED after acceptance. For timeout, wait for UNKNOWN before sending SUCCESS twice. For conflict, send SUCCESS to produce a contradictory FAILED query. Stale PENDING and FAILED callbacks can be sent after success to verify terminal behavior. Advance is seconds on that operation only. No public clock controls or real gateway are involved.

## Examination allocation

Start with `docker compose up --build -d`. The existing reviewer account and password retrieval command are under Reviewer API above. No manual database setup is needed.

1. Complete a synthetic paid application or submit one configured for a full waiver. Sign out. Import of older paid and waived applications runs when application-service starts.
2. Sign in as reviewer@example.test, refresh until the eligible count reflects the new application, then select **Run allocation**. This creates a new version for board-demo. Wait for COMPLETED and check active seats, centre utilization, and both SHA-256 values. Run again without changing inputs to compare versions. A new eligible event or capacity edit during a run can invalidate it. Refresh and start a new version if inputs change.
3. Sign back in as the same candidate. The dashboard displays the active centre, district, day, shift and seat. An incomplete run does not replace an earlier active allocation.

From the running stack, execute these separately. A full run creates two sets of 900,000 decisions and retains historical evidence. Allow several minutes and several GB of free disk per execution.

```sh
docker compose run --rm allocation-tests
docker compose run --rm scenario2
docker compose logs --tail 20 allocation-worker
```

The first command runs focused integration and algorithm tests, including live paid and waived application events. The second generates a unique synthetic examination, populates eligible facts in batches, runs two allocations through the reviewer API and broker, and independently checks persisted decisions. Neither requires host Node. They leave board-demo assignments intact. The eligibility tests create fresh board-demo candidates.

### Exam API

The portal uses /api/exam. Supply the existing login cookie. Mutations require JSON and X-Portal: 1. Exam-service verifies the session via application-service /me, ignoring client role headers. GET /mine returns only the authenticated candidate's board-demo placement. All paths below require a reviewer and start with /admin/{exam}, usually /admin/board-demo.

| Method and path | Behavior |
|---|---|
| GET / | Current projection count, configured centres, active utilization and ten recent runs |
| PUT /centres/{code} | Set capacity, ground and scribes as integers per shift for future snapshots. Example body {"capacity":700,"ground":90,"scribes":30} |
| POST /runs | Pass a fresh UUID in the request field. Reuse it for retries. A different trigger while a job is outstanding returns 409 |
| GET /runs/{id} | State, attempt, version, checksums, counts, timing and error |
| GET /runs/{id}/decisions | Inspect up to 50 completed or incomplete decisions. Filter with candidate UUID, unallocated=1 or after UUID. Slot is centre code times ten plus shift |

## Admit cards and Scenario 4

1. Register a synthetic candidate, upload a JPEG or PNG photograph and complete payment or receive a reviewer waiver. For this demo use a Latin-script name supported by Helvetica.
2. Sign in as the reviewer using the instructions above. Run allocation after eligibility appears. A completed active allocation automatically starts its card campaign. Read pending, processing, ready and failed counts under **Admit cards**. Retry failed batches after correcting the cause.
3. Sign in as the candidate. The dashboard checks card status every five seconds. Select **Download Admit Card** when ready. Scan the QR or open its destination in the same local browser. The verification page shows current validity without candidate details. A newer activated run replaces the prior version. The default loopback QR is for the host machine. Set CARD_ORIGIN to a reachable trusted portal origin before campaign creation for another client.

Run from PowerShell after startup. Run the two tests separately because both add a synthetic candidate and activate new demo allocations for the real download check.

```powershell
docker compose run --rm card-tests
docker compose run --rm scenario4
```

The first command includes a labelled 1,000-card SIGKILL smoke test. The second creates a fresh 900,000-seat synthetic exam, runs four generation subprocesses and kills one at precisely 450,000 ready. Its replacement recovers unfinished work. No Docker socket or external kill command is needed. Watch the printed progress and wait for PASS and exit code 0. Each full run retains 6.849 GB of object payload plus database, WAL and filesystem overhead. Check disk space first. See docs/operations.md for measured costs.

```powershell
docker compose up -d --no-deps --scale card-worker=3 card-worker
docker compose logs --tail 30 -f card-worker
docker compose exec rabbitmq rabbitmqctl list_queues name messages_ready messages_unacknowledged consumers
docker compose exec -T postgres psql -U postgres -d exam_db -c 'SELECT run,state,expected,queued,ready,failed FROM "CardCampaign" ORDER BY created DESC LIMIT 8'
docker compose up -d --no-deps --scale card-worker=1 card-worker
```

Scaling affects normal campaigns. The failure runner owns its four isolated workers. Normal operation uses CARD_CONCURRENCY=2 slots per replica, CARD_BATCH=8 cards per job (1–16), and CARD_PREFETCH=1 for RabbitMQ completion events.


## Step 7 · Scanning hubs

Start the stack with `docker compose up --build -d`. After the services become healthy, open the reviewer dashboard and select **Start demo and interrupt**. A fresh isolated exam uses the regular allocation worker. Five of ten synthetic PNGs are submitted. Choose **Resume hub 1** and watch accepted and readable counts. **Replay twice from hub 2** should add 20 duplicate submissions without increasing accepted sheets. **Test conflict** submits a changed manifest for the same ID. The latest fixture reference is retained locally across refreshes. No hub credential enters the browser.

```powershell
docker compose run --rm scan-tests
docker compose run --rm scenario7
docker compose up -d --no-deps --scale ingestion-worker=2 ingestion-worker
docker compose logs --tail 30 ingestion-worker
docker compose exec rabbitmq rabbitmqctl list_queues name messages_ready messages_unacknowledged consumers
docker compose up -d --no-deps --scale ingestion-worker=1 ingestion-worker
```

The runner uses 100 synthetic sheets. It cuts a real request after 50 accepted sheets and reopens the same batch with fresh hub client state. It then uploads every image twice as another hub and probes two conflicts. See docs/solution.md for the test scale and design assumptions. The reviewer UI simulates the break at a sheet boundary. The scan runner does not initiate calculations.

## Step 8 · Reviewer scoring

After startup, sign in as reviewer. Under **Scoring and merit**, prepare 60 synthetic sheets, create the initial three keys and wait for COMPLETE. Enter a reason and revise shift 1. Inspect each rank and open the individual change link. Preview links require the reviewer session. Keep links private. Candidate results require Step 9 release.

```powershell
docker compose run --rm scenario10
docker compose run --rm score-tests
docker compose logs --tail 30 scoring-worker
docker compose up -d --no-deps --scale scoring-worker=2 scoring-worker
docker compose up -d --no-deps --scale scoring-worker=1 scoring-worker
```

Reviewer API under /api/evaluation/review/marks/{exam} accepts POST with run UUID, request UUID, base version (0 initially), reason, final flag and keys (three arrays of 150 sorted unique choice strings, e.g. A or AC, or - for dropped). Outside the synthetic merit fixture supply the entire administrator-attested roster in candidate UUID order with candidate, shift, birth (ISO date) and attendance (PRESENT, ABSENT or UNKNOWN). GET gives latest and active preview status. GET /{id} returns completed evidence. POST /{id}/retry restarts a blocked or failed attempt against the same frozen inputs. Corrected inputs require a new version.

## Step 9 · Result release

Run `docker compose up --build -d`. As reviewer, prepare a **new** 60-sheet merit fixture, score, revise with a reason and wait for the final preview. Select a future local minute and schedule once. Sign in as candidate@example.test with the local password above. My results polls every five seconds. Look for the matching synthetic exam and expand the explanation. Older fixtures did not link the seeded account. Only reviewers can preview explanations before release.

Run `docker compose run --rm publication-tests`. Inspect `docker compose logs --tail 20 publication-worker`. This demo supports **at most 500 allocated candidates per exam**. Publication requires a complete final calculation and a separate reviewer schedule.

## Scenario 12 and result load

From PowerShell in the repository root with one scoring worker, run:

```powershell
docker compose up --build -d
docker compose run --rm --no-deps publication-tests
./scenarios/scenario12.ps1
docker compose run --rm --no-deps result-load
```

The wrapper includes the publication integration test, creates a fresh release, stops only evaluation-service and scoring-worker, tests through Nginx, restores both in finally and repeats online. The standalone last command needs a previously released fixture. Keep the host awake. If the host process is forcibly lost, run `docker compose start evaluation-service scoring-worker`. See docs/operations.md before deployment. Scoring is limited to 500 allocated candidates per exam.

## Ubuntu 24.04 amd64 · isolated HTTPS demo

Local startup stays `docker compose up --build -d`. For a fresh VM use the cloud override exclusively. First publish the reviewed source changes to your repository, point a DNS name at the VM and allow TCP 80/443 plus SSH only from your own address. Use a clean VM with no competing listener. Review the MinIO risk in docs/operations.md before opening access.

```sh
sudo apt update
sudo apt install -y git openssl curl docker.io docker-compose-v2
sudo systemctl enable --now docker
sudo docker compose version
git clone https://github.com/muskanmaurya/ParikshaHub.git
cd ParikshaHub
git rev-parse HEAD
HOST=exam.example.org # replace with your actual DNS name
ph() { sudo sh infrastructure/cloud.sh "$@"; }
ph init "$HOST"
ph config -q
ph up --build -d
ph ps -a
curl -fsS "https://$HOST/"
curl -fsS "https://$HOST/api/publication/ready"
```

Use Docker Compose v2.24.4 or newer. Wait for Caddy to obtain the certificate. Run init once. The private file and named volumes must persist. See [operations](docs/operations.md#ubuntu-cloud-demo) for sign-in, recovery and checks. Never copy local benchmark volumes.

### Seeded payment integration tests

From the repository root with the local stack running (PowerShell or Bash), run

```sh
docker compose run --rm --no-deps -T -v "${PWD}/tests:/app/tests:ro" candidate-tests node --test tests/payment-sequences.test.mjs
```

Independent rerun passed 10/10 in 28.15 s with all 200 actions checked and no failures. Original local run passed 10/10 seeds (101–110, xorshift32) in 33.65 s. Each fresh synthetic application ran 20 actions. The 200 actions included 26 single requests, 30 concurrent request groups, 45 reads and 99 callbacks including 17 delayed successes. Four seeds began with a debit followed by a timeout. The existing candidate suite including Scenario 1 passed 9/9 in 14.17 s.

After each settled action an independent model checks simulator status, the authenticated API and PostgreSQL for stable identity, at most one debit up to 50,000 paise, one ledger entry and one confirmation per successful payment, no regression on stale signals, and matching PAID status and eligibility event. Failures include seed, action index, history and assertion. Seeds reproduce action order, not thread scheduling. Delays use simulator time. Coverage ends at the eligibility outbox, before exam-service consumption. Synthetic records are retained.
