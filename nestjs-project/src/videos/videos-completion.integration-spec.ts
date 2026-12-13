import { getQueueToken } from '@nestjs/bullmq';
import { TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { StorageService } from '../storage/storage.service';
import { cleanAllTables } from '../test/create-test-data-source';
import {
  Owner,
  createOwner,
  createVideosTestModule,
  putToSignedUrl,
} from '../test/video-fixtures';
import { VIDEO_PROCESSING_QUEUE } from '../video-processing/video-processing.contract';
import { Video, VideoStatus } from './entities/video.entity';
import {
  UploadIncompleteException,
  VideoAccessDeniedException,
  VideoNotDraftException,
} from './exceptions/video.exceptions';
import { VideosService } from './videos.service';

const SIZE = 2048;

describe('VideosService — upload completion (integration)', () => {
  let moduleRef: TestingModule;
  let service: VideosService;
  let storage: StorageService;
  let queue: Queue;
  let videos: Repository<Video>;
  let dataSource: DataSource;
  let owner: Owner;

  beforeAll(async () => {
    moduleRef = await createVideosTestModule();
    service = moduleRef.get(VideosService);
    storage = moduleRef.get(StorageService);
    queue = moduleRef.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    dataSource = moduleRef.get(DataSource);
    videos = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await moduleRef.close();
  });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
    await cleanAllTables(dataSource);
    owner = await createOwner(dataSource);
  });

  async function startDraft(): Promise<Video> {
    return service.startUpload(owner.user.id, {
      title: 'Clip',
      filename: 'clip.mp4',
      contentType: 'video/mp4',
      size: SIZE,
    });
  }

  async function uploadAll(video: Video): Promise<void> {
    const { urls } = await service.signPartUrls(
      owner.user.id,
      video.public_id,
      [1],
    );
    await putToSignedUrl(urls[0].url, Buffer.alloc(SIZE, 3));
  }

  async function waitingJobIds(): Promise<string[]> {
    const jobs = await queue.getJobs(['waiting']);
    return jobs.map((j) => j.id!);
  }

  it('should move an uploaded video to processing and publish one job', async () => {
    const video = await startDraft();
    await uploadAll(video);

    const result = await service.completeUpload(owner.user.id, video.public_id);

    expect(result.status).toBe(VideoStatus.PROCESSING);
    const row = await videos.findOneByOrFail({ id: video.id });
    expect(row.status).toBe(VideoStatus.PROCESSING);
    expect(row.upload_id).toBeNull();
    expect((await storage.headObject(row.storage_key))?.size).toBe(SIZE);
    expect(await waitingJobIds()).toEqual([video.id]);
  });

  it('should answer a repeated completion the same way with still one job', async () => {
    const video = await startDraft();
    await uploadAll(video);

    const first = await service.completeUpload(owner.user.id, video.public_id);
    const second = await service.completeUpload(owner.user.id, video.public_id);

    expect(first.status).toBe(VideoStatus.PROCESSING);
    expect(second.status).toBe(VideoStatus.PROCESSING);
    expect(await waitingJobIds()).toEqual([video.id]);
  });

  it('should refuse an upload with a missing part and keep it open', async () => {
    const video = await startDraft();

    await expect(
      service.completeUpload(owner.user.id, video.public_id),
    ).rejects.toThrow(UploadIncompleteException);

    const row = await videos.findOneByOrFail({ id: video.id });
    expect(row.status).toBe(VideoStatus.DRAFT);
    await expect(
      storage.listUploadedParts(row.storage_key, row.upload_id!),
    ).resolves.toEqual([]);
    expect(await waitingJobIds()).toEqual([]);
  });

  it('should refuse an upload whose size differs from the declared one', async () => {
    const video = await startDraft();
    const { urls } = await service.signPartUrls(
      owner.user.id,
      video.public_id,
      [1],
    );
    await putToSignedUrl(urls[0].url, Buffer.alloc(SIZE - 1));

    await expect(
      service.completeUpload(owner.user.id, video.public_id),
    ).rejects.toThrow(UploadIncompleteException);
  });

  it('should proceed when storage already completed the upload', async () => {
    const video = await startDraft();
    await uploadAll(video);
    const parts = await storage.listUploadedParts(
      video.storage_key,
      video.upload_id!,
    );
    await storage.completeMultipartUpload(
      video.storage_key,
      video.upload_id!,
      parts,
    );

    const result = await service.completeUpload(owner.user.id, video.public_id);

    expect(result.status).toBe(VideoStatus.PROCESSING);
    expect(await waitingJobIds()).toEqual([video.id]);
  });

  it('should refuse a video that is already ready', async () => {
    const video = await startDraft();
    await videos.update({ id: video.id }, { status: VideoStatus.READY });

    await expect(
      service.completeUpload(owner.user.id, video.public_id),
    ).rejects.toThrow(VideoNotDraftException);
  });

  it('should show the status to the owner only', async () => {
    const video = await startDraft();
    const other = await createOwner(dataSource);

    const status = await service.getStatus(owner.user.id, video.public_id);

    expect(status.status).toBe(VideoStatus.DRAFT);
    expect(status.error_code).toBeNull();
    await expect(
      service.getStatus(other.user.id, video.public_id),
    ).rejects.toThrow(VideoAccessDeniedException);
  });
});
