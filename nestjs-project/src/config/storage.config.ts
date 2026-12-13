import { registerAs } from '@nestjs/config';

export default registerAs('storage', () => ({
  // Reached by the API and the worker inside the Compose network.
  endpoint: process.env.STORAGE_ENDPOINT || 'http://minio:9000',
  // Host signed into URLs handed to browsers (part uploads, stream, download).
  publicEndpoint:
    process.env.STORAGE_PUBLIC_ENDPOINT || 'http://localhost:9000',
  region: process.env.STORAGE_REGION || 'us-east-1',
  accessKey: process.env.STORAGE_ACCESS_KEY ?? '',
  secretKey: process.env.STORAGE_SECRET_KEY ?? '',
  bucket: process.env.STORAGE_BUCKET || 'streamtube-videos',
}));
