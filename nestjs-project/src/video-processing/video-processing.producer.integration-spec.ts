import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import { randomUUID } from 'crypto';
import queueConfig from '../config/queue.config';
import { QueueModule } from '../queue/queue.module';
import { VIDEO_PROCESSING_QUEUE } from './video-processing.contract';
import { VideoProcessingProducer } from './video-processing.producer';
import { VideoProcessingQueueModule } from './video-processing-queue.module';

describe('VideoProcessingProducer (integration)', () => {
  let moduleRef: TestingModule;
  let producer: VideoProcessingProducer;
  let queue: Queue;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [queueConfig] }),
        QueueModule,
        VideoProcessingQueueModule,
      ],
    }).compile();
    await moduleRef.init();
    producer = moduleRef.get(VideoProcessingProducer);
    queue = moduleRef.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await moduleRef.close();
  });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
  });

  it('should use the test prefix', () => {
    expect(queue.opts.prefix).toBe('streamtube-test');
  });

  it('should add a job keyed by the video id with retries', async () => {
    const videoId = randomUUID();

    await producer.enqueue(videoId);

    const job = await queue.getJob(videoId);
    expect(job).toBeDefined();
    expect(job!.name).toBe('process-video');
    expect(job!.data).toEqual({ videoId });
    expect(job!.opts.attempts).toBe(3);
    expect(job!.opts.backoff).toEqual({ type: 'exponential', delay: 5000 });
    expect(await job!.getState()).toBe('waiting');
  });

  it('should not add a second job for the same video', async () => {
    const videoId = randomUUID();

    await producer.enqueue(videoId);
    await producer.enqueue(videoId);

    const counts = await queue.getJobCounts('waiting');
    expect(counts.waiting).toBe(1);
  });
});
