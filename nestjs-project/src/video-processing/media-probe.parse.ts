import type { VideoMetadata } from '../videos/entities/video.entity';
import { InvalidMediaError } from './media-probe.errors';

const THUMBNAIL_FRACTION = 0.1;
const THUMBNAIL_MAX_SECONDS = 10;

interface ProbeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  r_frame_rate?: string;
  disposition?: { attached_pic?: number };
}

export interface ProbeOutput {
  streams?: ProbeStream[];
  format?: { format_name?: string; duration?: string; bit_rate?: string };
}

export interface ProbeResult {
  durationSeconds: number;
  metadata: VideoMetadata;
}

function toNumber(value: string | undefined): number | null {
  if (value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

// "30000/1001" → 29.97
function parseFrameRate(value: string | undefined): number | null {
  if (!value) return null;
  const [num, den] = value.split('/').map(Number);
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null;
  return Math.round((num / den) * 1000) / 1000;
}

export function parseProbeOutput(output: ProbeOutput): ProbeResult {
  const streams = output.streams ?? [];
  // Cover art in audio files shows up as a video stream; it is not a video.
  const video = streams.find(
    (s) => s.codec_type === 'video' && !s.disposition?.attached_pic,
  );
  if (!video?.codec_name || !video.width || !video.height) {
    throw new InvalidMediaError('no video stream');
  }
  const duration = toNumber(output.format?.duration);
  if (duration === null || duration <= 0) {
    throw new InvalidMediaError('no duration');
  }
  const audio = streams.find((s) => s.codec_type === 'audio');

  return {
    durationSeconds: Math.round(duration * 1000) / 1000,
    metadata: {
      format: output.format?.format_name ?? 'unknown',
      width: video.width,
      height: video.height,
      video_codec: video.codec_name,
      audio_codec: audio?.codec_name ?? null,
      frame_rate: parseFrameRate(video.r_frame_rate),
      bit_rate: toNumber(output.format?.bit_rate),
    },
  };
}

// Frame at 10% of the video, capped at 10 seconds.
export function thumbnailTime(durationSeconds: number): number {
  return Math.min(durationSeconds * THUMBNAIL_FRACTION, THUMBNAIL_MAX_SECONDS);
}
