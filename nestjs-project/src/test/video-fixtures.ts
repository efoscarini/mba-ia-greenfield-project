import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { ChannelsModule } from '../channels/channels.module';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import { QueueModule } from '../queue/queue.module';
import { StorageModule } from '../storage/storage.module';
import { User } from '../users/entities/user.entity';
import { VideoProcessingQueueModule } from '../video-processing/video-processing-queue.module';
import { Video } from '../videos/entities/video.entity';
import { VideosService } from '../videos/videos.service';
import { createTestDataSource } from './create-test-data-source';

export const VIDEO_TEST_ENTITIES = [
  User,
  Channel,
  RefreshToken,
  VerificationToken,
  Video,
];

export interface Owner {
  user: User;
  channel: Channel;
}

// A user with the channel Phase 02 creates at registration.
export async function createOwner(dataSource: DataSource): Promise<Owner> {
  const suffix = randomUUID().slice(0, 8);
  const user = await dataSource.getRepository(User).save({
    email: `owner_${suffix}@example.com`,
    password: 'hashed',
  });
  const channel = await dataSource.getRepository(Channel).save({
    name: `owner_${suffix}`,
    nickname: `owner_${suffix}`,
    user_id: user.id,
  });
  return { user, channel };
}

export async function putToSignedUrl(url: string, body: Buffer): Promise<void> {
  const res = await fetch(url, { method: 'PUT', body: new Uint8Array(body) });
  if (res.status !== 200) {
    throw new Error(
      `Part upload failed with ${res.status}: ${await res.text()}`,
    );
  }
}

// VideosService with real DB, storage and queue (test bucket and prefix).
export async function createVideosTestModule(): Promise<TestingModule> {
  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        load: [storageConfig, queueConfig],
      }),
      TypeOrmModule.forRoot(createTestDataSource(VIDEO_TEST_ENTITIES).options),
      TypeOrmModule.forFeature([Video]),
      ChannelsModule,
      StorageModule,
      QueueModule,
      VideoProcessingQueueModule,
    ],
    providers: [VideosService],
  }).compile();
  await moduleRef.init();
  return moduleRef;
}
