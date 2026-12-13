import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { readFile } from 'fs/promises';
import { join } from 'path';
import { DataSource, Repository } from 'typeorm';
import storageConfig from '../config/storage.config';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import {
  JPEG_MAGIC,
  createTempDir,
  generateTestVideo,
  removeTempDir,
} from '../test/media-fixtures';
import {
  Owner,
  VIDEO_TEST_ENTITIES,
  createOwner,
} from '../test/video-fixtures';
import {
  Video,
  VideoErrorCode,
  VideoStatus,
} from '../videos/entities/video.entity';
import { generatePublicId } from '../videos/public-id';
import { InvalidMediaError } from './media-probe.errors';
import { MediaProbeService } from './media-probe.service';
import { VideoProcessingService } from './video-processing.service';

describe('VideoProcessingService (integration)', () => {
  let moduleRef: TestingModule;
  let service: VideoProcessingService;
  let storage: StorageService;
  let videos: Repository<Video>;
  let dataSource: DataSource;
  let owner: Owner;
  let dir: string;
  let clip: Buffer;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        TypeOrmModule.forRoot(
          createTestDataSource(VIDEO_TEST_ENTITIES).options,
        ),
        TypeOrmModule.forFeature([Video]),
        StorageModule,
      ],
      providers: [MediaProbeService, VideoProcessingService],
    }).compile();
    await moduleRef.init();
    service = moduleRef.get(VideoProcessingService);
    storage = moduleRef.get(StorageService);
    dataSource = moduleRef.get(DataSource);
    videos = dataSource.getRepository(Video);

    dir = await createTempDir();
    await generateTestVideo(join(dir, 'clip.mp4'), { seconds: 2 });
    clip = await readFile(join(dir, 'clip.mp4'));
  });

  afterAll(async () => {
    await removeTempDir(dir);
    await moduleRef.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    owner = await createOwner(dataSource);
  });

  // A video whose upload was completed: object in storage, status set.
  async function uploadedVideo(
    body: Buffer,
    status = VideoStatus.PROCESSING,
  ): Promise<Video> {
    const id = randomUUID();
    const storageKey = `videos/${id}/original.mp4`;
    await storage.putObject(storageKey, body, 'video/mp4');
    return videos.save({
      id,
      public_id: generatePublicId(),
      channel_id: owner.channel.id,
      title: 'Clip',
      status,
      original_filename: 'clip.mp4',
      content_type: 'video/mp4',
      size_bytes: body.length,
      storage_key: storageKey,
      upload_id: null,
    });
  }

  it('should mark an uploaded video ready with duration, metadata and thumbnail', async () => {
    const video = await uploadedVideo(clip);

    await service.process(video.id);

    const row = await videos.findOneByOrFail({ id: video.id });
    expect(row.status).toBe(VideoStatus.READY);
    expect(row.duration_seconds).toBeCloseTo(2, 0);
    expect(row.metadata).toMatchObject({
      width: 320,
      height: 240,
      video_codec: 'h264',
    });
    expect(row.thumbnail_key).toBe(`videos/${video.id}/thumbnail.jpg`);
    const thumb = await storage.headObject(row.thumbnail_key!);
    expect(thumb?.contentType).toBe('image/jpeg');
    const url = await storage.signGetObject(row.thumbnail_key!, {
      audience: 'internal',
      expiresIn: 60,
    });
    const bytes = Buffer.from(await (await fetch(url)).arrayBuffer());
    expect(bytes.subarray(0, 2)).toEqual(JPEG_MAGIC);
  });

  it('should reject a non-video file and leave the video for markFailed', async () => {
    const video = await uploadedVideo(Buffer.from('not a video'));

    await expect(service.process(video.id)).rejects.toThrow(InvalidMediaError);
    expect((await videos.findOneByOrFail({ id: video.id })).status).toBe(
      VideoStatus.PROCESSING,
    );

    await service.markFailed(video.id, VideoErrorCode.INVALID_MEDIA);

    const row = await videos.findOneByOrFail({ id: video.id });
    expect(row.status).toBe(VideoStatus.ERROR);
    expect(row.error_code).toBe(VideoErrorCode.INVALID_MEDIA);
    expect(await storage.headObject(row.storage_key)).not.toBeNull();
  });

  it('should process again a video in error when its job is retried', async () => {
    const video = await uploadedVideo(clip, VideoStatus.ERROR);
    await videos.update(
      { id: video.id },
      { error_code: VideoErrorCode.PROCESSING_FAILED },
    );

    await service.process(video.id);

    const row = await videos.findOneByOrFail({ id: video.id });
    expect(row.status).toBe(VideoStatus.READY);
    expect(row.error_code).toBeNull();
  });

  it('should leave a ready video untouched', async () => {
    const video = await uploadedVideo(clip, VideoStatus.READY);
    const probe = jest.spyOn(moduleRef.get(MediaProbeService), 'probe');

    await service.process(video.id);

    expect(probe).not.toHaveBeenCalled();
    expect((await videos.findOneByOrFail({ id: video.id })).status).toBe(
      VideoStatus.READY,
    );
    probe.mockRestore();
  });

  it('should not mark a ready video as failed', async () => {
    const video = await uploadedVideo(clip, VideoStatus.READY);

    await service.markFailed(video.id, VideoErrorCode.PROCESSING_FAILED);

    expect((await videos.findOneByOrFail({ id: video.id })).status).toBe(
      VideoStatus.READY,
    );
  });
});
