import { registerAs } from '@nestjs/config';

export default registerAs('queue', () => ({
  redisHost: process.env.REDIS_HOST || 'redis',
  redisPort: parseInt(process.env.REDIS_PORT || '6379', 10),
  // Namespaces every Redis key; tests use their own so the worker
  // container never consumes test jobs.
  prefix: process.env.QUEUE_PREFIX || 'streamtube',
}));
