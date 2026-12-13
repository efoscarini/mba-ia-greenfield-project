import { Test } from '@nestjs/testing';
import { type Job, UnrecoverableError } from 'bullmq';
import { VideoErrorCode } from '../videos/entities/video.entity';
import { InvalidMediaError } from './media-probe.errors';
import type { ProcessVideoJobData } from './video-processing.contract';
import { VideoProcessingService } from './video-processing.service';
import { VideoProcessor, finalErrorCode } from './video.processor';

function job(attemptsMade: number): Job<ProcessVideoJobData> {
  return {
    data: { videoId: 'video-1' },
    attemptsMade,
    opts: { attempts: 3 },
  } as Job<ProcessVideoJobData>;
}

describe('VideoProcessor', () => {
  let processor: VideoProcessor;
  const processing = { process: jest.fn(), markFailed: jest.fn() };

  beforeEach(async () => {
    jest.resetAllMocks();
    const moduleRef = await Test.createTestingModule({
      providers: [
        VideoProcessor,
        { provide: VideoProcessingService, useValue: processing },
      ],
    }).compile();
    processor = moduleRef.get(VideoProcessor);
  });

  describe('process', () => {
    it('should process the video of the job', async () => {
      await processor.process(job(0));

      expect(processing.process).toHaveBeenCalledWith('video-1');
    });

    it('should turn invalid media into an unrecoverable error', async () => {
      processing.process.mockRejectedValue(new InvalidMediaError('bad'));

      await expect(processor.process(job(0))).rejects.toBeInstanceOf(
        UnrecoverableError,
      );
    });

    it('should rethrow other errors so the job is retried', async () => {
      const failure = new Error('storage down');
      processing.process.mockRejectedValue(failure);

      await expect(processor.process(job(0))).rejects.toBe(failure);
    });
  });

  describe('onFailed', () => {
    it('should mark INVALID_MEDIA after an unrecoverable invalid media error', async () => {
      processing.process.mockRejectedValue(new InvalidMediaError('bad'));
      const unrecoverable = (await processor
        .process(job(0))
        .catch((e: unknown) => e)) as Error;

      await processor.onFailed(job(1), unrecoverable);

      expect(processing.markFailed).toHaveBeenCalledWith(
        'video-1',
        VideoErrorCode.INVALID_MEDIA,
      );
    });

    it('should mark PROCESSING_FAILED only on the last attempt', async () => {
      await processor.onFailed(job(2), new Error('boom'));
      expect(processing.markFailed).not.toHaveBeenCalled();

      await processor.onFailed(job(3), new Error('boom'));
      expect(processing.markFailed).toHaveBeenCalledWith(
        'video-1',
        VideoErrorCode.PROCESSING_FAILED,
      );
    });

    it('should log instead of throwing when marking fails', async () => {
      processing.markFailed.mockRejectedValue(new Error('db down'));

      await expect(
        processor.onFailed(job(3), new Error('boom')),
      ).resolves.toBeUndefined();
    });
  });

  describe('finalErrorCode', () => {
    it('should treat any other unrecoverable error as PROCESSING_FAILED', () => {
      expect(
        finalErrorCode(
          job(1),
          new UnrecoverableError('job stalled more than allowable limit'),
        ),
      ).toBe(VideoErrorCode.PROCESSING_FAILED);
    });
  });
});
