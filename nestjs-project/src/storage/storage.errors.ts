// The multipart upload no longer exists in storage: it was completed or
// aborted. Callers branch on it instead of on SDK error names.
export class MultipartUploadNotFoundError extends Error {
  constructor(key: string) {
    super(`Multipart upload for "${key}" not found`);
    this.name = 'MultipartUploadNotFoundError';
  }
}
