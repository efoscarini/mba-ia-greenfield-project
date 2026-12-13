import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { type Job, UnrecoverableError } from 'bullmq';
import { VideoErrorCode } from '../videos/entities/video.entity';
import { InvalidMediaError } from './media-probe.errors';
import {
  type ProcessVideoJobData,
  VIDEO_PROCESSING_QUEUE,
} from './video-processing.contract';
import { VideoProcessingService } from './video-processing.service';

const INVALID_MEDIA_PREFIX = 'INVALID_MEDIA: ';

@Processor(VIDEO_PROCESSING_QUEUE)
export class VideoProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessor.name);

  constructor(private readonly processing: VideoProcessingService) {
    super();
  }

  async process(job: Job<ProcessVideoJobData>): Promise<void> {
    try {
      await this.processing.process(job.data.videoId);
    } catch (err) {
      if (err instanceof InvalidMediaError) {
        // Retrying cannot fix the file: skip the remaining attempts.
        throw new UnrecoverableError(INVALID_MEDIA_PREFIX + err.message);
      }
      throw err;
    }
  }

  // Emitted for every failed attempt; only the final one changes the video.
  @OnWorkerEvent('failed')
  async onFailed(
    job: Job<ProcessVideoJobData> | undefined,
    err: Error,
  ): Promise<void> {
    if (!job) return;
    const errorCode = finalErrorCode(job, err);
    this.logger.warn(
      `Video ${job.data.videoId} attempt ${job.attemptsMade} failed: ${err.message}`,
    );
    if (!errorCode) return;
    try {
      await this.processing.markFailed(job.data.videoId, errorCode);
    } catch (markErr) {
      // Event handler: rethrowing would only crash the worker.
      this.logger.error(
        `Could not mark video ${job.data.videoId} as failed`,
        markErr instanceof Error ? markErr.stack : String(markErr),
      );
    }
  }
}

export function finalErrorCode(
  job: Pick<Job, 'attemptsMade' | 'opts'>,
  err: Error,
): VideoErrorCode | null {
  const unrecoverable = err.name === UnrecoverableError.name;
  if (unrecoverable && err.message.startsWith(INVALID_MEDIA_PREFIX)) {
    return VideoErrorCode.INVALID_MEDIA;
  }
  // attemptsMade already counts the attempt that just failed.
  if (unrecoverable || job.attemptsMade >= (job.opts.attempts ?? 1)) {
    return VideoErrorCode.PROCESSING_FAILED;
  }
  return null;
}
