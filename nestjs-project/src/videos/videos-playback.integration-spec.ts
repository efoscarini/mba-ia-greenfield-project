import { TestingModule } from '@nestjs/testing';
import { DataSource, Repository } from 'typeorm';
import { StorageService } from '../storage/storage.service';
import { cleanAllTables } from '../test/create-test-data-source';
import {
  Owner,
  createOwner,
  createVideosTestModule,
} from '../test/video-fixtures';
import { Video, VideoStatus } from './entities/video.entity';
import {
  VideoNotFoundException,
  VideoNotReadyException,
} from './exceptions/video.exceptions';
import { VideosService } from './videos.service';

describe('VideosService — playback (integration)', () => {
  let moduleRef: TestingModule;
  let service: VideosService;
  let storage: StorageService;
  let videos: Repository<Video>;
  let dataSource: DataSource;
  let owner: Owner;
  const content = Buffer.from('fake video bytes for signed reads');

  beforeAll(async () => {
    moduleRef = await createVideosTestModule();
    service = moduleRef.get(VideosService);
    storage = moduleRef.get(StorageService);
    dataSource = moduleRef.get(DataSource);
    videos = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await moduleRef.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    owner = await createOwner(dataSource);
  });

  async function readyVideo(filename = 'Férias 2026.mp4'): Promise<Video> {
    const video = await service.startUpload(owner.user.id, {
      title: 'Clip',
      filename,
      contentType: 'video/mp4',
      size: content.length,
    });
    await storage.abortMultipartUpload(video.storage_key, video.upload_id!);
    await storage.putObject(video.storage_key, content, 'video/mp4');
    await storage.putObject(
      `videos/${video.id}/thumbnail.jpg`,
      Buffer.from([0xff, 0xd8, 0xff]),
      'image/jpeg',
    );
    await videos.update(
      { id: video.id },
      {
        status: VideoStatus.READY,
        upload_id: null,
        thumbnail_key: `videos/${video.id}/thumbnail.jpg`,
        duration_seconds: 1,
      },
    );
    return videos.findOneByOrFail({ id: video.id });
  }

  it('should sign a stream URL for the original file', async () => {
    const video = await readyVideo();

    const res = await fetch(await service.getStreamUrl(video.public_id));

    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(content);
  });

  it('should sign a download URL served as an attachment with the original name', async () => {
    const video = await readyVideo();

    const res = await fetch(await service.getDownloadUrl(video.public_id));

    expect(res.headers.get('content-disposition')).toBe(
      `attachment; filename="F_rias 2026.mp4"; filename*=UTF-8''F%C3%A9rias%202026.mp4`,
    );
  });

  it('should sign a thumbnail URL for the JPEG', async () => {
    const video = await readyVideo();

    const res = await fetch(await service.getThumbnailUrl(video.public_id));

    expect(res.headers.get('content-type')).toBe('image/jpeg');
  });

  it('should refuse a video that is not ready', async () => {
    const draft = await service.startUpload(owner.user.id, {
      title: 'Draft',
      filename: 'draft.mp4',
      contentType: 'video/mp4',
      size: 10,
    });

    await expect(service.getStreamUrl(draft.public_id)).rejects.toThrow(
      VideoNotReadyException,
    );
    await expect(service.getPublicVideo(draft.public_id)).rejects.toThrow(
      VideoNotReadyException,
    );
  });

  it('should answer not found for an unknown id', async () => {
    await expect(service.getDownloadUrl('AAAAAAAAAAA')).rejects.toThrow(
      VideoNotFoundException,
    );
  });
});
