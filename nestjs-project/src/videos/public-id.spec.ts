import { generatePublicId, isValidPublicId } from './public-id';

describe('generatePublicId', () => {
  it('should produce 11 URL-safe characters', () => {
    const id = generatePublicId();

    expect(id).toMatch(/^[A-Za-z0-9_-]{11}$/);
    expect(isValidPublicId(id)).toBe(true);
  });

  it('should produce distinct values', () => {
    const ids = new Set(Array.from({ length: 1000 }, generatePublicId));

    expect(ids.size).toBe(1000);
  });
});

describe('isValidPublicId', () => {
  it.each(['short', 'AAAAAAAAAAAA', 'AAAAAAAAAA/', 'AAAAAAAAAA='])(
    'should reject %s',
    (value) => {
      expect(isValidPublicId(value)).toBe(false);
    },
  );
});
