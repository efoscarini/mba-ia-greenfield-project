import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { VIDEO_PROCESSING_QUEUE } from './video-processing/video-processing.contract';
import { WorkerModule } from './video-processing/worker.module';

// Entry point of the video worker container: consumes the processing queue.
async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.enableShutdownHooks();
  new Logger('Worker').log(`Consuming queue "${VIDEO_PROCESSING_QUEUE}"`);
}
void bootstrap();
