import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  applyDecorators,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { PartUrlsDto } from './dto/part-urls.dto';
import { StartUploadDto } from './dto/start-upload.dto';
import {
  CompleteUploadResponseDto,
  PartUrlsResponseDto,
  StartUploadResponseDto,
  UploadStateResponseDto,
  VideoStatusResponseDto,
} from './dto/video-responses.dto';
import { VIDEOS_THROTTLE } from './videos.constants';
import { VideosService } from './videos.service';

function ApiErrors(...errors: [status: number, description: string][]) {
  return applyDecorators(
    ...errors.map(([status, description]) =>
      ApiResponse({
        status,
        description,
        schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
      }),
    ),
  );
}

const OWNER_ERRORS: [number, string][] = [
  [401, 'Missing or invalid access token'],
  [403, 'VIDEO_ACCESS_DENIED — the video belongs to another channel'],
  [404, 'VIDEO_NOT_FOUND — unknown public id'],
];

@ApiTags('videos')
@Throttle(VIDEOS_THROTTLE)
@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Post()
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Start a video upload',
    description:
      'Pre-registers the video as a draft and opens a multipart upload. ' +
      'The file is sent straight to storage through part URLs from ' +
      '`POST /videos/{publicId}/upload/part-urls`.',
  })
  @ApiResponse({ status: 201, type: StartUploadResponseDto })
  @ApiErrors(
    [400, 'VALIDATION_ERROR'],
    [401, 'Missing or invalid access token'],
    [404, 'CHANNEL_NOT_FOUND — the caller has no channel'],
  )
  async startUpload(
    @CurrentUser() user: JwtPayload,
    @Body() dto: StartUploadDto,
  ): Promise<StartUploadResponseDto> {
    const video = await this.videosService.startUpload(user.sub, {
      title: dto.title,
      filename: dto.filename,
      contentType: dto.content_type,
      size: dto.size,
    });
    return StartUploadResponseDto.from(video);
  }

  @Post(':publicId/upload/part-urls')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Sign upload part URLs',
    description:
      'Returns one signed URL per requested part; `PUT` the part bytes to it. URLs expire in 1 hour.',
  })
  @ApiResponse({ status: 200, type: PartUrlsResponseDto })
  @ApiErrors(
    [400, 'VALIDATION_ERROR or INVALID_PART_NUMBER'],
    ...OWNER_ERRORS,
    [409, 'VIDEO_NOT_DRAFT — the upload was already completed'],
  )
  async signPartUrls(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
    @Body() dto: PartUrlsDto,
  ): Promise<PartUrlsResponseDto> {
    const signed = await this.videosService.signPartUrls(
      user.sub,
      publicId,
      dto.part_numbers,
    );
    return PartUrlsResponseDto.from(signed);
  }

  @Get(':publicId/upload')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Get upload progress',
    description: 'Lists the parts already in storage, so a client can resume.',
  })
  @ApiResponse({ status: 200, type: UploadStateResponseDto })
  @ApiErrors(
    ...OWNER_ERRORS,
    [409, 'VIDEO_NOT_DRAFT — the upload was already completed'],
  )
  async getUploadState(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<UploadStateResponseDto> {
    const state = await this.videosService.getUploadState(user.sub, publicId);
    return UploadStateResponseDto.from(state);
  }

  @Post(':publicId/upload/complete')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Complete the upload',
    description:
      'Closes the upload from the parts in storage and queues the video for ' +
      'processing. Idempotent: calling it again while processing returns 202.',
  })
  @ApiResponse({ status: 202, type: CompleteUploadResponseDto })
  @ApiErrors(
    ...OWNER_ERRORS,
    [409, 'UPLOAD_INCOMPLETE or VIDEO_NOT_DRAFT (already ready or error)'],
  )
  async completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<CompleteUploadResponseDto> {
    const video = await this.videosService.completeUpload(user.sub, publicId);
    return CompleteUploadResponseDto.from(video);
  }

  @Get(':publicId/status')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Get the processing status',
    description: 'Owner-only view of the video, at any status.',
  })
  @ApiResponse({ status: 200, type: VideoStatusResponseDto })
  @ApiErrors(...OWNER_ERRORS)
  async getStatus(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<VideoStatusResponseDto> {
    const video = await this.videosService.getStatus(user.sub, publicId);
    return VideoStatusResponseDto.from(video);
  }
}
