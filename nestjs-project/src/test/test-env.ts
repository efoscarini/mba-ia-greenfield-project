// Loaded by Jest after dotenv/config. Keeps tests off the resources the
// running stack uses: the worker container consumes the default queue
// prefix and the dev bucket, and signed URLs must be reachable from inside
// the API container (the default public endpoint is the host's localhost).
process.env.QUEUE_PREFIX = 'streamtube-test';
process.env.STORAGE_BUCKET = 'streamtube-videos-test';
process.env.STORAGE_PUBLIC_ENDPOINT =
  process.env.STORAGE_ENDPOINT || 'http://minio:9000';
