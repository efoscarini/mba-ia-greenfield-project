import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import * as argon2 from 'argon2';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../../src/app.module';
import { ChannelsService } from '../../src/channels/channels.service';
import { DomainExceptionFilter } from '../../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../../src/common/filters/validation-exception.filter';
import { User } from '../../src/users/entities/user.entity';

// Reproduces main.ts: Test.createTestingModule does not run it.
export async function createVideosApp(): Promise<INestApplication<App>> {
  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = moduleFixture.createNestApplication<INestApplication<App>>();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(
    new DomainExceptionFilter(),
    new ValidationExceptionFilter(),
  );
  await app.init();
  return app;
}

export function clearThrottling(app: INestApplication): void {
  app.get<ThrottlerStorageService>(ThrottlerStorage).storage.clear();
}

// A confirmed user with its channel, logged in through POST /auth/login.
export async function loginNewUser(
  app: INestApplication<App>,
): Promise<{ token: string; userId: string }> {
  const email = `uploader_${randomUUID().slice(0, 8)}@example.com`;
  const password = 'password123';
  const user = await app
    .get(DataSource)
    .getRepository(User)
    .save({
      email,
      password: await argon2.hash(password),
      is_confirmed: true,
    });
  await app.get(ChannelsService).createChannel(user.id, email);

  const res = await request(app.getHttpServer())
    .post('/auth/login')
    .send({ email, password })
    .expect(200);
  return {
    token: (res.body as { access_token: string }).access_token,
    userId: user.id,
  };
}

export async function putToUrl(url: string, body: Buffer): Promise<number> {
  const res = await fetch(url, { method: 'PUT', body: new Uint8Array(body) });
  await res.arrayBuffer();
  return res.status;
}
