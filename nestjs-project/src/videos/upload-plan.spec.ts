import {
  MAX_VIDEO_SIZE_BYTES,
  UPLOAD_PART_SIZE_BYTES,
  originalKey,
  partCount,
  thumbnailKey,
} from './upload-plan';

describe('upload plan', () => {
  describe('partCount', () => {
    it.each([
      [1, 1],
      [UPLOAD_PART_SIZE_BYTES, 1],
      [UPLOAD_PART_SIZE_BYTES + 1, 2],
      [MAX_VIDEO_SIZE_BYTES, 160],
    ])('should split %d bytes into %d parts', (size, expected) => {
      expect(partCount(size)).toBe(expected);
    });
  });

  describe('originalKey', () => {
    it('should keep a lowercase extension', () => {
      expect(originalKey('abc', 'My Clip.MP4')).toBe('videos/abc/original.mp4');
    });

    it.each(['noext', '.hidden', 'weird.ex/t', 'long.abcdefghijk'])(
      'should drop an unusable extension from %s',
      (filename) => {
        expect(originalKey('abc', filename)).toBe('videos/abc/original');
      },
    );
  });

  it('should build the thumbnail key from the video id', () => {
    expect(thumbnailKey('abc')).toBe('videos/abc/thumbnail.jpg');
  });
});
