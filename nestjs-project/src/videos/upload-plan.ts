export const MAX_VIDEO_SIZE_BYTES = 10 * 1024 ** 3; // 10 GiB
export const UPLOAD_PART_SIZE_BYTES = 64 * 1024 ** 2; // 64 MiB → ≤ 160 parts
export const MAX_PART_URLS_PER_REQUEST = 100;
export const PART_URL_EXPIRES_SECONDS = 60 * 60; // 1 hour
export const READ_URL_EXPIRES_SECONDS = 6 * 60 * 60; // 6 hours
export const THUMBNAIL_CONTENT_TYPE = 'image/jpeg';

const EXTENSION_PATTERN = /^[a-z0-9]{1,10}$/;

export function partCount(sizeBytes: number): number {
  return Math.ceil(sizeBytes / UPLOAD_PART_SIZE_BYTES);
}

// Keeps only a safe extension of the client's file name; keys derive from
// the internal id, so they never collide and never change.
export function originalKey(videoId: string, filename: string): string {
  const dot = filename.lastIndexOf('.');
  const ext = dot > 0 ? filename.slice(dot + 1).toLowerCase() : '';
  const suffix = EXTENSION_PATTERN.test(ext) ? `.${ext}` : '';
  return `videos/${videoId}/original${suffix}`;
}

export function thumbnailKey(videoId: string): string {
  return `videos/${videoId}/thumbnail.jpg`;
}
