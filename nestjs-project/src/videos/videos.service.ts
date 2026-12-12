import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { QueryFailedError, Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from './entities/video.entity';
import {
  ChannelNotFoundException,
  InvalidPartNumberException,
  VideoAccessDeniedException,
  VideoNotDraftException,
  VideoNotFoundException,
} from './exceptions/video.exceptions';
import { generatePublicId, isValidPublicId } from './public-id';
import {
  PART_URL_EXPIRES_SECONDS,
  UPLOAD_PART_SIZE_BYTES,
  originalKey,
  partCount,
} from './upload-plan';

const PG_UNIQUE_VIOLATION = '23505';
const PUBLIC_ID_MAX_ATTEMPTS = 5;

export interface StartUploadInput {
  title: string;
  filename: string;
  contentType: string;
  size: number;
}

export interface PartUrl {
  partNumber: number;
  url: string;
}

export interface SignedPartUrls {
  urls: PartUrl[];
  expiresAt: Date;
}

export interface UploadState {
  partSize: number;
  partCount: number;
  uploadedParts: { partNumber: number; size: number }[];
}

function isPublicIdCollision(err: unknown): boolean {
  if (!(err instanceof QueryFailedError)) return false;
  const e = err as QueryFailedError & { code?: string; detail?: string };
  return e.code === PG_UNIQUE_VIOLATION && !!e.detail?.includes('public_id');
}

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly channelsService: ChannelsService,
    private readonly storage: StorageService,
  ) {}

  // Pre-registers the video as a draft and opens the multipart upload; the
  // file itself goes from the client straight to storage.
  async startUpload(userId: string, input: StartUploadInput): Promise<Video> {
    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) throw new ChannelNotFoundException();

    const id = randomUUID();
    const storageKey = originalKey(id, input.filename);
    const uploadId = await this.storage.createMultipartUpload(
      storageKey,
      input.contentType,
    );

    try {
      return await this.insertDraft({
        id,
        channel_id: channel.id,
        title: input.title,
        original_filename: input.filename,
        content_type: input.contentType,
        size_bytes: input.size,
        storage_key: storageKey,
        upload_id: uploadId,
      });
    } catch (err) {
      await this.storage.abortMultipartUpload(storageKey, uploadId);
      throw err;
    }
  }

  async signPartUrls(
    userId: string,
    publicId: string,
    partNumbers: number[],
  ): Promise<SignedPartUrls> {
    const video = await this.findOwnedDraft(userId, publicId);
    const total = partCount(video.size_bytes);
    if (partNumbers.some((n) => n < 1 || n > total)) {
      throw new InvalidPartNumberException();
    }

    const expiresAt = new Date(Date.now() + PART_URL_EXPIRES_SECONDS * 1000);
    const urls = await Promise.all(
      partNumbers.map(async (partNumber) => ({
        partNumber,
        url: await this.storage.signUploadPart(
          video.storage_key,
          video.upload_id!,
          partNumber,
          PART_URL_EXPIRES_SECONDS,
        ),
      })),
    );
    return { urls, expiresAt };
  }

  async getUploadState(userId: string, publicId: string): Promise<UploadState> {
    const video = await this.findOwnedDraft(userId, publicId);
    const parts = await this.storage.listUploadedParts(
      video.storage_key,
      video.upload_id!,
    );
    return {
      partSize: UPLOAD_PART_SIZE_BYTES,
      partCount: partCount(video.size_bytes),
      uploadedParts: parts.map((p) => ({
        partNumber: p.partNumber,
        size: p.size,
      })),
    };
  }

  private async insertDraft(fields: Partial<Video>): Promise<Video> {
    for (let attempt = 1; ; attempt++) {
      const video = this.videoRepository.create({
        ...fields,
        public_id: generatePublicId(),
        status: VideoStatus.DRAFT,
      });
      try {
        await this.videoRepository.insert(video);
        return video;
      } catch (err) {
        if (!isPublicIdCollision(err) || attempt >= PUBLIC_ID_MAX_ATTEMPTS) {
          throw err;
        }
      }
    }
  }

  private async findOwned(userId: string, publicId: string): Promise<Video> {
    if (!isValidPublicId(publicId)) throw new VideoNotFoundException();
    const video = await this.videoRepository.findOneBy({ public_id: publicId });
    if (!video) throw new VideoNotFoundException();

    const channel = await this.channelsService.findByUserId(userId);
    if (!channel || channel.id !== video.channel_id) {
      throw new VideoAccessDeniedException();
    }
    return video;
  }

  private async findOwnedDraft(
    userId: string,
    publicId: string,
  ): Promise<Video> {
    const video = await this.findOwned(userId, publicId);
    if (video.status !== VideoStatus.DRAFT || !video.upload_id) {
      throw new VideoNotDraftException();
    }
    return video;
  }
}
