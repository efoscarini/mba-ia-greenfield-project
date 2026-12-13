import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication } from '@nestjs/common';
import type { Queue } from 'bullmq';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { VIDEO_PROCESSING_QUEUE } from '../src/video-processing/video-processing.contract';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';
import {
  clearThrottling,
  createVideosApp,
  loginNewUser,
  putToUrl,
} from './helpers/videos-e2e';

const SIZE = 4096;

describe('Video upload completion and status (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let queue: Queue;
  let token: string;
  let publicId: string;

  beforeAll(async () => {
    app = await createVideosApp();
    dataSource = app.get(DataSource);
    queue = app.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await app.close();
  });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
    await cleanAllTables(dataSource);
    clearThrottling(app);
    ({ token } = await loginNewUser(app));
    const started = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: 'Clip',
        filename: 'clip.mp4',
        content_type: 'video/mp4',
        size: SIZE,
      })
      .expect(201);
    publicId = started.body.public_id;
  });

  async function uploadPart(): Promise<void> {
    const signed = await request(app.getHttpServer())
      .post(`/videos/${publicId}/upload/part-urls`)
      .set('Authorization', `Bearer ${token}`)
      .send({ part_numbers: [1] })
      .expect(200);
    expect(
      await putToUrl(signed.body.urls[0].url as string, Buffer.alloc(SIZE, 9)),
    ).toBe(200);
  }

  const complete = () =>
    request(app.getHttpServer())
      .post(`/videos/${publicId}/upload/complete`)
      .set('Authorization', `Bearer ${token}`);

  describe('POST /videos/{public_id}/upload/complete', () => {
    it('completes-uploaded-video', async () => {
      await uploadPart();

      const res = await complete().expect(202);

      expect(res.body).toEqual({ public_id: publicId, status: 'processing' });
      const row = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ public_id: publicId });
      expect(row.status).toBe(VideoStatus.PROCESSING);
      expect(row.upload_id).toBeNull();
      const jobs = await queue.getJobs(['waiting']);
      expect(jobs.map((j) => j.id)).toEqual([row.id]);
    });

    it('repeated-completion-is-idempotent', async () => {
      await uploadPart();

      const first = await complete().expect(202);
      const second = await complete().expect(202);

      expect(first.body.status).toBe('processing');
      expect(second.body.status).toBe('processing');
      expect(await queue.getJobs(['waiting'])).toHaveLength(1);
    });

    it('rejects-incomplete-upload', async () => {
      const res = await complete().expect(409);

      expect(res.body.error).toBe('UPLOAD_INCOMPLETE');
      const row = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ public_id: publicId });
      expect(row.status).toBe(VideoStatus.DRAFT);
    });
  });

  describe('GET /videos/{public_id}/status', () => {
    it('owner-sees-status', async () => {
      const res = await request(app.getHttpServer())
        .get(`/videos/${publicId}/status`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(res.body).toMatchObject({
        public_id: publicId,
        status: 'draft',
        error_code: null,
      });
    });

    it('other-user-is-denied', async () => {
      const other = await loginNewUser(app);

      const res = await request(app.getHttpServer())
        .get(`/videos/${publicId}/status`)
        .set('Authorization', `Bearer ${other.token}`)
        .expect(403);

      expect(res.body.error).toBe('VIDEO_ACCESS_DENIED');
    });
  });
});
