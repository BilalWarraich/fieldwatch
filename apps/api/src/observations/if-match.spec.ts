import { HttpException } from '@nestjs/common';
import { parseIfMatch } from './observations.service';

describe('parseIfMatch', () => {
  it.each([
    ['3', 3],
    ['"3"', 3],
    ['W/"12"', 12],
  ])('parses %s', (header, version) => {
    expect(parseIfMatch(header)).toBe(version);
  });

  it.each([undefined, '', 'abc', '0', '"-1"', '1.5'])('rejects %p with 428', (header) => {
    try {
      parseIfMatch(header);
      throw new Error('should have thrown');
    } catch (err) {
      expect((err as HttpException).getStatus()).toBe(428);
    }
  });
});
