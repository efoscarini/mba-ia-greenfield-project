import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';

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
  const res = await fetch(url, { method: 'PUT', body });
  if (res.status !== 200) {
    throw new Error(`Part upload failed with ${res.status}: ${await res.text()}`);
  }
}
