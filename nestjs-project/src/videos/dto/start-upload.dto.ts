import { Transform } from 'class-transformer';
import {
  IsInt,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { MAX_VIDEO_SIZE_BYTES } from '../upload-plan';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class StartUploadDto {
  /** Video title. */
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  title: string;

  /** Name of the file on the client; only its extension is kept in storage. */
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  filename: string;

  /** MIME type of the file; must be a `video/*` type. */
  @IsString()
  @Matches(/^video\/[\w.+-]+$/, {
    message: 'content_type must be a video/* type',
  })
  content_type: string;

  /** File size in bytes, up to 10 GiB (10737418240). */
  @IsInt()
  @Min(1)
  @Max(MAX_VIDEO_SIZE_BYTES)
  size: number;
}
