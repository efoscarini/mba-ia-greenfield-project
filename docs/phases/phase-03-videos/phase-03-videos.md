---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-12T17:45:09-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-12T17:44:53-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-12T17:44:12-03:00"
  docs/decisions/technical-decisions-phase-02-auth.md: "2026-12-10T16:15:39-03:00"
  docs/decisions/technical-decisions-phase-01-configuracao-base.md: "2026-12-10T16:15:39-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-10T16:15:39-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Deliver video upload of up to 10GB straight to object storage (the API only signs and records), with the video pre-registered as a draft when the upload starts, automatic background processing by a separate worker that extracts duration/metadata and generates a thumbnail, a unique URL per video, and streaming and download through short-lived storage URLs — with object storage, queue and worker running in Docker Compose.

---

## Step Implementations

### SI-03.1 — Dependencies and Configuration Namespaces

**Description:** Install the phase's libraries and add the `storage` and `queue` config namespaces, following the `registerAs` + Joi pattern inherited from Phase 01, so every later SI reads its settings from configuration.

**Technical actions:**

1. Install in nestjs-project: `bullmq@^5.81.6`, `@nestjs/bullmq@^11.0.5` (11.x — 12.x is ESM only), `@aws-sdk/client-s3@^3.1189.0`, `@aws-sdk/s3-request-presigner@^3.1189.0` (per `phase-03-videos/TD-01`, `phase-03-videos/TD-02`)
2. Create `src/config/storage.config.ts` — `registerAs('storage', ...)` reading `STORAGE_ENDPOINT` (internal, default `http://minio:9000`), `STORAGE_PUBLIC_ENDPOINT` (host used to sign browser URLs, default `http://localhost:9000`), `STORAGE_REGION` (default `us-east-1`), `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY` (required), `STORAGE_BUCKET` (default `streamtube-videos`) (per `phase-03-videos/TD-03`)
3. Create `src/config/queue.config.ts` — `registerAs('queue', ...)` reading `REDIS_HOST` (default `redis`), `REDIS_PORT` (default `6379`), `QUEUE_PREFIX` (default `streamtube`) (per `phase-03-videos/TD-01`)
4. Extend `src/config/env.validation.ts` and `.env.example` with the new variables, and load both namespaces in `AppModule`'s `ConfigModule.forRoot`
5. Add a Jest setup file (`src/test/test-env.ts`, registered in `setupFiles` of `package.json` and `test/jest-e2e.json` after `dotenv/config`) that sets `STORAGE_BUCKET=streamtube-videos-test`, `QUEUE_PREFIX=streamtube-test` and `STORAGE_PUBLIC_ENDPOINT=http://minio:9000`, so tests never touch the worker container's queue or the dev bucket, and signed URLs are reachable from inside the container

**Tests:** _(empty — Infra)_

**Dependencies:** None

**Acceptance criteria:**

- The application boots with the new variables set; the existing suites still pass
- Starting without `STORAGE_ACCESS_KEY` fails Joi validation at bootstrap
- Inside a test run, `process.env.QUEUE_PREFIX` is `streamtube-test` and `process.env.STORAGE_BUCKET` is `streamtube-videos-test`

---

### SI-03.2 — Object Storage, Redis and FFmpeg in Docker Compose

**Description:** Add the storage and queue services to the Compose stack and FFmpeg to the development image, so the API, the worker and the tests run against real infrastructure.

**Technical actions:**

1. Add service `minio` to `nestjs-project/compose.yaml` — image `chainguard/minio@sha256:f0c756e741c11dc1f85618403c28c39915cd5618ce41437aac80dfdfc4579d6d`, command `server /data --console-address :9001`, root user/password from `STORAGE_ACCESS_KEY` / `STORAGE_SECRET_KEY`, named volume `minio_data:/data`, ports `9000` (S3 API) and `9001` (console), healthcheck `mc ready local` (per `phase-03-videos/TD-03`)
2. Add service `redis` — image `redis:8.8.6-alpine`, `--appendonly yes`, named volume `redis_data:/data`, port `6379`, healthcheck `redis-cli ping` (per `phase-03-videos/TD-01`)
3. Make `nestjs-api` depend on `minio` and `redis` with `condition: service_healthy`
4. Install `ffmpeg` (which ships `ffprobe`) in `Dockerfile.dev` alongside the existing `apt install` (per `phase-03-videos/TD-05`)

**Tests:** _(empty — Infra)_

**Dependencies:** SI-03.1

**Acceptance criteria:**

- `docker compose up -d` brings `minio` and `redis` to `healthy` and `nestjs-api` starts after them
- `docker compose exec nestjs-api ffprobe -version` prints a version
- From `nestjs-api`, `http://minio:9000/minio/health/live` answers `200` and `redis:6379` answers `PING`

---

### SI-03.3 — Channel Lookup by User

**Description:** Give the videos module a way to resolve the authenticated user's channel without querying `channels` itself; `ChannelsService` owns `Channel` (resolves DG-1).

**Technical actions:**

1. Add `findByUserId(userId: string): Promise<Channel | null>` to `src/channels/channels.service.ts` (per Inherited Conventions → one channel per user, created at registration)
2. Confirm `ChannelsService` is exported by `ChannelsModule` so `VideosModule` can import it

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `ChannelsService.findByUserId` | Integration: returns the user's channel; `null` for an unknown user | `src/channels/channels.service.integration-spec.ts` |

**Dependencies:** None

**Acceptance criteria:**

- For a registered user, `findByUserId` returns the channel created at registration
- For a user id with no channel, it returns `null`

---

### SI-03.4 — Video Entity and CreateVideos Migration

**Description:** Persist videos linked to their channel, with the status cycle, storage keys, metadata and the unique public id, per the Data Model below.

**Technical actions:**

1. Create `src/videos/entities/video.entity.ts` — `Video` per `### Data Model → Video`, enum `VideoStatus` (`draft`, `processing`, `ready`, `error`) and `VideoErrorCode` (`INVALID_MEDIA`, `PROCESSING_FAILED`); `size_bytes` and `duration_seconds` with transformers to `number` (per `phase-03-videos/TD-06`, `phase-03-videos/TD-08`)
2. Add `Video` to the entity list of `src/database/data-source.ts` and generate `src/database/migrations/<timestamp>-CreateVideos.ts` with `npm run migration:generate` (per `phase-01-configuracao-base/TD-02`)
3. Update `src/database/migrations.integration-spec.ts` — add `videos` to the managed tables, drop `videos_status_enum` alongside the existing enum, import the new migration and expect three migrations
4. Update the test helpers that clean tables to delete `videos` before `channels`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` entity | Integration: defaults, unique `public_id`, FK to `channels`, enum values | `src/videos/entities/video.entity.integration-spec.ts` |
| `CreateVideos` migration | Integration: runs from an empty schema, creates `videos` and its indexes, reverts cleanly | `src/database/migrations.integration-spec.ts` |

**Dependencies:** None

**Acceptance criteria:**

- `npm run migration:run` creates table `videos` with the columns, unique indexes and FK of the Data Model
- Inserting two videos with the same `public_id` fails with a unique violation
- A new video defaults to `status = 'draft'` with `thumbnail_key`, `duration_seconds`, `metadata` and `error_code` null
- `migration:revert` removes the table and its enum type

---

### SI-03.5 — Storage Module

**Description:** Wrap the S3-compatible storage in one service: the bucket, multipart operations, object reads/writes and presigned URLs, with internal and public endpoints kept apart.

**Technical actions:**

1. Create `src/storage/storage.module.ts` and `src/storage/storage.service.ts` — two `S3Client`s from the `storage` namespace: internal (`STORAGE_ENDPOINT`) for operations, public (`STORAGE_PUBLIC_ENDPOINT`) only for signing browser URLs; both with `forcePathStyle: true` and `requestChecksumCalculation: 'WHEN_REQUIRED'` (per `phase-03-videos/TD-03`)
2. `onModuleInit` ensures the bucket exists (`HeadBucket` → `CreateBucket` when missing; idempotent)
3. Multipart methods: `createMultipartUpload(key, contentType)`, `signUploadPart(key, uploadId, partNumber)` (public client, 1 hour), `listUploadedParts(key, uploadId)` (paginated `ListParts`), `completeMultipartUpload(key, uploadId, parts)`, `abortMultipartUpload(key, uploadId)` (per `phase-03-videos/TD-02`)
4. Object methods: `headObject(key)` (returns `null` when missing), `putObject(key, body, contentType)`, `signGetObject(key, { client: 'public' | 'internal', expiresIn, contentDisposition? })` — reads expire in 6 hours (per `phase-03-videos/TD-07`)
5. Map storage errors by `name` (`NoSuchUpload`, `NotFound`) to typed results the callers branch on, without leaking SDK types

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageService` | Integration (real MinIO): bucket ensure is idempotent; multipart create → upload parts through signed URLs → list → complete → head; abort; signed GET answers `Range` with `206`; `contentDisposition` reaches the response header | `src/storage/storage.service.integration-spec.ts` |

**Dependencies:** SI-03.1, SI-03.2

**Acceptance criteria:**

- A file uploaded in two parts through signed part URLs, then completed, is readable with the uploaded byte count
- A signed GET with `Range: bytes=0-99` returns `206` with `Content-Range: bytes 0-99/<size>`
- A signed GET with `contentDisposition` returns that `Content-Disposition` header
- `listUploadedParts` on an aborted or completed upload is reported as "upload not found", not as a thrown SDK error

---

### SI-03.6 — Upload Start Service

**Description:** Start an upload: pre-register the video as a draft with a unique public id and an open multipart upload, sign part URLs, and report upload progress — all scoped to the owner's channel.

**Technical actions:**

1. Create `src/videos/public-id.ts` — 11-character id from `crypto.randomBytes(8)` encoded as base64url (per `phase-03-videos/TD-06`)
2. Create `src/videos/upload-plan.ts` — constants `MAX_VIDEO_SIZE_BYTES = 10 * 1024 ** 3`, `UPLOAD_PART_SIZE_BYTES = 64 * 1024 ** 2`, `partCount(size)`, and the storage key builders `videos/{videoId}/original{.ext}` / `videos/{videoId}/thumbnail.jpg` (per `phase-03-videos/TD-02` + Revisions, `phase-03-videos/TD-03`)
3. Create `src/videos/videos.service.ts` — `startUpload(userId, dto)`: resolve the channel (`ChannelsService.findByUserId`), generate the video id, create the multipart upload, insert the draft; retry the public id on a unique violation; abort the multipart upload when the insert fails (per `phase-03-videos/TD-02`, `phase-03-videos/TD-06`)
4. In `VideosService`: `signPartUrls(userId, publicId, partNumbers)` and `getUploadState(userId, publicId)` — owner check, `draft` only, part numbers within `1..part_count`
5. Create the domain exceptions in `src/videos/exceptions/` per `### Error Catalog` (`VIDEO_NOT_FOUND`, `VIDEO_ACCESS_DENIED`, `VIDEO_NOT_DRAFT`, `INVALID_PART_NUMBER`, `CHANNEL_NOT_FOUND`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `generatePublicId` | Unit: length 11, URL-safe alphabet, distinct values | `src/videos/public-id.spec.ts` |
| upload plan | Unit: part count at 1 byte, 64 MiB, 64 MiB + 1 and 10 GiB (160); key building and extension sanitizing | `src/videos/upload-plan.spec.ts` |
| `VideosService` (start, part URLs, upload state) | Integration (real DB + MinIO): draft row + open multipart; non-owner → `VIDEO_ACCESS_DENIED`; out-of-range part → `INVALID_PART_NUMBER`; non-draft → `VIDEO_NOT_DRAFT`; uploaded parts reported | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.3, SI-03.4, SI-03.5

**Acceptance criteria:**

- `startUpload` stores a `draft` video owned by the caller's channel with an 11-character `public_id`, `storage_key` `videos/{id}/original.<ext>` and an `upload_id`
- Two uploads never share a `public_id`
- `signPartUrls` returns one URL per requested part; a part uploaded with it appears in `getUploadState`
- A caller who does not own the video gets `VIDEO_ACCESS_DENIED`

---

### SI-03.7 — Upload Start Endpoints

**Route:** POST /videos, POST /videos/:publicId/upload/part-urls, GET /videos/:publicId/upload
**Test Specs:** see `nestjs-project/specs/videos-upload.plan.md`
**Authorization:** Authenticated (owner for the routes under `:publicId`)

**Description:** Expose the upload start to clients; the file itself goes from the client straight to storage.

**Technical actions:**

1. Create DTOs in `src/videos/dto/` — `StartUploadDto`, `PartUrlsDto` and response DTOs per `### API Contracts` and `#### Validation Rules` (snake_case fields, per Inherited Conventions)
2. Create `src/videos/videos.controller.ts` with the three routes, `@CurrentUser()` for the caller, Swagger decorators and `ApiErrorEnvelope` responses (per `openapi-docs-nestjs/TD-01`, `openapi-docs-nestjs/TD-02`)
3. Apply `@Throttle({ default: { limit: 120, ttl: 60000 } })` to `VideosController` (per `phase-03-videos/TD-07` Revisions)
4. Create `src/videos/videos.module.ts` (imports `TypeOrmModule.forFeature([Video])`, `ChannelsModule`, `StorageModule`) and register it in `AppModule`

**Tests:** _(empty — controller wiring; E2E scenarios live in the /plan-test-specs spec)_

**Dependencies:** SI-03.6

**Acceptance criteria:**

- `POST /videos` with a valid body returns `201` with `public_id`, `status: "draft"` and `upload.part_size` / `upload.part_count`
- `POST /videos` with `size` above 10 GiB or a non-`video/*` `content_type` returns `400 VALIDATION_ERROR`
- `POST /videos` without a token returns `401`
- `POST /videos/{public_id}/upload/part-urls` from another user returns `403 VIDEO_ACCESS_DENIED`
- The 11th request in a minute to a videos route is not throttled (limit 120/min), while auth routes keep 10/min

---

### SI-03.8 — Queue Module and Processing Job Contract

**Description:** Connect the API to Redis through BullMQ and define the one job of this phase, so completion can publish it and the worker can consume it.

**Technical actions:**

1. Create `src/queue/queue.module.ts` — `BullModule.forRootAsync` from the `queue` namespace (`connection: { host, port }`, `prefix`) (per `phase-03-videos/TD-01`)
2. Create `src/video-processing/video-processing.contract.ts` — queue name `video-processing`, job name `process-video`, payload `{ videoId }`, default options `attempts: 3`, `backoff: { type: 'exponential', delay: 5000 }`, `removeOnComplete: true`, `removeOnFail: false` (per `### Events/Messages`, `phase-03-videos/TD-08`)
3. Create `src/video-processing/video-processing.producer.ts` — `enqueue(videoId)` adds the job with `jobId = videoId` (per `phase-03-videos/TD-09`)
4. Register the queue (`BullModule.registerQueue`) and the producer in a `VideoProcessingQueueModule` exported to `VideosModule`; import `QueueModule` in `AppModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessingProducer` | Integration (real Redis, test prefix): job stored with id = video id, payload and options; a second `enqueue` for the same id does not add a second job | `src/video-processing/video-processing.producer.integration-spec.ts` |

**Dependencies:** SI-03.1, SI-03.2

**Acceptance criteria:**

- After `enqueue(id)`, the queue holds one waiting job with id `id`, payload `{ videoId: id }`, 3 attempts and exponential backoff of 5000 ms
- Calling `enqueue(id)` twice leaves exactly one job

---

### SI-03.9 — Upload Completion Service

**Description:** Close the upload from the parts in storage and hand the video to processing, idempotently, so a client that retries or loses the answer is safe.

**Technical actions:**

1. Add `completeUpload(userId, publicId)` to `VideosService` — owner check; for `draft`: list parts from storage, require parts `1..part_count` and a total equal to `size_bytes` (else `UPLOAD_INCOMPLETE`), complete the multipart upload, `headObject`, then update `draft → processing` conditionally (`WHERE status = 'draft'`) and clear `upload_id` (per `phase-03-videos/TD-02`, `phase-03-videos/TD-08`)
2. When `ListParts` reports the upload as gone, fall back to `headObject`: an object of `size_bytes` means a previous call completed it, so the transition proceeds (per `phase-03-videos/TD-09`)
3. Publish the job with `VideoProcessingProducer.enqueue(video.id)` after the transition; for a video already in `processing`, publish again (deduplicated by job id) and answer the same result (per `phase-03-videos/TD-09`)
4. Add `getStatus(userId, publicId)` — owner-only view with `status` and `error_code`
5. A video in `ready` or `error` answers `VIDEO_NOT_DRAFT` on completion

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.completeUpload` / `getStatus` | Integration (real DB + MinIO + Redis): uploaded parts → `processing` + one job; missing part → `UPLOAD_INCOMPLETE`; second call → same result, still one job; storage already completed → transition proceeds; `ready` → `VIDEO_NOT_DRAFT` | `src/videos/videos-completion.integration-spec.ts` |

**Dependencies:** SI-03.6, SI-03.8

**Acceptance criteria:**

- Completing a fully uploaded video sets `status = 'processing'`, clears `upload_id` and leaves one job with id = video id in the queue
- Completing with a missing part returns `UPLOAD_INCOMPLETE` and the video stays `draft` with its multipart upload open
- Calling completion twice returns the same answer both times and the queue still holds one job

---

### SI-03.10 — Completion and Status Endpoints

**Route:** POST /videos/:publicId/upload/complete, GET /videos/:publicId/status
**Test Specs:** see `nestjs-project/specs/videos-completion.plan.md`
**Authorization:** Authenticated (owner)

**Description:** Let the client close the upload and follow processing.

**Technical actions:**

1. Add both routes to `VideosController` with response DTOs per `### API Contracts`, Swagger decorators and `ApiErrorEnvelope` responses (per `openapi-docs-nestjs/TD-01`)
2. `POST /videos/:publicId/upload/complete` answers `202 Accepted` (processing continues in the worker) (per `phase-03-videos/TD-09`)
3. Import `VideoProcessingQueueModule` in `VideosModule`

**Tests:** _(empty — controller wiring; E2E scenarios live in the /plan-test-specs spec)_

**Dependencies:** SI-03.7, SI-03.9

**Acceptance criteria:**

- `POST /videos/{public_id}/upload/complete` after all parts are uploaded returns `202` with `status: "processing"`
- The same request before all parts are uploaded returns `409 UPLOAD_INCOMPLETE`
- `GET /videos/{public_id}/status` returns the current `status` to the owner and `403 VIDEO_ACCESS_DENIED` to another user

---

### SI-03.11 — Media Probe (ffprobe / ffmpeg)

**Description:** Read duration and metadata and extract a thumbnail frame with the native binaries, reading the video by URL instead of copying it.

**Technical actions:**

1. Create `src/video-processing/media-probe.service.ts` — `probe(url)`: `ffprobe -v error -print_format json -show_format -show_streams <url>` through `child_process.spawn`; returns `duration_seconds` and the `metadata` shape of the Data Model (per `phase-03-videos/TD-05`)
2. `extractThumbnail(url, atSeconds)`: `ffmpeg -ss <t> -i <url> -frames:v 1 -vf scale='min(1280,iw)':-2 -f image2 -c:v mjpeg pipe:1` → JPEG `Buffer` (per `phase-03-videos/TD-05`)
3. Create `src/video-processing/thumbnail-time.ts` — frame time = min(10% of the duration, 10 s) (per `phase-03-videos/TD-05`)
4. Classify failures: no video stream, or ffprobe rejecting the input as invalid data → `InvalidMediaError` (permanent); any other non-zero exit → ordinary `Error` (retryable) (per `phase-03-videos/TD-08`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| ffprobe output parsing + thumbnail time | Unit: maps streams/format to `metadata`; audio-less video; frame time for short and long videos | `src/video-processing/media-probe.parse.spec.ts` |
| `MediaProbeService` | Integration (real ffmpeg): a generated test video yields its duration, size and codec; a thumbnail is a JPEG no wider than 1280 px; a text file → `InvalidMediaError` | `src/video-processing/media-probe.service.integration-spec.ts` |

**Dependencies:** SI-03.2

**Acceptance criteria:**

- Probing a 3-second 320×240 test video returns `duration_seconds` ≈ 3, `width` 320, `height` 240 and its `video_codec`
- The extracted thumbnail starts with the JPEG magic bytes `FF D8`
- Probing a non-video file throws `InvalidMediaError`

---

### SI-03.12 — Video Worker

**Description:** Run the processing in its own container from the same codebase: consume the job, extract metadata and thumbnail, and record the final status.

**Technical actions:**

1. Create `src/video-processing/video-processing.service.ts` — `process(videoId)`: load the video (missing or `ready` → no-op); accept `processing` or `error` (an `error` video returns to `processing`, per `phase-03-videos/TD-08`); sign an internal GET URL; probe; extract and `putObject` the thumbnail; set `ready` with `duration_seconds`, `metadata`, `thumbnail_key`, `error_code = null` conditionally on `status = 'processing'`
2. `markFailed(videoId, errorCode)` sets `error` with `INVALID_MEDIA` or `PROCESSING_FAILED`, conditionally on `status = 'processing'`; the original file is kept (per `phase-03-videos/TD-08`)
3. Create `src/video-processing/video.processor.ts` — `@Processor('video-processing')` extending `WorkerHost`; `process(job)` calls the service and rethrows `InvalidMediaError` as `UnrecoverableError`; `@OnWorkerEvent('failed')` calls `markFailed` only on the final failure (`UnrecoverableError` → `INVALID_MEDIA`; `attemptsMade >= opts.attempts` → `PROCESSING_FAILED`) (per `phase-03-videos/TD-08`, library-refs → bullmq)
4. Create `src/video-processing/worker.module.ts` (config, TypeORM, `StorageModule`, `QueueModule`, the queue registration and the processor — no HTTP) and `src/worker.ts` (`NestFactory.createApplicationContext(WorkerModule)` with shutdown hooks); scripts `start:worker` (`node dist/worker`) and `start:worker:dev` (ts-node, without touching `dist`) (per `phase-03-videos/TD-04`)
5. Add service `video-worker` to `compose.yaml` — same build as `nestjs-api`, same volumes, command waits for `node_modules` then runs `npm run start:worker:dev`, `depends_on` `db`, `redis`, `minio` healthy (per `phase-03-videos/TD-04`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessingService` | Integration (real DB + MinIO + ffmpeg): uploaded test video → `ready` with duration, metadata and a thumbnail object; text file → `InvalidMediaError`, video untouched until `markFailed`; `error` video processed again → `ready`; `ready` video → no-op | `src/video-processing/video-processing.service.integration-spec.ts` |
| `VideoProcessor` | Unit: `InvalidMediaError` becomes `UnrecoverableError`; `failed` marks `INVALID_MEDIA` for unrecoverable, `PROCESSING_FAILED` only on the last attempt, nothing on earlier attempts | `src/video-processing/video.processor.spec.ts` |

**Dependencies:** SI-03.4, SI-03.5, SI-03.8, SI-03.11

**Acceptance criteria:**

- With the stack up, a job for an uploaded video moves it to `ready` with `duration_seconds`, `metadata` and `thumbnail_key` filled, and `videos/{id}/thumbnail.jpg` exists in the bucket
- A non-video upload ends in `status = 'error'`, `error_code = 'INVALID_MEDIA'` after a single attempt; the original object is still in the bucket
- A failure that persists through 3 attempts ends in `error_code = 'PROCESSING_FAILED'`
- `docker compose up -d` starts `video-worker`, which logs that it is consuming `video-processing`

---

### SI-03.13 — Watch, Stream and Download Endpoints

**Route:** GET /videos/:publicId, GET /videos/:publicId/stream, GET /videos/:publicId/download, GET /videos/:publicId/thumbnail
**Test Specs:** see `nestjs-project/specs/videos-playback.plan.md`
**Authorization:** Public

**Description:** Serve a ready video by its unique URL: its data, streaming with range requests and download, by redirecting to short-lived storage URLs so the bytes never pass through the API.

**Technical actions:**

1. Add to `VideosService`: `getPublicVideo(publicId)`, `getStreamUrl`, `getDownloadUrl` (with `Content-Disposition: attachment` carrying `original_filename`) and `getThumbnailUrl` — `VIDEO_NOT_FOUND` when absent, `VIDEO_NOT_READY` unless `status = 'ready'`; URLs signed with the public client, 6 hours (per `phase-03-videos/TD-07`)
2. Add the four routes to `VideosController`, marked `@Public()`; the three media routes answer `302` with `Location` set to the signed URL (per `phase-03-videos/TD-07`, `phase-02-auth/TD-07`)
3. Swagger decorators and `ApiErrorEnvelope` responses for the four routes (per `openapi-docs-nestjs/TD-01`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService` read methods | Integration (real DB + MinIO): ready video → signed URLs for the right keys, download URL carries the attachment disposition; draft video → `VIDEO_NOT_READY`; unknown id → `VIDEO_NOT_FOUND` | `src/videos/videos-playback.integration-spec.ts` |

E2E rows are intentionally absent: the full upload → processing → streaming flow is the /plan-test-specs spec of this SI.

**Dependencies:** SI-03.7, SI-03.12

**Acceptance criteria:**

- `GET /videos/{public_id}` of a ready video, without a token, returns `200` with `title`, `duration_seconds` and `metadata`
- `GET /videos/{public_id}/stream` returns `302`; requesting the `Location` with `Range: bytes=0-1023` returns `206 Partial Content`
- `GET /videos/{public_id}/download` returns `302`; the `Location` answers with `Content-Disposition: attachment`
- `GET /videos/{public_id}/thumbnail` returns `302` to a JPEG
- Any of these routes for a video still processing returns `409 VIDEO_NOT_READY`; for an unknown id, `404 VIDEO_NOT_FOUND`

---

### SI-03.14 — OpenAPI Export and AI Documentation

**Description:** Bring the committed contract and the AI-facing docs in line with the code of this phase.

**Technical actions:**

1. Regenerate `nestjs-project/openapi.json` with `npm run openapi:export` (per `openapi-docs-nestjs/TD-02`)
2. Update `nestjs-project/CLAUDE.md` — videos module, endpoints, storage, queue and worker, new env vars, test isolation (prefix/bucket)
3. Update the root `CLAUDE.md` and `docs/diagrams/software-arch.mermaid` — the message queue is BullMQ on Redis (no longer TBD) and the worker runs as Compose service `video-worker`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| OpenAPI export | Integration: the exported document matches the committed `openapi.json` and contains the `/videos` paths | `src/openapi-export.integration-spec.ts` |

**Dependencies:** SI-03.7, SI-03.10, SI-03.12, SI-03.13

**Acceptance criteria:**

- `openapi.json` lists every route of `### API Contracts`
- Every file, command and route named in the two `CLAUDE.md` files exists in the code

---

## Technical Specifications

### Data Model

#### Video

| Column | Type | Constraints | Notes |
|--------|------|-------------|-------|
| id | uuid | PK | Generated by the service before the multipart upload starts, because storage keys derive from it (`phase-03-videos/TD-03`) |
| public_id | varchar(11) | unique, not null | Unique URL id: base64url of 8 random bytes (`phase-03-videos/TD-06`) |
| channel_id | uuid | FK → channels.id, not null, `ON DELETE CASCADE` | Owner |
| title | varchar(255) | not null | |
| status | enum `videos_status_enum` | not null, default `'draft'`; values `'draft'`, `'processing'`, `'ready'`, `'error'` | Upload/processing lifecycle only — publication is a Phase 04 attribute (`phase-03-videos/TD-08` Revisions) |
| original_filename | varchar(255) | not null | Used in the download `Content-Disposition` |
| content_type | varchar(100) | not null | `video/*` declared at start |
| size_bytes | bigint | not null | Declared size, ≤ 10 GiB; transformer to `number` |
| storage_key | varchar(255) | unique, not null | `videos/{id}/original{.ext}` |
| upload_id | varchar(255) | nullable | Multipart upload id while `draft`; cleared on completion |
| thumbnail_key | varchar(255) | nullable | `videos/{id}/thumbnail.jpg`, set when `ready` |
| duration_seconds | numeric(10,3) | nullable | Set when `ready`; transformer to `number` |
| metadata | jsonb | nullable | `{ format, width, height, video_codec, audio_codec, frame_rate, bit_rate }`; `audio_codec` null when there is no audio stream |
| error_code | varchar(32) | nullable | `INVALID_MEDIA` or `PROCESSING_FAILED` when `error` |
| created_at | timestamp | not null, auto-generated | |
| updated_at | timestamp | not null, auto-generated | |

**Relations:** Video → Channel (many-to-one via `channel_id`)
**Indexes:** `(public_id)` — unique, `(storage_key)` — unique, `(channel_id)` — FK lookups

**Status transitions** (each one a conditional `UPDATE … WHERE status = <expected>`, per `phase-03-videos/TD-08`):

| From | To | By |
|------|----|----|
| — | `draft` | `POST /videos` |
| `draft` | `processing` | `POST /videos/{public_id}/upload/complete` |
| `processing` | `ready` | worker, success |
| `processing` | `error` | worker, final failure |
| `error` | `processing` | worker, when the failed job is retried from the queue |

---

### API Contracts

Field names are snake_case (Inherited Conventions). `{public_id}` is the 11-character public id.

#### POST /videos (SI-03.7)

**Request headers:**
- Authorization: Bearer access token
- Content-Type: application/json

**Request body:**
- title: string, required — 1 to 255 characters
- filename: string, required — 1 to 255 characters
- content_type: string, required — must start with `video/`
- size: integer, required — 1 to 10737418240 (10 GiB)

**Response 201:**
- public_id: string
- title: string
- status: `"draft"`
- upload: object
  - part_size: integer — 67108864 (64 MiB)
  - part_count: integer — `ceil(size / part_size)`

**Error responses:**
- 400 VALIDATION_ERROR: body fails validation
- 401: missing or invalid access token
- 404 CHANNEL_NOT_FOUND: the caller has no channel

---

#### POST /videos/{public_id}/upload/part-urls (SI-03.7)

**Request headers:**
- Authorization: Bearer access token
- Content-Type: application/json

**Request body:**
- part_numbers: integer[], required — 1 to 100 unique items, each ≥ 1

**Response 200:**
- urls: array of `{ part_number: integer, url: string }` — `PUT` the part bytes to `url`
- expires_at: string (ISO-8601) — 1 hour after signing

**Error responses:**
- 400 VALIDATION_ERROR: body fails validation
- 400 INVALID_PART_NUMBER: a part number is above `part_count`
- 401: missing or invalid access token
- 403 VIDEO_ACCESS_DENIED: the video belongs to another channel
- 404 VIDEO_NOT_FOUND: unknown `public_id`
- 409 VIDEO_NOT_DRAFT: the upload was already completed

---

#### GET /videos/{public_id}/upload (SI-03.7)

**Request headers:**
- Authorization: Bearer access token

**Response 200:**
- part_size: integer
- part_count: integer
- uploaded_parts: array of `{ part_number: integer, size: integer }`

**Error responses:**
- 401, 403 VIDEO_ACCESS_DENIED, 404 VIDEO_NOT_FOUND, 409 VIDEO_NOT_DRAFT — as above

---

#### POST /videos/{public_id}/upload/complete (SI-03.10)

**Request headers:**
- Authorization: Bearer access token

**Request body:** none

**Response 202:**
- public_id: string
- status: `"processing"`

Idempotent: calling it again while the video is `processing` returns the same `202` (`phase-03-videos/TD-09`).

**Error responses:**
- 401, 403 VIDEO_ACCESS_DENIED, 404 VIDEO_NOT_FOUND — as above
- 409 UPLOAD_INCOMPLETE: a part is missing or the uploaded total differs from `size`
- 409 VIDEO_NOT_DRAFT: the video is already `ready` or `error`

---

#### GET /videos/{public_id}/status (SI-03.10)

**Request headers:**
- Authorization: Bearer access token

**Response 200:**
- public_id: string
- title: string
- status: `"draft" | "processing" | "ready" | "error"`
- error_code: `"INVALID_MEDIA" | "PROCESSING_FAILED" | null`
- duration_seconds: number | null
- created_at: string (ISO-8601)
- updated_at: string (ISO-8601)

**Error responses:**
- 401, 403 VIDEO_ACCESS_DENIED, 404 VIDEO_NOT_FOUND — as above

---

#### GET /videos/{public_id} (SI-03.13)

**Response 200:**
- public_id: string
- title: string
- channel_id: string (uuid)
- duration_seconds: number
- metadata: `{ format, width, height, video_codec, audio_codec, frame_rate, bit_rate }`
- created_at: string (ISO-8601)

**Error responses:**
- 404 VIDEO_NOT_FOUND: unknown `public_id`
- 409 VIDEO_NOT_READY: the video is not `ready`

---

#### GET /videos/{public_id}/stream (SI-03.13)

**Response 302:** `Location` = signed storage URL (6 hours) of the original file. The storage answers `Range` requests with `206 Partial Content`.

**Error responses:**
- 404 VIDEO_NOT_FOUND, 409 VIDEO_NOT_READY — as above

---

#### GET /videos/{public_id}/download (SI-03.13)

**Response 302:** `Location` = signed storage URL (6 hours) whose response carries `Content-Disposition: attachment` with `original_filename`.

**Error responses:**
- 404 VIDEO_NOT_FOUND, 409 VIDEO_NOT_READY — as above

---

#### GET /videos/{public_id}/thumbnail (SI-03.13)

**Response 302:** `Location` = signed storage URL (6 hours) of `thumbnail.jpg` (`image/jpeg`).

**Error responses:**
- 404 VIDEO_NOT_FOUND, 409 VIDEO_NOT_READY — as above

---

#### Validation Rules — Upload

- `title`: string, 1 to 255 characters after trimming
- `filename`: string, 1 to 255 characters; the storage key keeps only a sanitized extension (`[a-z0-9]`, up to 10 characters)
- `content_type`: matches `^video\/[\w.+-]+$`; ffprobe in the worker is the real check (`phase-03-videos/TD-02` Revisions)
- `size`: integer, 1 to 10737418240
- `part_numbers`: array of 1 to 100 unique integers ≥ 1; the upper bound `part_count` is checked by the service (`INVALID_PART_NUMBER`)
- `public_id` path parameter: 11 characters of `[A-Za-z0-9_-]`; anything else answers `404 VIDEO_NOT_FOUND`

---

### Authorization Matrix

| Endpoint | Public | Authenticated | Owner only | Notes |
|----------|--------|---------------|------------|-------|
| POST /videos | | ✓ | | Video belongs to the caller's channel |
| POST /videos/{public_id}/upload/part-urls | | ✓ | ✓ | |
| GET /videos/{public_id}/upload | | ✓ | ✓ | |
| POST /videos/{public_id}/upload/complete | | ✓ | ✓ | |
| GET /videos/{public_id}/status | | ✓ | ✓ | Only route that shows non-ready videos |
| GET /videos/{public_id} | ✓ | | | `ready` only (`phase-03-videos/TD-07`) |
| GET /videos/{public_id}/stream | ✓ | | | `ready` only |
| GET /videos/{public_id}/download | ✓ | | | `ready` only |
| GET /videos/{public_id}/thumbnail | ✓ | | | `ready` only |

Owner = the video's `channel_id` is the channel of the authenticated user (`ChannelsService.findByUserId`). Rate limit for every route above: 120 requests per 60 s per client (`phase-03-videos/TD-07` Revisions).

---

### Error Catalog

Error response format inherited from Phase 02: `{ statusCode, error, message }`, `error` carrying the code below.

| Code | HTTP | Message | Trigger |
|------|------|---------|---------|
| CHANNEL_NOT_FOUND | 404 | Channel not found | Authenticated caller without a channel |
| VIDEO_NOT_FOUND | 404 | Video not found | Unknown or malformed `public_id` |
| VIDEO_ACCESS_DENIED | 403 | You do not own this video | Owner-only route called by another user |
| VIDEO_NOT_DRAFT | 409 | Video upload is no longer open | Part URLs or upload state of a non-`draft` video; completion of a `ready`/`error` video |
| INVALID_PART_NUMBER | 400 | Part number out of range | `part_numbers` item above `part_count` |
| UPLOAD_INCOMPLETE | 409 | Upload is incomplete | Completion with a missing part or a total size different from `size` |
| VIDEO_NOT_READY | 409 | Video is not ready | Public route for a video not in `ready` |

Processing outcomes recorded in `videos.error_code` (not HTTP errors; visible through `GET /videos/{public_id}/status`), per `phase-03-videos/TD-08`:

| Code | Meaning |
|------|---------|
| INVALID_MEDIA | ffprobe rejected the file or found no video stream; no retry |
| PROCESSING_FAILED | Processing failed on all 3 attempts |

---

### Events/Messages

#### video-processing / process-video

**Payload:**

```json
{ "videoId": "uuid" }
```

**Job options:** `jobId` = `videoId`; `attempts: 3`; `backoff: { "type": "exponential", "delay": 5000 }`; `removeOnComplete: true`; `removeOnFail: false` (kept for operator retry). Redis keys are prefixed by `QUEUE_PREFIX` (`streamtube`; `streamtube-test` in tests).

**Producer:** `VideoProcessingProducer`, called by `VideosService.completeUpload` (per `phase-03-videos/TD-09`)
**Consumer:** `VideoProcessor` in the `video-worker` container (per `phase-03-videos/TD-04`)
**Trigger:** the video moves `draft → processing` on upload completion; republished by a repeated completion while `processing`
**Delivery semantics:** at-least-once (per `phase-03-videos/TD-01`); the consumer is idempotent — a `ready` video is a no-op and each status change is conditional (per `phase-03-videos/TD-08`)

---

## Dependency Map

```
SI-03.1 (no deps)
├── SI-03.2
│   ├── SI-03.5
│   ├── SI-03.8
│   └── SI-03.11
SI-03.3 (no deps)
SI-03.4 (no deps)

SI-03.3 + SI-03.4 + SI-03.5
└── SI-03.6
    └── SI-03.7

SI-03.6 + SI-03.8
└── SI-03.9

SI-03.7 + SI-03.9
└── SI-03.10

SI-03.4 + SI-03.5 + SI-03.8 + SI-03.11
└── SI-03.12

SI-03.7 + SI-03.12
└── SI-03.13

SI-03.7 + SI-03.10 + SI-03.12 + SI-03.13
└── SI-03.14
```

Linearized implementation order: SI-03.1 → SI-03.2 → SI-03.3, SI-03.4 → SI-03.5 → SI-03.6 → SI-03.7 → SI-03.8 → SI-03.9 → SI-03.10 → SI-03.11 → SI-03.12 → SI-03.13 → SI-03.14

---

## Deliverables

- [ ] SI-03.1 — Dependencies and Configuration Namespaces
- [ ] SI-03.2 — Object Storage, Redis and FFmpeg in Docker Compose
- [ ] SI-03.3 — Channel Lookup by User
- [ ] SI-03.4 — Video Entity and CreateVideos Migration
- [ ] SI-03.5 — Storage Module
- [ ] SI-03.6 — Upload Start Service
- [ ] SI-03.7 — Upload Start Endpoints
- [ ] SI-03.8 — Queue Module and Processing Job Contract
- [ ] SI-03.9 — Upload Completion Service
- [ ] SI-03.10 — Completion and Status Endpoints
- [ ] SI-03.11 — Media Probe (ffprobe / ffmpeg)
- [ ] SI-03.12 — Video Worker
- [ ] SI-03.13 — Watch, Stream and Download Endpoints
- [ ] SI-03.14 — OpenAPI Export and AI Documentation

**Full test suites:**

- [ ] nestjs-project: `docker compose exec nestjs-api npm test` passes
- [ ] nestjs-project: `docker compose exec nestjs-api npm run test:e2e` passes
- [ ] nestjs-project: `docker compose exec nestjs-api npx tsc --noEmit` exits 0
- [ ] nestjs-project: `docker compose exec nestjs-api npm run lint` passes
