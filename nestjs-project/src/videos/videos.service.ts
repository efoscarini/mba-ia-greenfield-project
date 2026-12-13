import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { QueryFailedError, Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import { MultipartUploadNotFoundError } from '../storage/storage.errors';
import { StorageService, type UploadedPart } from '../storage/storage.service';
import { VideoProcessingProducer } from '../video-processing/video-processing.producer';
import { Video, VideoStatus } from './entities/video.entity';
import {
  ChannelNotFoundException,
  InvalidPartNumberException,
  UploadIncompleteException,
  VideoAccessDeniedException,
  VideoNotDraftException,
  VideoNotFoundException,
  VideoNotReadyException,
} from './exceptions/video.exceptions';
import { generatePublicId, isValidPublicId } from './public-id';
import {
  PART_URL_EXPIRES_SECONDS,
  READ_URL_EXPIRES_SECONDS,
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

// RFC 6266: an ASCII fallback plus the UTF-8 name for clients that read it.
function attachmentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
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
    private readonly processingProducer: VideoProcessingProducer,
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
  READ_URL_EXPIRES_SECONDS,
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

  // Closes the upload from the parts found in storage (never from a list the
  // client sends) and hands the video to processing. Idempotent: a repeated
  // call while processing publishes again, deduplicated by job id.
  async completeUpload(userId: string, publicId: string): Promise<Video> {
    const video = await this.findOwned(userId, publicId);

    if (video.status === VideoStatus.DRAFT) {
      await this.closeMultipartUpload(video);
      await this.videoRepository.update(
        { id: video.id, status: VideoStatus.DRAFT },
        { status: VideoStatus.PROCESSING, upload_id: null },
      );
    } else if (video.status !== VideoStatus.PROCESSING) {
      throw new VideoNotDraftException();
    }

    await this.processingProducer.enqueue(video.id);
    return this.videoRepository.findOneByOrFail({ id: video.id });
  }

  async getStatus(userId: string, publicId: string): Promise<Video> {
    return this.findOwned(userId, publicId);
  }

  // Public reads: a ready video can be watched by anyone with its URL; Phase
  // 04 adds publication and visibility on top of this check.
  async getPublicVideo(publicId: string): Promise<Video> {
    if (!isValidPublicId(publicId)) throw new VideoNotFoundException();
    const video = await this.videoRepository.findOneBy({ public_id: publicId });
    if (!video) throw new VideoNotFoundException();
    if (video.status !== VideoStatus.READY) throw new VideoNotReadyException();
    return video;
  }

  // The bytes never pass through the API: these are short-lived storage URLs
  // the client is redirected to; storage answers Range requests with 206.
  async getStreamUrl(publicId: string): Promise<string> {
    const video = await this.getPublicVideo(publicId);
    return this.signRead(video.storage_key);
  }

  async getDownloadUrl(publicId: string): Promise<string> {
    const video = await this.getPublicVideo(publicId);
    return this.signRead(
      video.storage_key,
      attachmentDisposition(video.original_filename),
    );
  }

  async getThumbnailUrl(publicId: string): Promise<string> {
    const video = await this.getPublicVideo(publicId);
    return this.signRead(video.thumbnail_key!);
  }

  private signRead(key: string, contentDisposition?: string): Promise<string> {
    return this.storage.signGetObject(key, {
      audience: 'public',
      expiresIn: READ_URL_EXPIRES_SECONDS,
      contentDisposition,
    });
  }

  private async closeMultipartUpload(video: Video): Promise<void> {
    let parts: UploadedPart[];
    try {
      parts = await this.storage.listUploadedParts(
        video.storage_key,
        video.upload_id!,
      );
    } catch (err) {
      if (!(err instanceof MultipartUploadNotFoundError)) throw err;
      // A previous call completed it in storage but did not reach the status
      // update: the object being there with the declared size is enough.
      await this.assertObjectComplete(video);
      return;
    }

    const expected = partCount(video.size_bytes);
    const total = parts.reduce((sum, p) => sum + p.size, 0);
    const numbersMatch =
      parts.length === expected &&
      parts.every((p, i) => p.partNumber === i + 1);
    if (!numbersMatch || total !== video.size_bytes) {
      throw new UploadIncompleteException();
    }

    try {
      await this.storage.completeMultipartUpload(
        video.storage_key,
        video.upload_id!,
        parts,
      );
    } catch (err) {
      if (!(err instanceof MultipartUploadNotFoundError)) throw err;
      // Completed by a concurrent call between the listing and this one.
    }
    await this.assertObjectComplete(video);
  }

  private async assertObjectComplete(video: Video): Promise<void> {
    const object = await this.storage.headObject(video.storage_key);
    if (object?.size !== video.size_bytes) {
      throw new UploadIncompleteException();
    }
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
