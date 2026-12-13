import { execFile } from 'child_process';
import { writeFile } from 'fs/promises';
import { join } from 'path';
import { promisify } from 'util';
import {
  JPEG_MAGIC,
  createTempDir,
  generateTestVideo,
  removeTempDir,
  writeTextFile,
} from '../test/media-fixtures';
import { InvalidMediaError } from './media-probe.errors';
import { MediaProbeService } from './media-probe.service';

describe('MediaProbeService (integration, real ffmpeg)', () => {
  const service = new MediaProbeService();
  let dir: string;

  async function imageSize(
    jpeg: Buffer,
  ): Promise<{ width: number; height: number }> {
    const path = join(dir, 'thumb.jpg');
    await writeFile(path, jpeg);
    const { stdout } = await promisify(execFile)('ffprobe', [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_streams',
      path,
    ]);
    const [stream] = (
      JSON.parse(stdout) as { streams: { width: number; height: number }[] }
    ).streams;
    return { width: stream.width, height: stream.height };
  }

  beforeAll(async () => {
    dir = await createTempDir();
  });

  afterAll(async () => {
    await removeTempDir(dir);
  });

  it('should read duration, size and codecs of a video', async () => {
    const path = join(dir, 'clip.mp4');
    await generateTestVideo(path, { seconds: 3, width: 320, height: 240 });

    const result = await service.probe(path);

    expect(result.durationSeconds).toBeCloseTo(3, 0);
    expect(result.metadata).toMatchObject({
      width: 320,
      height: 240,
      video_codec: 'h264',
      audio_codec: 'aac',
      frame_rate: 25,
    });
  });

  it('should extract a JPEG thumbnail no wider than 1280 px', async () => {
    const path = join(dir, 'wide.mp4');
    await generateTestVideo(path, {
      seconds: 1,
      width: 1920,
      height: 1080,
      audio: false,
    });

    const jpeg = await service.extractThumbnail(path, 0.1);

    expect(jpeg.subarray(0, 2)).toEqual(JPEG_MAGIC);
    expect(await imageSize(jpeg)).toEqual({ width: 1280, height: 720 });
  });

  it('should reject a file that is not a video as invalid media', async () => {
    const path = join(dir, 'notes.mp4');
    await writeTextFile(path);

    await expect(service.probe(path)).rejects.toThrow(InvalidMediaError);
  });

  it('should treat an unreachable input as a retryable failure', async () => {
    const error = await service
      .probe('http://minio:9000/no-such-bucket/missing.mp4')
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(InvalidMediaError);
  });
});
