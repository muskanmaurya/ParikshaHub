# Admit card operations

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
