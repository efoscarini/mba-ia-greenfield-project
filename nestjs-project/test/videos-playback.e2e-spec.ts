import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication, INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Queue } from 'bullmq';
import { readFile } from 'fs/promises';
import { join } from 'path';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { cleanAllTables } from '../src/test/create-test-data-source';
import {
  JPEG_MAGIC,
  createTempDir,
  generateTestVideo,
  removeTempDir,
} from '../src/test/media-fixtures';
import { VIDEO_PROCESSING_QUEUE } from '../src/video-processing/video-processing.contract';
import { WorkerModule } from '../src/video-processing/worker.module';
import {
  clearThrottling,
  createVideosApp,
  loginNewUser,
  putToUrl,
} from './helpers/videos-e2e';

jest.setTimeout(60_000);

describe('Video watch, stream and download (e2e)', () => {
  let app: INestApplication<App>;
  let worker: INestApplicationContext;
  let dataSource: DataSource;
  let queue: Queue;
  let token: string;
  let dir: string;
  let clip: Buffer;

  beforeAll(async () => {
    app = await createVideosApp();
    // The worker runs in this process on the test queue prefix, so the
    // pipeline is real without depending on the video-worker container.
    worker = await NestFactory.createApplicationContext(WorkerModule, {
      logger: false,
    });
    dataSource = app.get(DataSource);
    queue = app.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    dir = await createTempDir();
    await generateTestVideo(join(dir, 'clip.mp4'), {
      seconds: 3,
      width: 320,
      height: 240,
    });
    clip = await readFile(join(dir, 'clip.mp4'));
  });

  afterAll(async () => {
    await worker.close();
    await queue.obliterate({ force: true });
    await app.close();
    await removeTempDir(dir);
  });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
    await cleanAllTables(dataSource);
    clearThrottling(app);
    ({ token } = await loginNewUser(app));
  });

  const api = () => request(app.getHttpServer());

  async function uploadAndComplete(
    body: Buffer,
    filename = 'holiday clip.mp4',
  ): Promise<string> {
    const started = await api()
      .post('/videos')
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: 'Holiday',
        filename,
        content_type: 'video/mp4',
        size: body.length,
      })
      .expect(201);
    const publicId: string = started.body.public_id;
    const signed = await api()
      .post(`/videos/${publicId}/upload/part-urls`)
      .set('Authorization', `Bearer ${token}`)
      .send({ part_numbers: [1] })
      .expect(200);
    expect(await putToUrl(signed.body.urls[0].url as string, body)).toBe(200);
    await api()
      .post(`/videos/${publicId}/upload/complete`)
      .set('Authorization', `Bearer ${token}`)
      .expect(202);
    return publicId;
  }

  async function waitWhileProcessing(publicId: string): Promise<{
    status: string;
    error_code: string | null;
    duration_seconds: number | null;
  }> {
    for (let i = 0; i < 100; i++) {
      const res = await api()
        .get(`/videos/${publicId}/status`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      if (res.body.status !== 'processing') return res.body;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`Video ${publicId} still processing`);
  }

  describe('full pipeline to a ready video', () => {
    let publicId: string;

    beforeEach(async () => {
      publicId = await uploadAndComplete(clip);
      const status = await waitWhileProcessing(publicId);
      expect(status.status).toBe('ready');
      clearThrottling(app);
    });

    it('uploaded-video-becomes-ready', async () => {
      const status = await waitWhileProcessing(publicId);
      const res = await api().get(`/videos/${publicId}`).expect(200);

      expect(status.duration_seconds).toBeCloseTo(3, 0);
      expect(res.body).toMatchObject({
        public_id: publicId,
        title: 'Holiday',
        metadata: { width: 320, height: 240, video_codec: 'h264' },
      });
      expect(res.body.duration_seconds).toBeCloseTo(3, 0);
    });

    it('streams-with-range-requests', async () => {
      const redirect = await api()
        .get(`/videos/${publicId}/stream`)
        .expect(302);

      const res = await fetch(redirect.headers.location, {
        headers: { Range: 'bytes=0-1023' },
      });

      expect(res.status).toBe(206);
      expect(res.headers.get('content-range')).toBe(
        `bytes 0-1023/${clip.length}`,
      );
      expect((await res.arrayBuffer()).byteLength).toBe(1024);
    });

    it('downloads-as-attachment', async () => {
      const redirect = await api()
        .get(`/videos/${publicId}/download`)
        .expect(302);

      const res = await fetch(redirect.headers.location);

      expect(res.status).toBe(200);
      expect(res.headers.get('content-disposition')).toMatch(
        /^attachment; filename="holiday clip\.mp4"/,
      );
      expect((await res.arrayBuffer()).byteLength).toBe(clip.length);
    });

    it('serves-thumbnail', async () => {
      const redirect = await api()
        .get(`/videos/${publicId}/thumbnail`)
        .expect(302);

      const res = await fetch(redirect.headers.location);
      const body = Buffer.from(await res.arrayBuffer());

      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('image/jpeg');
      expect(body.subarray(0, 2)).toEqual(JPEG_MAGIC);
    });
  });

  it('invalid-file-ends-in-error', async () => {
    const publicId = await uploadAndComplete(
      Buffer.from('definitely not a video'),
      'notes.mp4',
    );

    const status = await waitWhileProcessing(publicId);

    expect(status.status).toBe('error');
    expect(status.error_code).toBe('INVALID_MEDIA');
  });

  it('not-ready-and-unknown', async () => {
    const started = await api()
      .post('/videos')
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: 'Draft',
        filename: 'draft.mp4',
        content_type: 'video/mp4',
        size: 100,
      })
      .expect(201);
    const draftId: string = started.body.public_id;

    for (const path of ['', '/stream', '/download', '/thumbnail']) {
      const res = await api().get(`/videos/${draftId}${path}`).expect(409);
      expect(res.body.error).toBe('VIDEO_NOT_READY');
    }
    const missing = await api().get('/videos/AAAAAAAAAAA/stream').expect(404);
    expect(missing.body.error).toBe('VIDEO_NOT_FOUND');
  });
});
