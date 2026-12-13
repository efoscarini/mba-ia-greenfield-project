import { execFile } from 'child_process';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export interface TestVideoOptions {
  seconds?: number;
  width?: number;
  height?: number;
  audio?: boolean;
}

// Synthetic H.264 MP4 made with ffmpeg's test sources, so tests need no
// committed media files.
export async function generateTestVideo(
  path: string,
  {
    seconds = 3,
    width = 320,
    height = 240,
    audio = true,
  }: TestVideoOptions = {},
): Promise<void> {
  const args = [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    `testsrc=duration=${seconds}:size=${width}x${height}:rate=25`,
  ];
  if (audio) args.push('-f', 'lavfi', '-i', `sine=duration=${seconds}`);
  args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p');
  if (audio) args.push('-c:a', 'aac', '-shortest');
  args.push(path);
  await execFileAsync('ffmpeg', args);
}

export async function createTempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'streamtube-media-'));
}

export async function removeTempDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}

export async function writeTextFile(path: string): Promise<void> {
  await writeFile(path, 'this is not a video\n');
}

export const JPEG_MAGIC = Buffer.from([0xff, 0xd8]);
