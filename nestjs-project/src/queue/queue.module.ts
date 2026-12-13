import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import queueConfig from '../config/queue.config';

// Shared BullMQ connection for the API (producer) and the worker (consumer).
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [queueConfig.KEY],
      useFactory: (queue: ConfigType<typeof queueConfig>) => ({
        connection: { host: queue.redisHost, port: queue.redisPort },
        prefix: queue.prefix,
      }),
    }),
  ],
})
export class QueueModule {}
