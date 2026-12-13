# phase-03-videos — Progress

**Status:** completed
**SIs:** 14/14 completed

### SI-03.1 — Dependencies and Configuration Namespaces
- **Status:** completed
- **Tests:** no tests (Infra) — existing env.validation.integration-spec.ts extended: 9/9 passing
- **Observations:**
  - `env.validation.integration-spec.ts` needed the two new required storage keys; added a case for a missing `STORAGE_ACCESS_KEY` and one for the Compose defaults.
  - The e2e Jest config has `rootDir: "."` relative to `test/`, so its setup file path is `<rootDir>/../src/test/test-env.ts`.

### SI-03.2 — Object Storage, Redis and FFmpeg in Docker Compose
- **Status:** completed
- **Tests:** no tests (Infra) — checked by hand: minio and redis healthy, `ffprobe -version` 5.1.9, `/minio/health/live` 200, `PONG`
- **Observations:**
  - The image rebuild with ffmpeg took about 10 minutes on this machine (apt download).

### SI-03.3 — Channel Lookup by User
- **Status:** completed
- **Tests:** 7/7 passing (channels.service.integration-spec.ts)
- **Observations:** none

### SI-03.4 — Video Entity and CreateVideos Migration
- **Status:** completed
- **Tests:** 9/9 passing (video.entity.integration-spec.ts, migrations.integration-spec.ts)
- **Observations:**
  - The migrations test dropped its tables in parallel; with the new FK from `videos` to `channels` the concurrent `DROP ... CASCADE` statements deadlocked. It now drops them in one statement.
  - `cleanAllTables` deletes `videos` only when the table exists, because each test data source synchronizes only its own entities.

### SI-03.5 — Storage Module
- **Status:** completed
- **Tests:** 6/6 passing (storage.service.integration-spec.ts)
- **Observations:**
  - MinIO returns `NextPartNumberMarker` on the last page of `ListParts`, so the SDK's `paginateListParts` (documented in library-refs.md) never stops; `listUploadedParts` paginates by hand on `IsTruncated`.
  - `StorageService` destroys its S3 clients on module destroy; without it Jest reported open handles.

### SI-03.6 — Upload Start Service
- **Status:** completed
- **Tests:** 22/22 passing (public-id.spec.ts, upload-plan.spec.ts, videos.service.integration-spec.ts)
- **Observations:** none

### SI-03.7 — Upload Start Endpoints
- **Status:** completed
- **Tests:** 8/8 passing (test/videos-upload.e2e-spec.ts, from specs/videos-upload.plan.md)
- **Observations:**
  - E2E users are created confirmed in the database and log in through `POST /auth/login` (`test/helpers/videos-e2e.ts`), instead of going through the confirmation e-mail.

### SI-03.8 — Queue Module and Processing Job Contract
- **Status:** completed
- **Tests:** 3/3 passing (video-processing.producer.integration-spec.ts)
- **Observations:** none

### SI-03.9 — Upload Completion Service
- **Status:** completed
- **Tests:** 38/38 passing in src/videos, including videos-completion.integration-spec.ts (7)
- **Observations:**
  - `VideoProcessingQueueModule` was imported into `VideosModule` here instead of in SI-03.10 (plan action SI-03.10 #3), because `completeUpload` already needs the producer.
  - The `VideosService` test module moved to `createVideosTestModule()` in `src/test/video-fixtures.ts`, shared by the three VideosService integration specs.

### SI-03.10 — Completion and Status Endpoints
- **Status:** completed
- **Tests:** 5/5 passing (test/videos-completion.e2e-spec.ts, from specs/videos-completion.plan.md)
- **Observations:** none

### SI-03.11 — Media Probe (ffprobe / ffmpeg)
- **Status:** completed
- **Tests:** 11/11 passing (media-probe.parse.spec.ts, media-probe.service.integration-spec.ts)
- **Observations:**
  - Test videos are generated with ffmpeg at test time (`src/test/media-fixtures.ts`); no media files are committed.
  - ffprobe prints `Invalid data found when processing input` for a non-video file; that text (and `moov atom not found`) is what classifies a failure as `INVALID_MEDIA`. Other non-zero exits are retryable.

### SI-03.12 — Video Worker
- **Status:** completed
- **Tests:** 12/12 passing (video-processing.service.integration-spec.ts, video.processor.spec.ts); `video-worker` container started and processed a real job on the default prefix (status `ready`, thumbnail and metadata stored)
- **Observations:**
  - `ConfigModule` options and the TypeORM root module were extracted to `src/config/config-module.options.ts` and `src/database/typeorm-root.module.ts` so `AppModule` and `WorkerModule` share them instead of duplicating the setup.
  - `WorkerModule` registers `Channel` and `User` with `forFeature` besides `Video`: with `autoLoadEntities`, the relation targets must be known to the worker's TypeORM.
  - To tell `INVALID_MEDIA` apart from other unrecoverable failures (e.g. "job stalled more than allowable limit"), the processor prefixes the `UnrecoverableError` message with `INVALID_MEDIA: `.
  - `start:worker:dev` runs ts-node without watch, so the worker container must be restarted to pick up code changes.

### SI-03.13 — Watch, Stream and Download Endpoints
- **Status:** completed
- **Tests:** 11/11 passing (videos-playback.integration-spec.ts 5, test/videos-playback.e2e-spec.ts 6, from specs/videos-playback.plan.md)
- **Observations:**
  - The e2e spec starts `WorkerModule` in the test process on the test queue prefix, so the full upload → processing → range streaming → download flow runs against real MinIO, Redis, Postgres and ffmpeg.
  - Download `Content-Disposition` follows RFC 6266: ASCII fallback plus `filename*=UTF-8''...` for non-ASCII names.

### SI-03.14 — OpenAPI Export and AI Documentation
- **Status:** completed
- **Tests:** 11/11 passing (openapi-export.integration-spec.ts, 2 new cases for the /videos routes)
- **Observations:**
  - `openapi.json` lists the 9 videos routes. DTO schemas in the exported file are empty objects, for videos as for auth before this phase: `openapi:export` runs through ts-node, which does not apply the Swagger CLI plugin. Follow-up, out of scope here: export from the built code (or annotate response DTOs) so the schemas carry their properties.
  - `docs/diagrams/software-arch.mermaid` updated: queue is BullMQ on Redis, the frontend uploads/streams through signed URLs, and the API signs URLs instead of uploading.

## Final verification (2026-12-12)

- `npm test`: 35 suites, 226 tests passing
- `npm run test:e2e`: 6 suites, 71 tests passing
- `npx tsc --noEmit`: exit 0
- `npm run lint`: 0 errors (40 warnings, all in files from before this phase)
- `npm run build`: exit 0 (`dist/main.js` and `dist/worker.js`)

## Process notes

- All SIs ran in one session without pausing between them, at the user's request to carry the phase through.
- Tests were run directly in the `nestjs-api` container instead of through a test subagent.
- `SI-03.5` found that `paginateListParts` (cited in `library-refs.md`) never ends against MinIO; the cache file is unchanged, and the workaround is recorded above and in `nestjs-project/CLAUDE.md`.
