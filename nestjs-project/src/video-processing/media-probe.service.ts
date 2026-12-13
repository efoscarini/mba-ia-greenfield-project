import { Injectable } from '@nestjs/common';
import { spawn } from 'child_process';
import { InvalidMediaError } from './media-probe.errors';
import {
  type ProbeOutput,
  type ProbeResult,
  parseProbeOutput,
} from './media-probe.parse';

const THUMBNAIL_MAX_WIDTH = 1280;
// What ffprobe/ffmpeg print when the bytes are not a readable media file.
const INVALID_INPUT_MARKERS = [
  'Invalid data found when processing input',
  'moov atom not found',
];

interface ProcessResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
}

function run(command: string, args: string[]): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code) =>
      resolve({ code, stdout: Buffer.concat(out), stderr }),
    );
  });
}

function failure(tool: string, result: ProcessResult): Error {
  const message = result.stderr.trim().split('\n').slice(-3).join(' | ');
  if (INVALID_INPUT_MARKERS.some((m) => result.stderr.includes(m))) {
    return new InvalidMediaError(message);
  }
  // Anything else (network, storage, signal) may succeed on a retry.
  return new Error(`${tool} exited with ${result.code}: ${message}`);
}

// Reads the video by URL (or path): ffmpeg fetches only the ranges it needs
// instead of copying the whole file.
@Injectable()
export class MediaProbeService {
  async probe(input: string): Promise<ProbeResult> {
    const result = await run('ffprobe', [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      input,
    ]);
    if (result.code !== 0) throw failure('ffprobe', result);
    return parseProbeOutput(
      JSON.parse(result.stdout.toString()) as ProbeOutput,
    );
  }

  async extractThumbnail(input: string, atSeconds: number): Promise<Buffer> {
    const result = await run('ffmpeg', [
      '-v',
      'error',
      '-ss',
      atSeconds.toFixed(3),
      '-i',
      input,
      '-frames:v',
      '1',
      '-vf',
      `scale='min(${THUMBNAIL_MAX_WIDTH},iw)':-2`,
      '-f',
      'image2',
      '-c:v',
      'mjpeg',
      'pipe:1',
    ]);
    if (result.code !== 0) throw failure('ffmpeg', result);
    if (result.stdout.length === 0) {
      throw new InvalidMediaError('no frame could be extracted');
    }
    return result.stdout;
  }
}
