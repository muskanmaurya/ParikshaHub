# ParikshaHub

Algohire Technologies full-stack assessment for a fictional state recruitment exam.

**Step 2.** Infrastructure, React landing page and service skeletons only. All 18 scenarios remain unimplemented. First milestone targets 1, 2, 4, 7 and 10.

## Local startup

From the repository root with Docker and Compose v2 or newer running Linux containers, run

```sh
docker compose up --build -d
```

Allow time for first downloads, compilation and initialization. Check `docker compose ps -a` for nine healthy containers and two successful one-shot jobs (db-init and bucket-init). Open [ParikshaHub](http://127.0.0.1:5173). No host npm installation or .env required.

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
- workers, simulators, tests, scenarios and load-tests are reserved for later steps.

Defaults in .env.example are disposable local demo values. Override via ignored .env before first initialization. Use URL-safe values. Existing database and broker credentials do not rotate on restart. Never reuse these defaults in production or expose this stack publicly.

## Optional host development

Use Node 22.20 and npm 10. Run `npm ci`, `npm run generate`, `npm run typecheck` and `npm run build` in order. Root `npm run dev` runs Compose in the foreground. To edit the landing page alone use `npm run dev -w apps/web` on a free port. API proxying is configured in Compose.

Prisma schemas intentionally contain no models yet. For future changes use a disposable PostgreSQL development instance with shadow database privileges. Set DATABASE_URL for that service only. From its service directory run `npx --no-install prisma migrate dev --name describe_change`. Review and version the generated prisma/migrations directory with the schema. Rebuild Compose to generate clients and apply checked-in migrations using migrate deploy before listening. Never use db push.

See [solution and scenario status](docs/solution.md) and [engineering guidance](AGENTS.md).
