# Operations and deployment

## Admit card operations

## Local measurements on 19 December 2026

The initial in-memory pilot rendered 5,000 PDFs in 6.733 s at 7,043 bytes each. It projected roughly 20 minutes on one process and 6.34 GB before storage overhead. The subsequent fixed-stream renderer measured 3.410 s for 5,000 in memory. The full run below includes the actual fixture photograph, QR, private uploads and metadata commits.

| Phase | Measured |
|---|---:|
| Synthetic setup, real allocation and enumeration | 147.241 s |
| Generation with four Node worker processes | 185.980 s |
| Throughput including kill and restart | 4,839.23 cards/s |
| Highest sampled individual worker peak RSS | 179,436 KiB |
| Interrupted batch ready after kill | 30.448 s |
| All remaining cards ready after kill | 83.949 s |
| Full storage and row audit | 69.658 s |
| Overall including live candidate check | 410.634 s |
| PDF payload | 6,849,000,000 bytes in 3,600 packs |
| Average card | 7,610 bytes |
| Reclaimed claims / terminal failures | 1 / 0 |

Five sequential authenticated status requests from host PowerShell during generation took 145, 35, 30, 39 and 47 ms rounded. This is a spot check. The expected 900,000 downloads over 48 hours average 5.21/s. Burst capacity and the separate concurrent download scenario remain untested. The benchmark reuses a small synthetic JPEG and a PDF template, skips per-person source HTTP requests, and uses 250 cards per job. Real photos, source service contention and smaller batches can substantially change performance. Object payload excludes database and MinIO overhead.

Use the README commands to inspect campaigns, queues and logs. Pending equals expected minus ready, failed and currently processing cards. The queue counts completion events, not individual PDFs. Investigate failed jobs by run and part. Check source versions, photo integrity, supported characters and MinIO policy before reviewer retry. Preserve the card-auth volume for consistent source authorization and deterministic token derivation.

Do not remove historical objects on restart. For an ambiguous upload, retry the same inputs and compare the resulting content-addressed key with the recorded job. Investigate unreferenced packs under an individual run after all leases and retries settle. Retain any pack referenced by historical jobs or under investigation. No automatic deletion or garbage collection runs. Repeating Scenario 4 retains another complete dataset.

## Scanning hub operations

The 30 hub keys are generated on first startup in the scan-hubs volume. Distribute only the corresponding key to each trusted uploader. The isolated test container has the set for cross-hub simulation. Keep these credentials and the independent roster and object-store credentials private. Use TLS outside the local network. The MinIO policy grants get and put only for answer-sheets/v1/* with no delete or list permission. The API and worker share the scoped storage identity. Keep the bucket private and retain original images and checksums for future score provenance.

Scale ingestion-worker independently as shown in README. Each replica has SCAN_CONCURRENCY slots (default 3, allowed 1–12) and one bounded RabbitMQ consumer. Monitor unpublished outbox age, ph.evaluation.ingest.v1 backlog and dead letters, expired PROCESSING leases, FAILED jobs, REVIEW backlog and incomplete batch age. The scoring worker drains ph.evaluation.scoring.v1 into ScoreInput.

Use the reviewer simulation for recovery demonstrations. For a disconnected hub, repeat the identical manifest and fetch received candidate IDs before sending missing PNGs. A checksum mismatch needs a retransmission of the expected bytes. Investigate conflicts against the source manifest without modifying the accepted sheet. Retry transient worker failures automatically. Investigate parked FAILED records and storage integrity before any operator replay. No public repair endpoint exists. Retain unreferenced objects pending reconciliation against active uploads and historical records. No deletion job runs.

On 19 December 2026 the packaged Scenario 7 run accepted 100 distinct sheets in 7.477 seconds (13.37/s, including interruption and resume). From the first manifest through 200 replay PUTs, two conflicts, worker drain, object reads and event checks took 16.626 seconds. Exam setup and synthetic image generation were excluded. Payload was 358,851 bytes in 100 objects. One worker replica used three slots and one uploader sent sequential PUTs. The first development run measured 14.43/s. These small, compressible 150 × 500 PNGs exercise correctness on a local network. The assessment's 200,000 nightly scans across 30 hubs were not load tested. Test real payload sizes, latency, burst concurrency and worker saturation before extrapolating.

## Scoring and merit

On 19 December 2026 the 60-sheet Scenario 10 fixture took 7.879 s to prepare, 0.341 s for the initial calculation and 0.616 s for the revision, measured through the API including polling. Total 25.351 s includes independent checks, 60 explanation requests and an intentionally blocked successor. These local timings are not production throughput estimates. Revisit the 500-person roster cap and in-memory ranking before scaling.

Each replica consumes ready events (prefetch eight) and claims one campaign at a time. Scale across exams with the README commands. SQL checkpoints commit 20 scores at a time. A new claim replaces the fence after 30 seconds. The fourth failed attempt parks a campaign in BLOCKED or FAILED following delayed retries. Review attendance, missing input events, absent conflicts and review backlog before retry. A new roster needs a new numbered revision. Monitor expired leases, input dead letters, unpublished completion events and backlog on ph.publication.calculations.v1 and publication-worker health. Historical input events alone never start calculations.

## Publication

Monitor publication-worker, the calculation queue and dead letters. Evaluation must be available to import an edition and authorize its schedule. After scheduling, lookup requires publication storage, application session validation and an accurate UTC clock. A scheduled version cannot be edited. Short local tests follow. Sustained peak is unverified.

## Local release load · 19 December 2026

Run `./scenarios/scenario12.ps1` after startup. For online-only replay use `docker compose run --rm --no-deps result-load`. Five authenticated sessions for the one linked seeded candidate shared by bounded concurrent clients, plus a separate non-owner privacy probe. GET /api/publication/mine through Nginx, response body compared to the released record. Times include body reads. Each phase has a 90 s launch budget, 8 s request timeout and 2,100-request cap.

| Scoring | Clients | Requests | Seconds | RPS | p50/p95/p99 ms |
|---|---:|---:|---:|---:|---|
| Off |10|300|1.557|192.7|50/64/71|
| Off |50|300|1.439|208.5|228/274/276|
| Off |100|500|1.998|250.3|367/449/455|
| Off |200|1000|3.652|273.8|708/774/780|
| On |10|300|1.153|260.1|37/51/65|
| On |50|300|1.076|278.8|165/196/201|
| On |100|500|1.783|280.4|347/386/394|
| On |200|1000|3.592|278.4|684/762/768|

Zero HTTP errors, transport errors, timeouts and wrong responses across all eight completed stages. An earlier interrupted run recorded 94 online mismatches after a 24-minute gap crossed the scheduled v3 release while expecting v2. The unchanged rerun used a fresh fixture. Earlier Docker samples peaked at 137.54% CPU / 90 MiB for publication and 98.17% / 165.8 MiB for application. These were not synchronized with the final stages. Online throughput plateaued after 50 clients as latency rose. Per-request session validation and database reads warrant profiling. No single limiting resource was isolated. 2,000,000/hour averages 555.6/s. Best short run reached 50.5% of that. No production peak claim.

### Deployment gates

The local stack binds to loopback. Use the cloud wrapper below for deployment. The benchmark figures above are local Compose measurements, not EC2 capacity estimates. Do not copy benchmark volumes to the demo.

## Ubuntu cloud demo

[Public portal](https://parikshahub.13.53.46.203.sslip.io) on AWS EC2 Stockholm (eu-north-1), Ubuntu 24.04 LTS amd64, t3.small (2 vCPU, about 2 GiB RAM), 4 GiB swap and 30 GiB gp3 root disk. Docker Compose runs on one host behind Caddy. Permit TCP 80/443 publicly and SSH only from administrator addresses. Database, Redis, broker, storage and API traffic stay on private Docker networks. This host has no redundant failure domain.

Latest operator observation, not a fresh audit probe: 21 running containers, two successful initialization exits, all four APIs and infrastructure checks healthy, 370 MiB available RAM, 419 MiB of 4 GiB swap used and 17 GB free disk. Candidate and reviewer workflows were manually exercised through published explanations. This is a functional demonstration. Do not run bulk scenarios here.

The sslip.io hostname encodes the instance public IPv4 address. A stop/start can change it. Recheck DNS, TLS, cloud origin, README and submission links after any address change. Existing QR targets do not migrate. Keep the address stable during review.

### Installation and checks

For a **new** Ubuntu host only, provision swap and network rules first. Repeat the Ubuntu cloud setup from the [README](../README.md):

~~~sh
sudo apt update
sudo apt install -y git openssl curl docker.io docker-compose-v2
sudo systemctl enable --now docker
sudo docker compose version
git clone https://github.com/muskanmaurya/ParikshaHub.git
cd ParikshaHub
HOST=exam.example.org  # replace with the new host DNS name
ph() { sudo sh infrastructure/cloud.sh "$@"; }
ph init "$HOST"
ph config -q
ph up --build -d
ph ps -a
~~~

On the existing machine set `HOST=parikshahub.13.53.46.203.sslip.io` for the checks below. Skip initialization.

Follow the README fresh-VM commands. In a new SSH session run `cd ParikshaHub` and define `ph() { sudo sh infrastructure/cloud.sh "$@"; }` again. Use the same verified Git revision to reproduce the build. The cloud project is parikshahub-cloud. Do not run local Compose commands against it.

**Private configuration.** The init command generates .env.cloud with mode 0600 and refuses to overwrite it. CARD_ORIGIN must be the bare HTTPS origin without a trailing slash. The eight password fields listed in .env.cloud.example each require independent 48-character lowercase hex values. Do not source the example. Keep the file and Docker runtime credentials private. Do not print expanded Compose config, share Docker access or commit backups. Changing the file alone does not rotate persisted users. Secure cookies are forced by the override. QR links are frozen per campaign, so set DNS before generating cards.

**First boot.** Check that db-init and bucket-init exit 0. API startup deploys migrations. The private stores, generated service credentials, exam, centres, candidate and reviewer initialize on fresh volumes. No bulk fixtures are imported. Use the reviewer’s 60-sheet preparation button for a small linked result demonstration. Retrieve passwords only in a private terminal. The first command is for candidate@example.test and the second for reviewer@example.test.

```sh
sudo sed -n 's/^DEMO_CANDIDATE_PASSWORD=//p' .env.cloud
ph exec -T application-service node -p "require('./services/application-service/dist/domain').adminPassword()"
ph ps -a
ph logs --tail 40 https application-service publication-worker
for api in application exam evaluation publication; do
  curl -fsS "https://$HOST/api/$api/ready" || exit 1
done
curl -s -o /dev/null -w '%{http_code}\n' "https://$HOST/api/evaluation/internal/results/test" # 404
curl -s -o /dev/null -w '%{http_code}\n' "https://$HOST/api/publication/mine" # 401
# Optional only with measured spare CPU, RAM and database capacity
ph up -d --no-deps --scale card-worker=2 card-worker
ph up -d --no-deps --scale card-worker=1 card-worker
# Planned maintenance only
ph stop
# Resume without clearing volumes
ph up -d
```

**Exposure.** Only Caddy publishes TCP 80/443. Its separate edge network reaches web. Caddy redirects HTTP, terminates TLS and replaces untrusted forwarding metadata. Express does not trust client proxy headers for authorization or cookie security. Nginx blocks internal and gateway callback routes. Simulator mutations require server-side reviewer authorization. Never expose Docker, database, cache, broker, object store or API ports. Verify public DNS including any AAAA record, host time, certificate issuance, cookies and QR destinations after launch. Keep reviewer credentials restricted. Use synthetic data only and limit this demonstration's lifetime.

**Unresolved supply-chain risk.** Existing netvark/minio and netvark/mc are community builds pinned by digest. Pinning fixes bytes but does not authenticate their origin. No verified compatible upstream replacement was available locally. Review provenance or replace and retest both before relying on the deployment for sensitive data. The public demo retains this risk. The 500-candidate calculation limit and Scenario 12 PARTIAL status remain.

## Drain and recovery

~~~sh
ph exec -T rabbitmq rabbitmqctl list_queues name messages_ready messages_unacknowledged consumers
ph logs --tail 80 payment-worker card-worker ingestion-worker scoring-worker publication-worker
ph stats --no-stream
free -h
df -h /
# Example recovery after diagnosing a stopped consumer
ph up -d --no-deps publication-worker
ph ps -a
~~~

- Pause new reviewer campaigns and hub submissions, allow relays and consumers to finish, and sample queue depths twice. Check outstanding SQL jobs and campaign counts too. Empty broker queues do not imply drained rendering or reconciliation. Estimate drain seconds as `backlog / (completions_per_second - arrivals_per_second)`. If arrivals meet or exceed completions, reduce intake or add capacity on a larger host.
- Investigate any dead letter, growing outbox age, expired leases without progress, readiness failure, rising swap, low disk or rising p95 and 5xx. These are operator checks, not configured alarms. Trace by correlation and aggregate IDs. Restore dependencies, restart affected workers, allow lease expiry and compare durable totals. Preserve failed payloads. No general automated DLQ redrive tool exists. Never blindly republish with new IDs.
- For uncertain charges query the original reference, compare receipts and ledger, and leave conflicts for review. For marks resolve missing inputs and blocked versions before scheduling. Keep the last released edition available. Verify UTC synchronization with `timedatectl status`. Preserve volume data and credentials together. No tested off-host restore or automatic failover.
- Card demand averages 5.21 downloads/s over 48 hours. Pre-generate and monitor pack reads, private object bandwidth and owner checks. Rendering throughput does not measure download concurrency. On result day scale stateless readers and session validation together, watching database connections and CPU. Keep time and ownership gates on every read. The 280.4/s local best leaves a 275.2/s gap to the first-hour average. The offline best was 273.8/s. Memory pressure on this VM makes additional replicas risky.

## Monthly budget

Illustrative USD planning assumptions for 730 hours, Linux on demand, no credits: EC2 at $0.023/h ≈ $16.79, 30 GB gp3 at $0.09/GB-month ≈ $2.70 and [one IPv4 address](https://aws.amazon.com/vpc/pricing/) at $0.005/h ≈ $3.65. Total about **$23/month** before taxes, traffic, snapshots, excess CPU credits or additional services. Compute and storage rates are estimates, not a Stockholm quote. Check the billing console, set budget alerts and confirm actual credit expiration. Under the [AWS free account plan](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html) access ends after six months or credit exhaustion, whichever comes first. Credits are time-limited and do not guarantee continued hosting. Check plan status before evaluation and arrange continued access before expiry. Paid plans can incur charges beyond credits.
