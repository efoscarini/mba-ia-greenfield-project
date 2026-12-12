import { ApiProperty } from '@nestjs/swagger';
import {
  VideoErrorCode,
  VideoStatus,
  type Video,
  type VideoMetadata,
} from '../entities/video.entity';
import type { SignedPartUrls, UploadState } from '../videos.service';
import { UPLOAD_PART_SIZE_BYTES, partCount } from '../upload-plan';

export class UploadPlanDto {
  /** Bytes per part (64 MiB); every part but the last has this size. */
  part_size: number;
  /** Number of parts the file is split into. */
  part_count: number;
}

export class StartUploadResponseDto {
  public_id: string;
  title: string;
  @ApiProperty({ enum: [VideoStatus.DRAFT] })
  status: VideoStatus;
  upload: UploadPlanDto;

  static from(video: Video): StartUploadResponseDto {
    return {
      public_id: video.public_id,
      title: video.title,
      status: video.status,
      upload: {
        part_size: UPLOAD_PART_SIZE_BYTES,
        part_count: partCount(video.size_bytes),
      },
    };
  }
}

export class PartUrlDto {
  part_number: number;
  /** Signed URL to `PUT` the part's bytes to. */
  url: string;
}

export class PartUrlsResponseDto {
  urls: PartUrlDto[];
  /** When the URLs stop working (ISO-8601). */
  expires_at: string;

  static from(signed: SignedPartUrls): PartUrlsResponseDto {
    return {
      urls: signed.urls.map((u) => ({ part_number: u.partNumber, url: u.url })),
      expires_at: signed.expiresAt.toISOString(),
    };
  }
}

export class UploadedPartDto {
  part_number: number;
  size: number;
}

export class UploadStateResponseDto {
  part_size: number;
  part_count: number;
  uploaded_parts: UploadedPartDto[];

  static from(state: UploadState): UploadStateResponseDto {
    return {
      part_size: state.partSize,
      part_count: state.partCount,
      uploaded_parts: state.uploadedParts.map((p) => ({
        part_number: p.partNumber,
        size: p.size,
      })),
    };
  }
}

export class CompleteUploadResponseDto {
  public_id: string;
  @ApiProperty({ enum: [VideoStatus.PROCESSING] })
  status: VideoStatus;

  static from(video: Video): CompleteUploadResponseDto {
    return { public_id: video.public_id, status: video.status };
  }
}

export class VideoStatusResponseDto {
  public_id: string;
  title: string;
  @ApiProperty({ enum: VideoStatus })
  status: VideoStatus;
  @ApiProperty({ enum: VideoErrorCode, nullable: true })
  error_code: VideoErrorCode | null;
  @ApiProperty({ type: Number, nullable: true })
  duration_seconds: number | null;
  created_at: string;
  updated_at: string;

  static from(video: Video): VideoStatusResponseDto {
    return {
      public_id: video.public_id,
      title: video.title,
      status: video.status,
      error_code: video.error_code,
      duration_seconds: video.duration_seconds,
      created_at: video.created_at.toISOString(),
      updated_at: video.updated_at.toISOString(),
    };
  }
}

export class VideoMetadataDto implements VideoMetadata {
  /** Container format reported by ffprobe. */
  format: string;
  width: number;
  height: number;
  video_codec: string;
  @ApiProperty({ type: String, nullable: true })
  audio_codec: string | null;
  @ApiProperty({ type: Number, nullable: true })
  frame_rate: number | null;
  @ApiProperty({ type: Number, nullable: true })
  bit_rate: number | null;
}

export class VideoResponseDto {
  public_id: string;
  title: string;
  channel_id: string;
  duration_seconds: number;
  metadata: VideoMetadataDto;
  created_at: string;

  static from(video: Video): VideoResponseDto {
    return {
      public_id: video.public_id,
      title: video.title,
      channel_id: video.channel_id,
      duration_seconds: video.duration_seconds ?? 0,
      metadata: video.metadata!,
      created_at: video.created_at.toISOString(),
    };
  }
}
