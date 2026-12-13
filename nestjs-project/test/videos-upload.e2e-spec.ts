import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';
import {
  clearThrottling,
  createVideosApp,
  loginNewUser,
  putToUrl,
} from './helpers/videos-e2e';

const TEN_GIB = 10 * 1024 ** 3;

describe('Video upload start (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let token: string;

  const startBody = (overrides: Record<string, unknown> = {}) => ({
    title: 'My first clip',
    filename: 'clip.mp4',
    content_type: 'video/mp4',
    size: 1048576,
    ...overrides,
  });

  beforeAll(async () => {
    app = await createVideosApp();
    dataSource = app.get(DataSource);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    clearThrottling(app);
    ({ token } = await loginNewUser(app));
  });

  const startUpload = (body = startBody(), auth = token) =>
    request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${auth}`)
      .send(body);

  describe('POST /videos', () => {
    it('starts-upload-as-draft', async () => {
      const res = await startUpload().expect(201);

      expect(res.body).toEqual({
        public_id: expect.stringMatching(/^[A-Za-z0-9_-]{11}$/),
        title: 'My first clip',
        status: 'draft',
        upload: { part_size: 67108864, part_count: 1 },
      });
      const row = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ public_id: res.body.public_id });
      expect(row.status).toBe(VideoStatus.DRAFT);
      expect(row.upload_id).not.toBeNull();
    });

    it('accepts-ten-gibibytes', async () => {
      const res = await startUpload(startBody({ size: TEN_GIB })).expect(201);

      expect(res.body.upload.part_count).toBe(160);
    });

    it('rejects-invalid-body', async () => {
      const tooBig = await startUpload(startBody({ size: TEN_GIB + 1 })).expect(
        400,
      );
      const notVideo = await startUpload(
        startBody({ content_type: 'application/pdf' }),
      ).expect(400);

      expect(tooBig.body.error).toBe('VALIDATION_ERROR');
      expect(notVideo.body.error).toBe('VALIDATION_ERROR');
    });

    it('requires-authentication', async () => {
      await request(app.getHttpServer())
        .post('/videos')
        .send(startBody())
        .expect(401);
    });
  });

  describe('POST /videos/{public_id}/upload/part-urls and GET /videos/{public_id}/upload', () => {
    let publicId: string;

    beforeEach(async () => {
      publicId = (await startUpload(startBody({ size: 2048 })).expect(201)).body
        .public_id;
    });

    it('signs-part-url-and-reports-uploaded-part', async () => {
      const signed = await request(app.getHttpServer())
        .post(`/videos/${publicId}/upload/part-urls`)
        .set('Authorization', `Bearer ${token}`)
        .send({ part_numbers: [1] })
        .expect(200);

      expect(signed.body.urls).toEqual([
        { part_number: 1, url: expect.any(String) },
      ]);
      expect(Date.parse(signed.body.expires_at as string)).toBeGreaterThan(
        Date.now(),
      );
      expect(
        await putToUrl(signed.body.urls[0].url as string, Buffer.alloc(2048)),
      ).toBe(200);

      const state = await request(app.getHttpServer())
        .get(`/videos/${publicId}/upload`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(state.body.uploaded_parts).toEqual([
        { part_number: 1, size: 2048 },
      ]);
    });

    it('rejects-part-above-part-count', async () => {
      const res = await request(app.getHttpServer())
        .post(`/videos/${publicId}/upload/part-urls`)
        .set('Authorization', `Bearer ${token}`)
        .send({ part_numbers: [2] })
        .expect(400);

      expect(res.body.error).toBe('INVALID_PART_NUMBER');
    });

    it('denies-another-user', async () => {
      const other = await loginNewUser(app);

      const denied = await request(app.getHttpServer())
        .post(`/videos/${publicId}/upload/part-urls`)
        .set('Authorization', `Bearer ${other.token}`)
        .send({ part_numbers: [1] })
        .expect(403);
      const missing = await request(app.getHttpServer())
        .get('/videos/AAAAAAAAAAA/upload')
        .set('Authorization', `Bearer ${token}`)
        .expect(404);

      expect(denied.body.error).toBe('VIDEO_ACCESS_DENIED');
      expect(missing.body.error).toBe('VIDEO_NOT_FOUND');
    });

    it('videos-routes-use-their-own-rate-limit', async () => {
      clearThrottling(app);

      for (let i = 0; i < 11; i++) {
        await request(app.getHttpServer())
          .get(`/videos/${publicId}/upload`)
          .set('Authorization', `Bearer ${token}`)
          .expect(200);
      }
    });
  });
});
