// The file is not a usable video (unreadable, or without a video stream).
// Permanent: retrying cannot fix it.
export class InvalidMediaError extends Error {
  constructor(reason: string) {
    super(`Invalid media: ${reason}`);
    this.name = 'InvalidMediaError';
  }
}
