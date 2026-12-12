import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { ChannelsModule } from '../channels/channels.module';
import storageConfig from '../config/storage.config';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import {
  Owner,
  VIDEO_TEST_ENTITIES,
  createOwner,
  putToSignedUrl,
} from '../test/video-fixtures';
import { Video, VideoStatus } from './entities/video.entity';
import {
  ChannelNotFoundException,
  InvalidPartNumberException,
  VideoAccessDeniedException,
  VideoNotDraftException,
  VideoNotFoundException,
} from './exceptions/video.exceptions';
import { VideosService } from './videos.service';

const input = {
  title: 'My clip',
  filename: 'clip.MP4',
  contentType: 'video/mp4',
  size: 1024,
};

describe('VideosService — upload start (integration)', () => {
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let service: VideosService;
  let storage: StorageService;
  let owner: Owner;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        TypeOrmModule.forRoot(createTestDataSource(VIDEO_TEST_ENTITIES).options),
        TypeOrmModule.forFeature([Video]),
        ChannelsModule,
        StorageModule,
      ],
      providers: [VideosService],
    }).compile();
    await moduleRef.init();
    dataSource = moduleRef.get(DataSource);
    service = moduleRef.get(VideosService);
    storage = moduleRef.get(StorageService);
  });

  afterAll(async () => {
    await moduleRef.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    owner = await createOwner(dataSource);
  });

  describe('startUpload', () => {
    it('should pre-register a draft with an open multipart upload', async () => {
      const video = await service.startUpload(owner.user.id, input);

      const row = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ id: video.id });
      expect(row.status).toBe(VideoStatus.DRAFT);
      expect(row.channel_id).toBe(owner.channel.id);
      expect(row.public_id).toMatch(/^[A-Za-z0-9_-]{11}$/);
      expect(row.storage_key).toBe(`videos/${row.id}/original.mp4`);
      expect(row.upload_id).toEqual(expect.any(String));
      await expect(
        storage.listUploadedParts(row.storage_key, row.upload_id!),
      ).resolves.toEqual([]);
    });

    it('should give every upload a distinct public id', async () => {
      const a = await service.startUpload(owner.user.id, input);
      const b = await service.startUpload(owner.user.id, input);

      expect(a.public_id).not.toBe(b.public_id);
    });

    it('should abort the multipart upload when the insert fails', async () => {
      const createSpy = jest.spyOn(storage, 'createMultipartUpload');
      const abortSpy = jest.spyOn(storage, 'abortMultipartUpload');
      const tooLongTitle = 'x'.repeat(300);

      await expect(
        service.startUpload(owner.user.id, { ...input, title: tooLongTitle }),
      ).rejects.toThrow();

      const uploadId = await createSpy.mock.results[0].value;
      expect(abortSpy).toHaveBeenCalledWith(expect.any(String), uploadId);
      expect(await dataSource.getRepository(Video).count()).toBe(0);
      createSpy.mockRestore();
      abortSpy.mockRestore();
    });

    it('should reject a user without a channel', async () => {
      await dataSource.query('DELETE FROM "channels"');

      await expect(service.startUpload(owner.user.id, input)).rejects.toThrow(
        ChannelNotFoundException,
      );
    });
  });

  describe('signPartUrls and getUploadState', () => {
    it('should sign a part URL whose upload shows up in the upload state', async () => {
      const video = await service.startUpload(owner.user.id, input);

      const signed = await service.signPartUrls(owner.user.id, video.public_id, [1]);
      await putToSignedUrl(signed.urls[0].url, Buffer.alloc(input.size, 7));
      const state = await service.getUploadState(owner.user.id, video.public_id);

      expect(signed.urls.map((u) => u.partNumber)).toEqual([1]);
      expect(signed.expiresAt.getTime()).toBeGreaterThan(Date.now());
      expect(state).toEqual({
        partSize: 64 * 1024 * 1024,
        partCount: 1,
        uploadedParts: [{ partNumber: 1, size: input.size }],
      });
    });

    it('should reject a part number above the part count', async () => {
      const video = await service.startUpload(owner.user.id, input);

      await expect(
        service.signPartUrls(owner.user.id, video.public_id, [2]),
      ).rejects.toThrow(InvalidPartNumberException);
    });

    it('should deny a user who does not own the video', async () => {
      const video = await service.startUpload(owner.user.id, input);
      const other = await createOwner(dataSource);

      await expect(
        service.signPartUrls(other.user.id, video.public_id, [1]),
      ).rejects.toThrow(VideoAccessDeniedException);
    });

    it('should answer not found for unknown or malformed ids', async () => {
      await expect(
        service.getUploadState(owner.user.id, 'AAAAAAAAAAA'),
      ).rejects.toThrow(VideoNotFoundException);
      await expect(
        service.getUploadState(owner.user.id, 'bad/id'),
      ).rejects.toThrow(VideoNotFoundException);
    });

    it('should refuse a video that is no longer a draft', async () => {
      const video = await service.startUpload(owner.user.id, input);
      await dataSource
        .getRepository(Video)
        .update({ id: video.id }, { status: VideoStatus.PROCESSING });

      await expect(
        service.getUploadState(owner.user.id, video.public_id),
      ).rejects.toThrow(VideoNotDraftException);
    });
  });
});
