import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { StorageService } from '../storage/storage.service';
import {
  Video,
  VideoErrorCode,
  VideoStatus,
} from '../videos/entities/video.entity';
import {
  READ_URL_EXPIRES_SECONDS,
  THUMBNAIL_CONTENT_TYPE,
  thumbnailKey,
} from '../videos/upload-plan';
import { MediaProbeService } from './media-probe.service';
import { thumbnailTime } from './media-probe.parse';

@Injectable()
export class VideoProcessingService {
  private readonly logger = new Logger(VideoProcessingService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storage: StorageService,
    private readonly mediaProbe: MediaProbeService,
  ) {}

  // Extracts duration/metadata and the thumbnail, then marks the video
  // ready. Safe to run more than once (at-least-once delivery).
  async process(videoId: string): Promise<void> {
    const video = await this.videoRepository.findOneBy({ id: videoId });
    if (!video) {
      this.logger.warn(`Video ${videoId} no longer exists; skipping`);
      return;
    }
    if (video.status === VideoStatus.ERROR) {
      // A failed job retried from the queue by an operator.
      await this.videoRepository.update(
        { id: video.id, status: VideoStatus.ERROR },
        { status: VideoStatus.PROCESSING, error_code: null },
      );
    } else if (video.status !== VideoStatus.PROCESSING) {
      this.logger.warn(`Video ${videoId} is ${video.status}; skipping`);
      return;
    }

    const url = await this.storage.signGetObject(video.storage_key, {
      audience: 'internal',
      expiresIn: READ_URL_EXPIRES_SECONDS,
    });
    const { durationSeconds, metadata } = await this.mediaProbe.probe(url);
    const jpeg = await this.mediaProbe.extractThumbnail(
      url,
      thumbnailTime(durationSeconds),
    );
    const thumbKey = thumbnailKey(video.id);
    await this.storage.putObject(thumbKey, jpeg, THUMBNAIL_CONTENT_TYPE);

    await this.videoRepository.update(
      { id: video.id, status: VideoStatus.PROCESSING },
      {
        status: VideoStatus.READY,
        duration_seconds: durationSeconds,
        metadata,
        thumbnail_key: thumbKey,
        error_code: null,
      },
    );
  }

  // Final failure: the original file stays in storage so the job can be
  // retried from the queue.
  async markFailed(videoId: string, errorCode: VideoErrorCode): Promise<void> {
    await this.videoRepository.update(
      { id: videoId, status: VideoStatus.PROCESSING },
      { status: VideoStatus.ERROR, error_code: errorCode },
    );
  }
}
