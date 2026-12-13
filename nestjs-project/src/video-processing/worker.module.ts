import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Channel } from '../channels/entities/channel.entity';
import { configModuleOptions } from '../config/config-module.options';
import { TypeOrmRootModule } from '../database/typeorm-root.module';
import { QueueModule } from '../queue/queue.module';
import { StorageModule } from '../storage/storage.module';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import { MediaProbeService } from './media-probe.service';
import { VideoProcessingQueueModule } from './video-processing-queue.module';
import { VideoProcessingService } from './video-processing.service';
import { VideoProcessor } from './video.processor';

// Root module of the video worker process: no HTTP, only the queue consumer.
@Module({
  imports: [
    ConfigModule.forRoot(configModuleOptions),
    TypeOrmRootModule,
    // Channel and User are listed because Video's relation reaches them.
    TypeOrmModule.forFeature([Video, Channel, User]),
    StorageModule,
    QueueModule,
    VideoProcessingQueueModule,
  ],
  providers: [MediaProbeService, VideoProcessingService, VideoProcessor],
})
export class WorkerModule {}
