import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import storageConfig from '../config/storage.config';
import { MultipartUploadNotFoundError } from './storage.errors';
import { StorageService } from './storage.service';

const MIN_PART_SIZE = 5 * 1024 * 1024; // S3/MinIO minimum for non-last parts

async function putPart(url: string, body: Buffer): Promise<void> {
  const res = await fetch(url, { method: 'PUT', body: new Uint8Array(body) });
  expect(res.status).toBe(200);
}

describe('StorageService (integration)', () => {
  let storage: StorageService;
  let moduleRef: TestingModule;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
      ],
      providers: [StorageService],
    }).compile();
    await moduleRef.init();
    storage = moduleRef.get(StorageService);
  });

  afterAll(async () => {
    await moduleRef.close();
  });

  const newKey = () => `tests/${randomUUID()}/original.bin`;

  it('should ensure the bucket idempotently', async () => {
    await expect(storage.ensureBucket()).resolves.toBeUndefined();
    await expect(storage.ensureBucket()).resolves.toBeUndefined();
  });

  it('should upload two parts through signed URLs and complete them', async () => {
    const key = newKey();
    const first = Buffer.alloc(MIN_PART_SIZE, 1);
    const second = Buffer.from('last part');
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');

    await putPart(await storage.signUploadPart(key, uploadId, 1, 60), first);
    await putPart(await storage.signUploadPart(key, uploadId, 2, 60), second);
    const parts = await storage.listUploadedParts(key, uploadId);
    await storage.completeMultipartUpload(key, uploadId, parts);

    expect(parts.map((p) => [p.partNumber, p.size])).toEqual([
      [1, first.length],
      [2, second.length],
    ]);
    const info = await storage.headObject(key);
    expect(info).toEqual({
      size: first.length + second.length,
      contentType: 'video/mp4',
    });
  });

  it('should report a completed upload as not found when listing parts', async () => {
    const key = newKey();
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    await putPart(
      await storage.signUploadPart(key, uploadId, 1, 60),
      Buffer.from('x'),
    );
    await storage.completeMultipartUpload(
      key,
      uploadId,
      await storage.listUploadedParts(key, uploadId),
    );

    await expect(storage.listUploadedParts(key, uploadId)).rejects.toThrow(
      MultipartUploadNotFoundError,
    );
  });

  it('should abort an upload so it can no longer be listed', async () => {
    const key = newKey();
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');

    await storage.abortMultipartUpload(key, uploadId);

    await expect(storage.listUploadedParts(key, uploadId)).rejects.toThrow(
      MultipartUploadNotFoundError,
    );
    expect(await storage.headObject(key)).toBeNull();
  });

  describe('signed GET', () => {
    const key = `tests/${randomUUID()}/object.bin`;
    const body = Buffer.from(Array.from({ length: 300 }, (_, i) => i % 256));

    beforeAll(async () => {
      await storage.putObject(key, body, 'application/octet-stream');
    });

    it('should answer a Range request with 206 Partial Content', async () => {
      const url = await storage.signGetObject(key, {
        audience: 'public',
        expiresIn: 60,
      });

      const res = await fetch(url, { headers: { Range: 'bytes=0-99' } });

      expect(res.status).toBe(206);
      expect(res.headers.get('content-range')).toBe(
        `bytes 0-99/${body.length}`,
      );
      expect(Buffer.from(await res.arrayBuffer())).toEqual(
        body.subarray(0, 100),
      );
    });

    it('should return the requested Content-Disposition', async () => {
      const url = await storage.signGetObject(key, {
        audience: 'internal',
        expiresIn: 60,
        contentDisposition: 'attachment; filename="clip.mp4"',
      });

      const res = await fetch(url);

      expect(res.status).toBe(200);
      expect(res.headers.get('content-disposition')).toBe(
        'attachment; filename="clip.mp4"',
      );
    });
  });
});
