---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-10T16:15:39-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-12T17:44:12-03:00"
  docs/decisions/technical-decisions-phase-02-auth.md: "2026-12-10T16:15:39-03:00"
  docs/decisions/technical-decisions-phase-01-configuracao-base.md: "2026-12-10T16:15:39-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-10T16:15:39-03:00"
  docs/phases/phase-02-auth/context.md: "2026-12-10T16:15:39-03:00"
  docs/phases/phase-01-configuracao-base/context.md: "2026-12-10T16:15:39-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-12T17:44:53-03:00"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-12-10T16:15:39-03:00"
---

# phase-03-videos — Context

## Scope

**Phase name:** Fase 03 — Upload e Processamento de Vídeos

**Capabilities** (literal, `docs/project-plan.md`):

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:** categorias, edição de título/descrição/thumbnail customizada, visibilidade público/unlisted, fluxo rascunho → publicação e painel do canal (Fase 04); página de visualização e player (Fase 05).

**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.

**Affected subprojects:** `nestjs-project/` (API, worker, Compose).

**Deferred subprojects:** `next-frontend/` — nenhuma capacidade da fase é uma tela; a interface de vídeo começa nas Fases 04–05.

**Sequencing notes:** Depende de Fase 01 e Fase 02 (vídeos pertencem ao canal do usuário autenticado).

**Neighbors (for boundary detection only):**

- **Fase 02:** cadastro, login, canal criado automaticamente por usuário.
- **Fase 04:** categorias, edição do vídeo, visibilidade público/unlisted, rascunho → publicação, painel e página do canal.

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| phase-03-videos/TD-01 | phase | Backend | Job Queue Technology | decided | A (BullMQ on Redis) | bullmq@^5.x, @nestjs/bullmq@^11.x |
| phase-03-videos/TD-02 | phase | Cross-layer | Upload Strategy for Files up to 10GB | decided | A (multipart with presigned part URLs) | @aws-sdk/client-s3@^3.x, @aws-sdk/s3-request-presigner@^3.x |
| phase-03-videos/TD-03 | phase | Backend | Object Storage Layout, Client and Access | decided | A (one private bucket, two endpoints) | @aws-sdk/client-s3@^3.x, @aws-sdk/s3-request-presigner@^3.x |
| phase-03-videos/TD-04 | phase | Backend | Worker Runtime | decided | A (separate container, same codebase) | — |
| phase-03-videos/TD-05 | phase | Backend | Metadata Extraction and Thumbnail Generation | decided | A (native binaries by presigned URL) | — |
| phase-03-videos/TD-06 | phase | Cross-layer | Unique Video URL | decided | A (random short ID) | — |
| phase-03-videos/TD-07 | phase | Cross-layer | Streaming and Download Delivery | decided | A (redirect to a presigned URL) | @aws-sdk/s3-request-presigner@^3.x |
| phase-03-videos/TD-08 | phase | Backend | Status Lifecycle and Processing Failure | decided | A (one status with guarded transitions) | — |
| phase-03-videos/TD-09 | phase | Backend | Consistency Between Video Status and Job Publication | decided | A (idempotent completion) | — |

_Source files:_

- phase-03-videos — `docs/decisions/technical-decisions-phase-03-videos.md` (scope_type: phase)

## Capability Coverage

| Capability (from project-plan.md) | Covered by |
|-----------------------------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-03 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-01, phase-03-videos/TD-04, phase-03-videos/TD-09 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-02 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-02, phase-03-videos/TD-08 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-04, phase-03-videos/TD-05, phase-03-videos/TD-08, phase-03-videos/TD-09 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-05 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-06 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-07 |
| Download do vídeo pelo usuário | phase-03-videos/TD-07 |

## Decisions Detail

### phase-03-videos/TD-01

**Recommendation:** BullMQ on Redis — Retry with backoff, stalled-job recovery and deduplication are exactly what a long-running, low-volume video job needs, and they come ready with an official NestJS 11 module. The cost is a Redis container and a non-transactional enqueue, which TD-09 addresses. Versions: `@nestjs/bullmq` 11.x, because 12.x is published as ESM only and the project's test toolchain is CommonJS; `bullmq` 5.x, which bundles its Redis client and is accepted by that module's peer range.

**Libraries:** bullmq@^5.x, @nestjs/bullmq@^11.x

### phase-03-videos/TD-02

**Recommendation:** Multipart with presigned part URLs — It is the only option that satisfies 10GB, resume and "no bytes through the API" at once, on both MinIO and S3. Parameters: maximum size 10GiB; fixed part size of 64MiB (at most 160 parts, far below the 10,000-part limit and above the 5MiB minimum). The server completes the upload from the part list **read from storage**, not from a list sent by the client, so a client cannot claim parts it did not send and browsers do not need access to `ETag` headers. The draft is created in the same request that starts the upload.

**Libraries:** @aws-sdk/client-s3@^3.x, @aws-sdk/s3-request-presigner@^3.x

**Revisions:**
- 2026-12-12 — Size limit is 10 GiB (10 × 1024³ bytes); the upload accepts any `video/*` content type at start, and ffprobe in the worker is the real check (non-video → `INVALID_MEDIA`, TD-08). Rationale: resolves phase-03-videos AMB-2 — the capability said "10GB" without a unit and no TD named the accepted files.

### phase-03-videos/TD-03

**Recommendation:** One private bucket, two endpoints — Visibility rules (public/unlisted) only arrive in Phase 04; keeping everything private until then avoids exposing something that later has to be closed. Keys derive from the internal UUID, so they never collide and never change. Client: `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` (AWS SDK v3), so the same code runs on MinIO and S3, with `forcePathStyle` for MinIO and checksum calculation set to `WHEN_REQUIRED`, otherwise the SDK signs checksum requirements into the part URLs. Local image: MinIO stopped distributing its official images (`minio/minio` is gone from Docker Hub and Quay, and the repository is archived), so Compose uses `chainguard/minio`, pinned by digest for reproducibility.

**Libraries:** @aws-sdk/client-s3@^3.x, @aws-sdk/s3-request-presigner@^3.x

### phase-03-videos/TD-04

**Recommendation:** Separate container, same codebase — Gets the isolation the diagram asks for without duplicating the entity and the storage client. The extra image weight is acceptable in a development image.

**Libraries:** —

### phase-03-videos/TD-05

**Recommendation:** Native binaries by presigned URL — This phase only probes and extracts a frame, so reading by range avoids moving 10GB per video. `fluent-ffmpeg` is ruled out for being unsupported. The thumbnail is a JPEG of the frame at 10% of the duration, capped at 10 seconds, at most 1280px wide. A file with no video stream is a permanent failure (TD-08).

**Libraries:** —

### phase-03-videos/TD-06

**Recommendation:** Random short ID — The only option that is both short and non-enumerable, which Phase 04's unlisted videos will rely on. `crypto.randomBytes` avoids a dependency (current `nanoid` is ESM only).

**Libraries:** —

### phase-03-videos/TD-07

**Recommendation:** Redirect to a presigned URL — Consistent with TD-02: the API authorizes, storage transfers. Expiry of 6 hours for reads, so long videos do not break mid-playback, and 1 hour for upload parts. Access rule in this phase: a `ready` video can be watched and downloaded by anyone who has its URL; Phase 04 adds publication and visibility on top of this check.

**Libraries:** @aws-sdk/s3-request-presigner@^3.x

**Revisions:**
- 2026-12-12 — The videos controller gets its own limit of 120 requests per 60s per client with `@Throttle`; the global 10 req/60s of Phase 02 stays for every other controller (auth included). Rationale: resolves phase-03-videos IC-1 — part signing (TD-02) and repeated redirects (TD-07) would hit `429` under the inherited limit.

### phase-03-videos/TD-08

**Recommendation:** One status with guarded transitions — Covers the cycle with the fewest states. Parameters: 3 attempts, exponential backoff from 5 seconds. Permanent failures (no video stream, unreadable file) skip the remaining attempts with `INVALID_MEDIA`; exhausted attempts give `PROCESSING_FAILED`. The original file is kept on error, so an operator can retry the failed job from the queue: the worker accepts a video in `error` when its job is run again.

**Libraries:** —

**Revisions:**
- 2026-12-12 — `draft` names the upload state only: the status column covers upload and processing (`draft → processing → ready | error`); publication is a separate attribute that Phase 04 adds. Rationale: resolves phase-03-videos AMB-1 — "rascunho" in Phase 03 overlapped with Phase 04's draft → publication flow.

### phase-03-videos/TD-09

**Recommendation:** Idempotent completion — Proportional to one event whose producer is always a client waiting for the answer. The same property handles a client that lost the response and calls again. If events multiply in later phases, the outbox can be introduced without changing the contract.

**Libraries:** —

## Inherited Decisions Detail

### phase-01-configuracao-base/TD-01

**Recommendation:** Option A (@nestjs/config) — Official, core-team-maintained, guaranteed NestJS 11 compatibility. The `registerAs()` factory pattern solves the TypeORM CLI sharing problem.

**Libraries:** `@nestjs/config@^4.x`

### phase-01-configuracao-base/TD-02

**Recommendation:** Option A (Joi) — First-class integration with `@nestjs/config` via `validationSchema`, zero custom wiring, native string-to-number coercion.

**Libraries:** `joi@^17.x`

### phase-01-configuracao-base/TD-03

**Recommendation:** Option B (Namespaced/grouped with registerAs) — Clear file boundaries per domain, typed injection via `ConfigType<typeof xxxConfig>`, natural scalability.

**Libraries:** —

### phase-02-auth/TD-02

**Recommendation:** Custom guards with `@nestjs/jwt` only (decision diverged from the Passport recommendation) — global `JwtAuthGuard` via `APP_GUARD`; routes opt out with `@Public()`.

**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-06

**Recommendation:** Option A (class-validator + class-transformer) — documented NestJS approach; global `ValidationPipe`.

**Libraries:** `class-validator@^0.14.x`, `class-transformer@^0.5.x`

### phase-02-auth/TD-07

**Recommendation:** Option A (Custom Domain Exception Filter) — machine-readable `{ statusCode, error, message }` with domain codes the frontend can switch on.

**Libraries:** —

### phase-02-auth/TD-08

**Recommendation:** Option A (@nestjs/throttler) — native guard; in-memory storage; single instance.

**Libraries:** `@nestjs/throttler@^6.x`

### openapi-docs-nestjs/TD-01

**Recommendation:** Option A (`@nestjs/swagger` + CLI plugin) — the plugin infers DTO schemas from `class-validator`; operations, per-status responses and error contracts need explicit decorators.

**Libraries:** `@nestjs/swagger`

### openapi-docs-nestjs/TD-02

**Recommendation:** Option C — runtime Swagger UI plus an exported, committed `openapi.json` (`npm run openapi:export`) as the contract for frontend codegen.

**Libraries:** —

## Inherited Conventions

- Config uses namespaced `registerAs(name, () => ({...}))` factories, one file per domain in `src/config/`, injected via `ConfigType<typeof xxxConfig>`. _(from phase 01)_
- Every env variable is validated in the Joi schema in `src/config/env.validation.ts` and listed in `.env.example`. _(from phase 01)_
- `TypeOrmModule.forRootAsync` with `autoLoadEntities: true`, `synchronize: false`; schema changes only through generated migrations in `src/database/migrations/`. _(from phase 01)_
- Every endpoint is protected by the global `JwtAuthGuard`; public routes opt out with `@Public()`; the authenticated user arrives through `@CurrentUser()` as `JwtPayload` (`sub` = user id). _(from phase 02)_
- Services throw `DomainException` subclasses from `src/common/exceptions/domain.exception.ts`; the global filter renders `{ statusCode, error, message }`. _(from phase 02)_
- Each user owns exactly one channel (`channels.user_id` unique), created at registration by `ChannelsService`; `ChannelsModule` owns the `Channel` entity. _(from phase 02)_
- `ThrottlerGuard` is registered as `APP_GUARD` with 10 requests per 60s per route and client. _(from phase 02)_
- Controllers carry `@ApiTags`, `@ApiOperation`, one `@ApiResponse` per status, errors referencing `ApiErrorEnvelope`; protected handlers add `@ApiBearerAuth('access-token')`; `openapi.json` is regenerated with `npm run openapi:export`. _(from openapi-docs-nestjs)_
- API field naming in request/response bodies is snake_case (`access_token`, `new_password`). _(from phase 02)_

## Inherited Deferred Capabilities

| Capability | Status | Origin phase | Rationale |
|-----------|--------|--------------|-----------|
| Telas de cadastro, login, confirmação de conta e recuperação de senha | deferred | phase-02-auth | `next-frontend/` was not initialized in that phase. |

## Non-UI / Deferred Capabilities

_None._

## Testing Requirements

### nestjs-project

| Artifact type | Required layers |
|---------------|-----------------|
| Entity (`*.entity.ts`) | Integration: constraints, defaults, `select: false` |
| Service with branching + DB | Unit (mocked repo) + Integration (DB contract) |
| Service with DB only | Integration |
| Service with side-effect dependency (storage, queue) | Integration against the real Compose service |
| Module with configured imports | Unit: compilation test |
| Controller | E2E only — no unit tests |
| DTO | E2E: one validation wiring test per endpoint |
| Queue consumer / processor | Unit (mocked deps) + Integration (real DB/storage) |
| Config validation | Unit / integration of the Joi schema |

External systems are exercised for real: PostgreSQL, object storage and the queue broker run in Compose (`references/external-systems.md`).
