import { InvalidMediaError } from './media-probe.errors';
import {
  type ProbeOutput,
  parseProbeOutput,
  thumbnailTime,
} from './media-probe.parse';

const videoStream = {
  codec_type: 'video',
  codec_name: 'h264',
  width: 1920,
  height: 1080,
  r_frame_rate: '30000/1001',
};

function probe(overrides: Partial<ProbeOutput> = {}): ProbeOutput {
  return {
    streams: [videoStream, { codec_type: 'audio', codec_name: 'aac' }],
    format: {
      format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
      duration: '12.345678',
      bit_rate: '5000000',
    },
    ...overrides,
  };
}

describe('parseProbeOutput', () => {
  it('should map streams and format to duration and metadata', () => {
    expect(parseProbeOutput(probe())).toEqual({
      durationSeconds: 12.346,
      metadata: {
        format: 'mov,mp4,m4a,3gp,3g2,mj2',
        width: 1920,
        height: 1080,
        video_codec: 'h264',
        audio_codec: 'aac',
        frame_rate: 29.97,
        bit_rate: 5000000,
      },
    });
  });

  it('should leave audio_codec null for a video without audio', () => {
    const result = parseProbeOutput(probe({ streams: [videoStream] }));

    expect(result.metadata.audio_codec).toBeNull();
  });

  it('should reject audio with cover art as having no video stream', () => {
    const output = probe({
      streams: [
        { codec_type: 'audio', codec_name: 'mp3' },
        { ...videoStream, codec_name: 'png', disposition: { attached_pic: 1 } },
      ],
    });

    expect(() => parseProbeOutput(output)).toThrow(InvalidMediaError);
  });

  it('should reject a file without duration', () => {
    const output = probe({ format: { format_name: 'png_pipe' } });

    expect(() => parseProbeOutput(output)).toThrow(InvalidMediaError);
  });
});

describe('thumbnailTime', () => {
  it.each([
    [3, 0.3],
    [60, 6],
    [3600, 10],
  ])('should pick the frame for a %ds video at %ds', (duration, expected) => {
    expect(thumbnailTime(duration)).toBeCloseTo(expected);
  });
});
