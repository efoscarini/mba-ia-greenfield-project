import { randomUUID } from 'crypto';
import { DataSource, QueryFailedError, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { generatePublicId } from '../public-id';
import { Video, VideoStatus } from './video.entity';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let channel: Channel;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource.getRepository(User).save({
      email: `video_owner_${randomUUID()}@example.com`,
      password: 'hashed',
    });
    channel = await dataSource.getRepository(Channel).save({
      name: 'owner',
      nickname: `owner_${user.id.slice(0, 8)}`,
      user_id: user.id,
    });
  });

  function buildVideo(overrides: Partial<Video> = {}): Partial<Video> {
    const id = randomUUID();
    return {
      id,
      public_id: generatePublicId(),
      channel_id: channel.id,
      title: 'My clip',
      original_filename: 'clip.mp4',
      content_type: 'video/mp4',
      size_bytes: 10 * 1024 ** 3,
      storage_key: `videos/${id}/original.mp4`,
      upload_id: 'upload-1',
      ...overrides,
    };
  }

  it('should default to draft with processing fields empty', async () => {
    const saved = await videoRepository.save(buildVideo());

    const found = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(found.status).toBe(VideoStatus.DRAFT);
    expect(found.thumbnail_key).toBeNull();
    expect(found.duration_seconds).toBeNull();
    expect(found.metadata).toBeNull();
    expect(found.error_code).toBeNull();
    expect(found.size_bytes).toBe(10 * 1024 ** 3);
  });

  it('should read duration and metadata back as numbers and JSON', async () => {
    const saved = await videoRepository.save(
      buildVideo({
        status: VideoStatus.READY,
        duration_seconds: 3.04,
        metadata: {
          format: 'mov,mp4,m4a,3gp,3g2,mj2',
          width: 320,
          height: 240,
          video_codec: 'h264',
          audio_codec: null,
          frame_rate: 25,
          bit_rate: 12345,
        },
      }),
    );

    const found = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(found.duration_seconds).toBe(3.04);
    expect(found.metadata?.width).toBe(320);
  });

  it('should reject a duplicate public_id', async () => {
    const first = await videoRepository.save(buildVideo());

    await expect(
      videoRepository.insert(buildVideo({ public_id: first.public_id })),
    ).rejects.toThrow(QueryFailedError);
  });

  it('should reject a channel that does not exist', async () => {
    await expect(
      videoRepository.insert(buildVideo({ channel_id: randomUUID() })),
    ).rejects.toThrow(QueryFailedError);
  });

  it('should reject a status outside the enum', async () => {
    await expect(
      videoRepository.insert(
        buildVideo({ status: 'published' as VideoStatus }),
      ),
    ).rejects.toThrow(QueryFailedError);
  });

  it('should be deleted with its channel', async () => {
    const saved = await videoRepository.save(buildVideo());

    await dataSource.getRepository(Channel).delete({ id: channel.id });

    expect(await videoRepository.findOneBy({ id: saved.id })).toBeNull();
  });
});
