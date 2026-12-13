---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-10
scope_description: "Video upload and processing: job queue, 10GB upload strategy, object storage layout and access, worker runtime, metadata/thumbnail extraction, unique video URL, streaming/download delivery, status lifecycle and failure handling."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — backend that delivers the videos module (upload, public read, streaming, download), the video worker, and the new Compose services (object storage, queue, worker).
- `next-frontend/` — No open decision in this document: the video UI (upload screen, player) is out of scope for this phase. Cross-layer TDs below (TD-02, TD-07) fix the contract the frontend will consume in Phases 04–05.

_Given, not open:_ object storage is S3-compatible — MinIO in Docker locally, S3 in production (`docs/diagrams/software-arch.mermaid`, container `Object Storage`). This document decides only **how** it is used.

---

## TD-01: Job Queue Technology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** The architecture diagram leaves the `Message Queue` container as `TBD`. The workload is one job type (process an uploaded video) with low volume and long duration (seconds to many minutes per job). What matters is: retry with backoff, recovery when a worker dies mid-job, deduplication of repeated publications, and fit with NestJS 11.

**Options:**

### Option A: BullMQ on Redis (`@nestjs/bullmq`)
- Job queue library backed by Redis. Official NestJS integration (`@Processor`, `WorkerHost`, `@InjectQueue`). Each running job holds a lock that the worker renews; a job whose lock expires is considered stalled and is redelivered.
- **Pros:** Retry, exponential backoff, stalled-job recovery and `jobId` deduplication are built in. First-party NestJS module with DI. Lock renewal suits long jobs: duration is not bounded by a fixed acknowledgement timeout. Redis is one small container.
- **Cons:** Adds Redis to the stack. Enqueueing is not transactional with PostgreSQL (dual write — see TD-09). Redis needs persistence enabled so queued jobs survive a restart.

### Option B: RabbitMQ (`amqplib` / `@nestjs/microservices`)
- AMQP broker. Producers publish to an exchange; consumers acknowledge messages; failed messages go to a dead-letter exchange.
- **Pros:** Mature broker, language-agnostic consumers, flexible routing, durable messages.
- **Cons:** Delayed retry with backoff has to be assembled from TTL queues and dead-lettering. The consumer acknowledgement timeout must be raised for long jobs. No job state to inspect, no deduplication by id. Routing features go unused with a single job type.

### Option C: pg-boss on the existing PostgreSQL
- Job queue stored in PostgreSQL tables, using `SKIP LOCKED`. `send()` accepts a custom executor, so a job can be created inside an application transaction.
- **Pros:** No new infrastructure. Transactional enqueue removes the dual-write problem. Retry, backoff and dead-letter supported.
- **Cons:** No official NestJS module — wiring and lifecycle are ours to maintain. Published as ESM only, while the project's Jest runs CommonJS through `ts-jest`. Puts polling load and job churn on the transactional database, and diverges from the architecture diagram, where the queue is a container of its own.

**Recommendation:** **Option A (BullMQ on Redis)** — Retry with backoff, stalled-job recovery and deduplication are exactly what a long-running, low-volume video job needs, and they come ready with an official NestJS 11 module. The cost is a Redis container and a non-transactional enqueue, which TD-09 addresses. Versions: `@nestjs/bullmq` 11.x, because 12.x is published as ESM only and the project's test toolchain is CommonJS; `bullmq` 5.x, which bundles its Redis client and is accepted by that module's peer range.

**Decision:** A (BullMQ on Redis)

**Libraries:** bullmq@^5.x, @nestjs/bullmq@^11.x

---

## TD-02: Upload Strategy for Files up to 10GB

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance", "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload"

**Context:** A 10GB file cannot pass through the API without holding connections, bandwidth and disk for the whole transfer. `docs/project-plan.md` § 4 also asks that an upload can be resumed after a connection failure. Both sides are affected: the backend defines the handshake, the client transfers the bytes.

**Options:**

### Option A: S3 multipart upload with presigned part URLs
- The API creates the draft and a multipart upload, and signs one URL per part on request. The client sends each part straight to storage with `PUT`. At the end, the API lists the parts in storage, validates them and completes the upload.
- **Pros:** No video byte goes through the API. Parts can be sent in parallel and retried individually. Resuming means listing the parts storage already has. Same protocol on MinIO and S3. No extra service.
- **Cons:** More round trips (start, sign, complete). The client has to split the file. Abandoned uploads leave parts in storage until they expire.

### Option B: Single presigned `PUT`
- The API creates the draft and signs one `PUT` URL; the client sends the whole file in one request.
- **Pros:** Simplest handshake. No video byte goes through the API.
- **Cons:** S3 limits a single `PUT` to 5GB, so 10GB does not work in production. No resume: a failure at 99% restarts from zero.

### Option C: tus protocol (resumable upload server)
- A tus server receives chunks by `PATCH` and writes them to S3. The client uses `tus-js-client`.
- **Pros:** Open standard for resumable uploads, with ready-made clients.
- **Cons:** Bytes go through a server we operate (inside the API or beside it), which is precisely the load this phase has to avoid. One more service to run and secure.

**Recommendation:** **Option A (multipart with presigned part URLs)** — It is the only option that satisfies 10GB, resume and "no bytes through the API" at once, on both MinIO and S3. Parameters: maximum size 10GiB; fixed part size of 64MiB (at most 160 parts, far below the 10,000-part limit and above the 5MiB minimum). The server completes the upload from the part list **read from storage**, not from a list sent by the client, so a client cannot claim parts it did not send and browsers do not need access to `ETag` headers. The draft is created in the same request that starts the upload.

**Decision:** A (multipart with presigned part URLs)

**Libraries:** @aws-sdk/client-s3@^3.x, @aws-sdk/s3-request-presigner@^3.x

**Revisions:**
- 2026-12-12 — Size limit is 10 GiB (10 × 1024³ bytes); the upload accepts any `video/*` content type at start, and ffprobe in the worker is the real check (non-video → `INVALID_MEDIA`, TD-08). Rationale: resolves phase-03-videos AMB-2 — the capability said "10GB" without a unit and no TD named the accepted files.

---

## TD-03: Object Storage Layout, Client and Access

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The storage product is given; its use is not. Three things must be consistent across Compose, configuration and code: how objects are organised, how they are reached, and from which address. A presigned URL embeds the host in its signature, and the host the API uses inside the Compose network (`minio`) is not the host a browser uses.

**Options:**

### Option A: One private bucket, keys prefixed by video, two endpoints
- `videos/{videoId}/original.{ext}` and `videos/{videoId}/thumbnail.jpg` in a single private bucket. All outside access is by presigned URL. One S3 client uses the internal endpoint for server-side operations; a second one, with the public endpoint, only signs URLs.
- **Pros:** Everything about a video sits under one prefix. Nothing is public by accident. One set of bucket configuration. Access rules stay in the API.
- **Cons:** Thumbnails also need signed URLs, which hurts HTTP caching. Two endpoints to configure.

### Option B: Two buckets — private videos, public thumbnails
- Videos in a private bucket; thumbnails in a bucket with anonymous read.
- **Pros:** Thumbnails get stable, cacheable URLs.
- **Cons:** Two buckets and a public policy to provision in every environment. Thumbnails of videos still in draft become public before Phase 04 defines visibility.

**Recommendation:** **Option A (one private bucket, two endpoints)** — Visibility rules (public/unlisted) only arrive in Phase 04; keeping everything private until then avoids exposing something that later has to be closed. Keys derive from the internal UUID, so they never collide and never change. Client: `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` (AWS SDK v3), so the same code runs on MinIO and S3, with `forcePathStyle` for MinIO and checksum calculation set to `WHEN_REQUIRED`, otherwise the SDK signs checksum requirements into the part URLs. Local image: MinIO stopped distributing its official images (`minio/minio` is gone from Docker Hub and Quay, and the repository is archived), so Compose uses `chainguard/minio`, pinned by digest for reproducibility.

**Decision:** A (one private bucket, two endpoints)

**Libraries:** @aws-sdk/client-s3@^3.x, @aws-sdk/s3-request-presigner@^3.x

---

## TD-04: Worker Runtime

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de processamento em segundo plano (filas)", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** FFmpeg is CPU-bound and can run for minutes. Where the consumer runs determines whether processing competes with HTTP requests.

**Options:**

### Option A: Separate container, same codebase, its own entry point
- `src/worker.ts` starts a NestJS application context (no HTTP server) with only the modules it needs. Compose runs it as a `video-worker` service from the same image.
- **Pros:** Isolates CPU and crashes from the API. Scales independently. Reuses entities, configuration and the storage module without publishing a shared package. Matches the architecture diagram (`Video Worker` container).
- **Cons:** One more process to run. The dev image gains FFmpeg, which the API does not need.

### Option B: Consumer inside the API process
- The `@Processor` is registered in `AppModule`.
- **Pros:** Nothing new to deploy.
- **Cons:** Processing competes with HTTP for CPU and memory. Restarting the API interrupts running jobs. Cannot scale separately.

### Option C: Separate project (`video-worker/`)
- A new subproject with its own `package.json`.
- **Pros:** Minimal dependencies; could use another language.
- **Cons:** Duplicates entities, configuration and the storage client, or forces a shared package. Two places to keep in step with the schema.

**Recommendation:** **Option A (separate container, same codebase)** — Gets the isolation the diagram asks for without duplicating the entity and the storage client. The extra image weight is acceptable in a development image.

**Decision:** A (separate container, same codebase)

**Libraries:** —

---

## TD-05: Metadata Extraction and Thumbnail Generation

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** FFmpeg/ffprobe are given by the architecture diagram. Open are how Node calls them and how they reach a file of up to 10GB that lives in object storage.

**Options:**

### Option A: Native binaries via `child_process`, reading the object by presigned URL
- `ffprobe` and `ffmpeg` are installed in the image and called with `spawn`. Their input is an internal presigned URL; they fetch only the byte ranges they need. The frame comes out through stdout and goes to storage.
- **Pros:** No 10GB download and no temporary disk: probing reads the headers, the thumbnail reads around one frame. No wrapper dependency. Arguments go as an array, with no shell.
- **Cons:** We write and maintain a thin layer (arguments, timeout, exit codes, JSON parsing). Files whose index is at the end need extra range requests.

### Option B: Native binaries, downloading the file first
- The worker downloads the object to a temporary volume and runs FFmpeg on the local file.
- **Pros:** FFmpeg works on a local file, with no network dependency during processing.
- **Cons:** Up to 10GB of disk and transfer per job to read a few megabytes. Needs cleanup after crashes.

### Option C: `fluent-ffmpeg`
- Fluent wrapper over the same binaries.
- **Pros:** Convenient API for complex pipelines.
- **Cons:** The package is marked deprecated and unsupported on npm. Two simple commands do not need it.

**Recommendation:** **Option A (native binaries by presigned URL)** — This phase only probes and extracts a frame, so reading by range avoids moving 10GB per video. `fluent-ffmpeg` is ruled out for being unsupported. The thumbnail is a JPEG of the frame at 10% of the duration, capped at 10 seconds, at most 1280px wide. A file with no video stream is a permanent failure (TD-08).

**Decision:** A (native binaries by presigned URL)

**Libraries:** —

---

## TD-06: Unique Video URL

**Scope:** Cross-layer

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** `docs/project-plan.md` § 4 asks for a short, unique URL that never conflicts. The identifier appears in public links and in every video endpoint, so it cannot change later.

**Options:**

### Option A: Random short ID with a unique constraint
- 8 random bytes (64 bits) from `crypto.randomBytes`, in base64url: 11 characters. `UNIQUE` column; on a collision, generate another and retry.
- **Pros:** Short. Not guessable or enumerable. Uniqueness is guaranteed by the database, not by probability. No dependency.
- **Cons:** One more column besides the primary key. Needs the retry path.

### Option B: Use the primary key UUID
- `/videos/{uuid}`.
- **Pros:** Nothing to build.
- **Cons:** 36 characters — not the short URL the plan asks for. Ties the public link to the internal key.

### Option C: Encoded sequence (Sqids/Hashids)
- Encodes an incremental number in a short string.
- **Pros:** Very short, no collisions.
- **Cons:** Reversible, so videos can be enumerated — incompatible with the unlisted videos of Phase 04. Adds a dependency and a sequence.

**Recommendation:** **Option A (random short ID)** — The only option that is both short and non-enumerable, which Phase 04's unlisted videos will rely on. `crypto.randomBytes` avoids a dependency (current `nanoid` is ESM only).

**Decision:** A (random short ID)

**Libraries:** —

---

## TD-07: Streaming and Download Delivery

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** Playback has to start without the whole file, and seeking requires partial responses (`206 Partial Content`). The architecture diagram shows the frontend streaming directly from object storage. Anonymous users can watch (`CLAUDE.md`, Project Overview).

**Options:**

### Option A: API redirects to a presigned URL; storage serves the ranges
- `GET /videos/{publicId}/stream` checks that the video can be watched and answers `302` with a short-lived presigned `GET` URL. The player follows it and makes `Range` requests to storage, which answers `206`. Download is the same with `Content-Disposition: attachment`.
- **Pros:** No video byte goes through the API. Range support comes from storage. Stable URL on our side, usable directly in `<video src>`. Matches the diagram.
- **Cons:** Whoever has the signed URL can use it until it expires. Playback longer than the expiry needs a new request to the API.

### Option B: API proxies the bytes
- The API forwards `Range` to storage and streams the answer.
- **Pros:** Access is checked on every request. Storage stays unexposed.
- **Cons:** All video traffic goes through the API — the same problem TD-02 avoids on upload.

### Option C: HLS/DASH
- The worker transcodes to several qualities in segments, with a playlist.
- **Pros:** Adaptive quality.
- **Cons:** Transcoding and several times the storage per video; not in this phase's capabilities. Can be added later without changing the upload.

**Recommendation:** **Option A (redirect to a presigned URL)** — Consistent with TD-02: the API authorizes, storage transfers. Expiry of 6 hours for reads, so long videos do not break mid-playback, and 1 hour for upload parts. Access rule in this phase: a `ready` video can be watched and downloaded by anyone who has its URL; Phase 04 adds publication and visibility on top of this check.

**Decision:** A (redirect to a presigned URL)

**Libraries:** @aws-sdk/s3-request-presigner@^3.x

**Revisions:**
- 2026-12-12 — The videos controller gets its own limit of 120 requests per 60s per client with `@Throttle`; the global 10 req/60s of Phase 02 stays for every other controller (auth included). Rationale: resolves phase-03-videos IC-1 — part signing (TD-02) and repeated redirects (TD-07) would hit `429` under the inherited limit.

---

## TD-08: Status Lifecycle and Processing Failure

**Scope:** Backend

**Capability:** Transversal — covers: "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** The owner needs to know where the video stands, and the database has to stay correct when a job is delivered twice, when the worker dies, and when the file is not a video.

**Options:**

### Option A: One status column with guarded transitions
- `draft → processing → ready | error`. Every transition is a conditional `UPDATE ... WHERE status = <expected>`. Transient failures are retried by the queue while the status stays `processing`; `error` is written only when the attempts are exhausted or the failure is permanent, with an `error_code`.
- **Pros:** One source of truth, readable by the owner. Repeated deliveries have no effect. No distributed lock.
- **Cons:** Does not keep a history of attempts (the queue keeps the failed job).

### Option B: Separate columns for upload and processing
- `upload_status` and `processing_status` evolve independently.
- **Pros:** More detail.
- **Cons:** Allows meaningless combinations that every query must handle. The two never evolve at the same time here.

**Recommendation:** **Option A (one status with guarded transitions)** — Covers the cycle with the fewest states. Parameters: 3 attempts, exponential backoff from 5 seconds. Permanent failures (no video stream, unreadable file) skip the remaining attempts with `INVALID_MEDIA`; exhausted attempts give `PROCESSING_FAILED`. The original file is kept on error, so an operator can retry the failed job from the queue: the worker accepts a video in `error` when its job is run again.

**Decision:** A (one status with guarded transitions)

**Libraries:** —

**Revisions:**
- 2026-12-12 — `draft` names the upload state only: the status column covers upload and processing (`draft → processing → ready | error`); publication is a separate attribute that Phase 04 adds. Rationale: resolves phase-03-videos AMB-1 — "rascunho" in Phase 03 overlapped with Phase 04's draft → publication flow.

---

## TD-09: Consistency Between Video Status and Job Publication

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de processamento em segundo plano (filas)", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** Depends on TD-01. Completing an upload writes to storage, PostgreSQL and Redis, with no common transaction. A crash between the status change and the publication would leave a video in `processing` with no job.

**Options:**

### Option A: Publish after the update, with an idempotent completion endpoint
- The status moves to `processing`, then the job is published with `jobId` equal to the video id. Calling the endpoint again on a video in `processing` publishes again; the queue ignores the duplicate if the job exists.
- **Pros:** No extra table or process. The client's natural reaction (retry the failed call) repairs the state. Covers a Redis outage and a crash between the two writes.
- **Cons:** Recovery depends on someone calling again; a client that gives up leaves the video in `processing`.

### Option B: Transactional outbox
- The job is written to a table in the same transaction as the status; a relay publishes it.
- **Pros:** Guaranteed delivery without depending on the client.
- **Cons:** One more table and a polling process, for a single low-volume event.

**Recommendation:** **Option A (idempotent completion)** — Proportional to one event whose producer is always a client waiting for the answer. The same property handles a client that lost the response and calls again. If events multiply in later phases, the outbox can be introduced without changing the contract.

**Decision:** A (idempotent completion)

**Libraries:** —

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|----------------|--------|
| TD-01 | Backend | Job Queue Technology | A (BullMQ on Redis) | A (BullMQ on Redis) |
| TD-02 | Cross-layer | Upload Strategy for Files up to 10GB | A (multipart with presigned part URLs) | A (multipart with presigned part URLs) |
| TD-03 | Backend | Object Storage Layout, Client and Access | A (one private bucket, two endpoints) | A (one private bucket, two endpoints) |
| TD-04 | Backend | Worker Runtime | A (separate container, same codebase) | A (separate container, same codebase) |
| TD-05 | Backend | Metadata Extraction and Thumbnail Generation | A (native binaries by presigned URL) | A (native binaries by presigned URL) |
| TD-06 | Cross-layer | Unique Video URL | A (random short ID) | A (random short ID) |
| TD-07 | Cross-layer | Streaming and Download Delivery | A (redirect to a presigned URL) | A (redirect to a presigned URL) |
| TD-08 | Backend | Status Lifecycle and Processing Failure | A (one status with guarded transitions) | A (one status with guarded transitions) |
| TD-09 | Backend | Consistency Between Video Status and Job Publication | A (idempotent completion) | A (idempotent completion) |
