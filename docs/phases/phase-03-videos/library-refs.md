---
libs:
  "bullmq":
    version: "^5.81.6"
    context7_id: "/taskforcesh/bullmq"
    fetched_at: "2026-12-12T17:44:32-03:00"
  "@nestjs/bullmq":
    version: "^11.0.5"
    context7_id: "/nestjs/bull"
    fetched_at: "2026-12-12T17:44:32-03:00"
  "@aws-sdk/client-s3":
    version: "^3.1189.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-12T17:44:32-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1189.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-12T17:44:32-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-12T17:44:12-03:00"
---

# Library References

Excerpts fetched through Context7, limited to the surfaces the phase-03-videos TDs use. Versions are the latest of each major line accepted by the TDs, checked with `npm view` on 2026-12-12.

### bullmq

Used by TD-01 (queue), TD-08 (retries and permanent failure) and TD-09 (deduplication by job id).

- **Major line:** 5.x. `@nestjs/bullmq@11.0.5` declares the peer range `^3 || ^4 || ^5 || ^6`; the TD fixes 5.x.
- **Deduplication by `jobId`:** adding a job whose id already exists does not create a second job. Removed jobs (`removeOnComplete` / `removeOnFail`) free the id, so the same id can be added again.
- **Retries:** `attempts` plus `backoff: { type: 'exponential', delay }` in the job options. The job is retried only while `attemptsMade + 1 < opts.attempts` and the error is not unrecoverable (`Job.shouldRetryJob`).
- **Permanent failure:** throwing `UnrecoverableError` (exported by `bullmq`) moves the job straight to the failed set, skipping the remaining attempts.
- **`failed` event:** the worker emits it for **every** failed attempt, retried ones included. A handler that must act only on the final failure checks `job.attemptsMade >= job.opts.attempts` (by then `attemptsMade` already counts the attempt that failed) or that the error is an `UnrecoverableError`.
- **Stalled jobs:** a job whose lock expires is moved back to wait; past `maxStalledCount` (default 1) it fails with "job stalled more than allowable limit", which also reaches the `failed` event.
- **Redis connection for workers:** BullMQ requires `maxRetriesPerRequest: null` on worker connections and sets it itself when it builds the connection from options.
- **Key prefix:** the `prefix` option (default `bull`) namespaces every Redis key of a queue; queues with different prefixes do not see each other's jobs.

### @nestjs/bullmq

Used by TD-01 and TD-04 (worker in its own process, same codebase).

- **Major line:** 11.x. 12.x ships as ESM only, which the CommonJS Jest/ts-jest setup cannot load.
- **Root config:** `BullModule.forRootAsync({ inject: [ConfigService], useFactory: (config) => ({ connection, prefix }) })` registers the shared connection.
- **Queue:** `BullModule.registerQueue({ name, defaultJobOptions })`; inject with `@InjectQueue(name) queue: Queue`. The provider token is `getQueueToken(name)` → `'BullQueue_' + name`, used to fetch the queue in tests.
- **Consumer:** a class decorated with `@Processor(name)` or `@Processor(name, workerOptions)` must extend `WorkerHost` and implement `process(job, token?)`; a thrown error fails the attempt and retries follow the job options. `this.worker` is available from `onApplicationBootstrap` on.
- **Worker events:** `@OnWorkerEvent('failed')` on a method of the processor class binds it to the worker's `failed` event `(job, err)`.
- **Only modules that import the processor start a worker:** a process that registers the queue without a `@Processor` provider only produces jobs. This is what separates the API (producer) from the worker container (consumer).

### @aws-sdk/client-s3

Used by TD-02 (multipart), TD-03 (bucket and keys) and TD-05 (thumbnail upload).

- **Client options:** `new S3Client({ endpoint, region, credentials: { accessKeyId, secretAccessKey }, forcePathStyle: true, requestChecksumCalculation: 'WHEN_REQUIRED' })`. `forcePathStyle` (v2's `s3ForcePathStyle`) is needed for MinIO. The default `requestChecksumCalculation` is `WHEN_SUPPORTED`, which adds a checksum to operations such as `UploadPart`; with `WHEN_REQUIRED` none is calculated or signed into presigned part URLs.
- **Multipart:** `CreateMultipartUploadCommand({ Bucket, Key, ContentType })` → `UploadId`; parts via `UploadPartCommand({ Bucket, Key, UploadId, PartNumber })` (1–10,000); `CompleteMultipartUploadCommand({ Bucket, Key, UploadId, MultipartUpload: { Parts: [{ PartNumber, ETag }] } })` with parts in ascending order; `AbortMultipartUploadCommand({ Bucket, Key, UploadId })`.
- **Listing uploaded parts:** `ListPartsCommand` pages with `PartNumberMarker` → `NextPartNumberMarker` and `MaxParts`; `paginateListParts({ client }, input)` loops over the pages (`IsTruncated`). Each part carries `PartNumber`, `ETag` and `Size`.
- **Objects and bucket:** `HeadObjectCommand` (`ContentLength`, `ContentType`), `PutObjectCommand` (thumbnail), `HeadBucketCommand` / `CreateBucketCommand` (bucket ensured on start-up).
- **Errors:** service errors extend `S3ServiceException`; check `err.name` (e.g. `NoSuchUpload`, `NotFound`, `NoSuchBucket`) or `err.$metadata.httpStatusCode`.

### @aws-sdk/s3-request-presigner

Used by TD-02 (part URLs) and TD-07 (stream, download and thumbnail redirects).

- **Signing:** `getSignedUrl(client, command, { expiresIn })`, where `expiresIn` is in seconds. The URL's host is the client's `endpoint`, so URLs for the browser are signed with a client configured with the public endpoint.
- **Response header overrides:** `GetObjectCommand({ Bucket, Key, ResponseContentDisposition, ResponseContentType })` becomes `response-content-disposition` / `response-content-type` query parameters. They only work on signed requests, which a presigned URL is — this is how `/download` returns `Content-Disposition: attachment`.
- **Range requests:** a presigned `GetObject` URL is a plain GET on the object; the storage answers `Range` headers with `206 Partial Content`, which is what TD-07 relies on for streaming.
