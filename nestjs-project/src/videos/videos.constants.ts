// Videos routes get their own limit: an upload signs up to 160 parts and
// players come back to /stream on reloads, which the global 10 req/min of
// the auth routes would cut off.
export const VIDEOS_THROTTLE = {
  default: { limit: 120, ttl: 60_000 },
} as const;
