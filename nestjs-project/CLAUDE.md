# CLAUDE.md

## Environment Startup Verification

**Default behavior:** starting the environment means starting **only infrastructure services** (database, mail, etc.) — **never** start the NestJS application server unless the user explicitly asks to run/serve the project (e.g., "rode o projeto", "suba o servidor", "run the app").

After starting infrastructure, always confirm the containers are up before proceeding:

```bash
docker compose ps   # all services must show status "running"
```

Then verify each infrastructure service is actually ready to accept connections — not just running:

- **PostgreSQL:** `docker compose exec db pg_isready -U streamtube` — expect `accepting connections`
- **MinIO and Redis:** `docker compose ps` must show both as `healthy` (their Compose healthchecks run `mc ready local` and `redis-cli ping`)

The `video-worker` service is part of the infrastructure: it starts with `docker compose up -d` and only consumes the processing queue (no HTTP). On a fresh `node_modules` volume it waits until `npm install` has run in `nestjs-api`.

Only start the NestJS dev server (`npm run start:dev`) when the user **explicitly** asks to run the application — never as part of "start the environment".

## Development Environment

This project runs inside Docker. Always use the container for development:

```bash
# Start containers
docker compose up -d

# Install dependencies (first time only)
docker compose exec nestjs-api npm install

# Run the dev server (watch mode)
docker compose exec nestjs-api npm run start:dev
```

Services:
- `nestjs-api` — NestJS API, port `3000`
- `video-worker` — video processing worker (same image and code as the API, entry `src/worker.ts`, no port)
- `db` — PostgreSQL 17, port `5432`, database `streamtube`, user/password `streamtube`
- `mailpit` — SMTP `1025`, web UI `8025`
- `minio` — S3-compatible object storage, API `9000`, console `9001` (user/password = `STORAGE_ACCESS_KEY` / `STORAGE_SECRET_KEY`)
- `redis` — Redis 8 for the BullMQ queue, port `6379`

`node_modules` lives in a named volume shared by `nestjs-api` and `video-worker` (module loading through the host bind mount is too slow on Windows/macOS). After a dependency change, run `npm install` in `nestjs-api` and restart `video-worker`.

All verification and teardown commands run on the **host machine**:

```bash
# Verify NestJS is running (expect 200 + "Hello World!")
curl http://localhost:3000

# Verify PostgreSQL is ready (runs inside the db container)
docker compose exec db pg_isready -U streamtube

# Check container logs
docker compose logs nestjs-api
docker compose logs video-worker
docker compose logs db

# Tear down the entire environment
docker compose down
```

## Commands

**Strict rule:** every `npm`, `npx`, `node`, `tsc`, and test command runs **inside the container**, never on the host. Running on the host causes env-var divergence (`DB_HOST` resolves to `localhost` instead of the Compose service), uses a different Node version, and produces results that do not reflect what runs in CI/prod.

### Container-only commands (always prefix with `docker compose exec nestjs-api`)

```bash
npm run start:dev                        # Dev server with hot-reload
npm run build                            # Compile to dist/
npm run start:prod                       # Run compiled build
npm run start:worker                     # Run the compiled video worker (dist/worker.js)
npm run start:worker:dev                 # Run the video worker with ts-node (what the video-worker service runs)
npm run openapi:export                   # Regenerate openapi.json

npm test                                 # Unit tests
npm run test:watch                       # Unit tests in watch mode
npm run test:cov                         # Coverage report
npm run test:e2e                         # End-to-end tests (serial: maxWorkers 1)

npx tsc --noEmit                         # Type-check (required before declaring a task done)
npm run lint                             # ESLint with auto-fix
npm run format                           # Prettier formatting
```

### Host-only commands (Docker / connectivity probes)

```bash
docker compose ps
docker compose logs nestjs-api
docker compose exec db pg_isready -U streamtube
curl http://localhost:3000
```

### Test execution

Integration and e2e suites share a single test database, bucket and queue prefix. They run serially — both Jest configs set `maxWorkers: 1`:

```bash
docker compose exec nestjs-api npm test
docker compose exec nestjs-api npm run test:e2e
```

Parallel execution causes FK violations, deadlocks, and cross-suite contamination because suites truncate or seed shared tables concurrently.

During active development, run only the tests related to the file being changed (`npm test -- path/to/file.spec.ts`). Before declaring a task done, run the full suite — see the global `CLAUDE.md` → "Definition of Done (Technical)".

## Long-running Processes

Commands that never exit (dev server, watch modes) must be run in background in the Bash tool — otherwise the agent blocks indefinitely waiting for the process to return.

This applies to: `start:dev`, `start:prod`, `test:watch`, and any other persistent process.

## Test Type Selection

Choose the suffix by what the test really does, not by where the code under test lives. The suffix is a contract that drives Jest config (`testRegex`, parallelism), CI steps, and reader expectations.

| Suffix                  | Purpose                                                              | DB / external I/O | Location                     |
|-------------------------|----------------------------------------------------------------------|-------------------|------------------------------|
| `*.spec.ts`             | **Unit** — pure logic, all collaborators mocked                      | Forbidden         | Next to the source file      |
| `*.integration-spec.ts` | **Integration** — exercises real DB, real repositories, real modules | Required          | Next to the source file      |
| `*.e2e-spec.ts`         | **End-to-end** — full HTTP cycle via `supertest`                     | Required          | `nestjs-project/test/`       |

A test that constructs a `TypeOrmModule.forRoot`, opens a connection, or hits the `db` service **must** be `*.integration-spec.ts`, never `*.spec.ts`. A test that boots the full Nest application and makes HTTP calls **must** be `*.e2e-spec.ts`.

Conventions for **how to write** each kind of test (mocking patterns, AAA structure, override strategies for global guards, etc.) live in `.claude/rules/nestjs-testing.md` and load when you edit a test file.

## Jest Configuration

These settings are required in `package.json` (jest config) and `test/jest-e2e.json` for the project's tests to work correctly:

- `setupFiles: ["dotenv/config", ".../src/test/test-env.ts"]` — `dotenv/config` loads `.env` inside the Jest process (without it `DB_HOST`, `JWT_SECRET`, etc. fall back to undefined or to the host's `localhost`). `src/test/test-env.ts` then points tests at their own bucket (`streamtube-videos-test`) and queue prefix (`streamtube-test`), so the running `video-worker` never consumes test jobs, and signs browser URLs with `http://minio:9000` so tests inside the container can fetch them. In `test/jest-e2e.json` the path is `<rootDir>/../src/test/test-env.ts` because that config's `rootDir` is `test/`.
- `testRegex: '.*\\.(spec|integration-spec)\\.ts$'` — covers both unit (`*.spec.ts`) and integration (`*.integration-spec.ts`) suffixes.

Do not add new test-file suffixes; if a new test type is needed, update the regex deliberately.

## Environment File Conventions

`.env` is parsed by both Docker Compose and `dotenv` — values containing shell-special characters (`<`, `>`, `|`, `&`, spaces) **must be quoted** or rewritten:

```dotenv
# Wrong — the unquoted angle brackets are shell redirection syntax and break parsing
MAIL_FROM=StreamTube <noreply@streamtube.local>

# Right — quote the value
MAIL_FROM="StreamTube <noreply@streamtube.local>"
```

Whenever possible, prefer storing only the bare address in `.env` and composing display names in code (e.g., in `mail.config.ts`) so the file stays shell-safe.

## Build Assets

`tsc` (and therefore `nest build`) only emits compiled `.ts` files to `dist/`. Any non-TypeScript runtime asset — Handlebars templates (`.hbs`), JSON fixtures, static config files, etc. — must be declared in `nest-cli.json` under `compilerOptions.assets` (with `watchAssets: true` for dev). Without that, the file exists in `src/` but is missing in `dist/` and runtime fails only after build.

## Architecture

NestJS with standard module structure. Source lives in `src/`, compiled output in `dist/`.

- Each domain feature gets its own module (e.g., `UsersModule`, `VideosModule`) registered in `AppModule`
- Controllers handle HTTP routing; Services hold business logic; both are scoped to their module

## Code Conventions

- **TypeScript:** `nodenext` module resolution, `ES2023` target, `strictNullChecks` on, `noImplicitAny` off
- **Decorators:** `emitDecoratorMetadata` + `experimentalDecorators` enabled — required for NestJS DI
- **Prettier:** single quotes, trailing commas everywhere
- **ESLint:** `no-explicit-any` allowed; `no-floating-promises` and `no-unsafe-argument` are warnings

## REST Conventions

This is a RESTful API. All endpoints must follow standard REST conventions — correct HTTP methods, proper status codes, plural resource nouns, and consistent URL structure. Details are enforced via rules on controller files.

## Videos (Phase 03)

Upload, processing and playback of videos. Plan and decisions: `docs/phases/phase-03-videos/` and `docs/decisions/technical-decisions-phase-03-videos.md`.

### Modules

| Path | Role |
|------|------|
| `src/videos/` | `VideosModule`: `Video` entity, `VideosService` (upload start/completion, status, public reads), `VideosController`, DTOs, domain exceptions (`exceptions/video.exceptions.ts`), `public-id.ts`, `upload-plan.ts` (size limits, part size, URL expiries, storage keys) |
| `src/storage/` | `StorageService`: S3-compatible client (AWS SDK v3) — bucket ensured on start, multipart upload, signed part/read URLs, object head/put |
| `src/queue/` | `QueueModule`: shared BullMQ connection to Redis with `QUEUE_PREFIX` |
| `src/video-processing/` | Job contract (`video-processing.contract.ts`), `VideoProcessingProducer` (API side), `VideoProcessor` + `VideoProcessingService` + `MediaProbeService` (worker side), `WorkerModule` |
| `src/worker.ts` | Entry point of the worker process (`NestFactory.createApplicationContext(WorkerModule)`) |
| `src/config/config-module.options.ts`, `src/database/typeorm-root.module.ts` | Config and TypeORM root setup shared by `AppModule` and `WorkerModule` |

### Endpoints

All under `VideosController`, limited to 120 requests per 60 s per client (`VIDEOS_THROTTLE`); the global 10 req/60 s still applies to every other controller.

| Route | Access | Result |
|-------|--------|--------|
| `POST /videos` | authenticated | `201` — draft created, multipart upload opened; returns `public_id`, `upload.part_size`, `upload.part_count` |
| `POST /videos/:publicId/upload/part-urls` | owner | `200` — signed `PUT` URLs for the requested parts (1 h) |
| `GET /videos/:publicId/upload` | owner | `200` — parts already in storage (resume) |
| `POST /videos/:publicId/upload/complete` | owner | `202` — upload closed, video `processing`, job queued; idempotent |
| `GET /videos/:publicId/status` | owner | `200` — status at any stage, with `error_code` |
| `GET /videos/:publicId` | public | `200` — data of a `ready` video |
| `GET /videos/:publicId/stream` | public | `302` to a signed URL (6 h); storage answers `Range` with `206` |
| `GET /videos/:publicId/download` | public | `302` to a signed URL served with `Content-Disposition: attachment` |
| `GET /videos/:publicId/thumbnail` | public | `302` to the JPEG thumbnail |

Owner = the video's `channel_id` is the caller's channel (`ChannelsService.findByUserId`). Error codes: `CHANNEL_NOT_FOUND`, `VIDEO_NOT_FOUND`, `VIDEO_ACCESS_DENIED`, `VIDEO_NOT_DRAFT`, `INVALID_PART_NUMBER`, `UPLOAD_INCOMPLETE`, `VIDEO_NOT_READY`.

### Flow and rules

- Video bytes never pass through the API: clients `PUT` parts to signed URLs and read through `302` redirects. Max size 10 GiB, fixed part size 64 MiB (≤ 160 parts), any `video/*` content type; ffprobe in the worker is the real check.
- Completion reads the parts from storage (never trusts a client list), requires parts `1..part_count` totalling the declared size, then completes the upload and moves `draft → processing` with a conditional `UPDATE ... WHERE status = 'draft'`.
- Queue `video-processing`, job `process-video`, payload `{ videoId }`, `jobId = videoId` (deduplicates repeated completions), 3 attempts with exponential backoff from 5 s.
- The worker reads the video by signed internal URL with `ffprobe`/`ffmpeg` (installed in `Dockerfile.dev`), stores `videos/{id}/thumbnail.jpg` (frame at min(10 % of duration, 10 s), max width 1280) and sets `ready` with `duration_seconds` and `metadata`. A non-video file fails once with `error_code = INVALID_MEDIA`; exhausted attempts give `PROCESSING_FAILED`. The original file is kept; a failed job retried from the queue moves the video `error → processing` again.
- Status is the upload/processing lifecycle only (`draft`, `processing`, `ready`, `error`); publication belongs to Phase 04.
- `public_id` is 11 base64url characters from 8 random bytes; storage keys derive from the internal UUID (`videos/{id}/original.<ext>`).

### Storage gotchas

- Two S3 clients: `STORAGE_ENDPOINT` (inside the Compose network) for operations and `STORAGE_PUBLIC_ENDPOINT` only for signing URLs handed to browsers. Both use `forcePathStyle: true` and `requestChecksumCalculation: 'WHEN_REQUIRED'` — otherwise checksums get signed into part URLs that plain `PUT`s cannot satisfy.
- MinIO returns `NextPartNumberMarker` on the last `ListParts` page, so the SDK's `paginateListParts` never stops; `StorageService.listUploadedParts` paginates by hand on `IsTruncated`.
- The official MinIO image is no longer published; Compose pins `chainguard/minio` by digest.

### Environment variables

`STORAGE_ENDPOINT`, `STORAGE_PUBLIC_ENDPOINT`, `STORAGE_REGION`, `STORAGE_ACCESS_KEY` (required), `STORAGE_SECRET_KEY` (required, ≥ 8 chars — MinIO's minimum), `STORAGE_BUCKET`, `REDIS_HOST`, `REDIS_PORT`, `QUEUE_PREFIX`. Defaults and Joi rules in `src/config/env.validation.ts`; examples in `.env.example`.

### Tests

- Storage, queue, ffmpeg and the database are real in integration and e2e tests (no mocks). Test videos are generated with ffmpeg at runtime (`src/test/media-fixtures.ts`); shared setup is in `src/test/video-fixtures.ts` and `test/helpers/videos-e2e.ts`.
- `test/videos-playback.e2e-spec.ts` starts `WorkerModule` in the test process, on the test queue prefix, to run the full upload → processing → streaming flow.
- E2E scenarios come from the specs in `specs/videos-*.plan.md`.
