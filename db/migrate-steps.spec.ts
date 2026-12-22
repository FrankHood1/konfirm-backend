import { parseSteps } from './migrate';

describe('parseSteps()', () => {
  it('defaults to 1 when no argument is given', () => {
    expect(parseSteps(undefined)).toBe(1);
  });

  it('accepts positive integers', () => {
    expect(parseSteps('1')).toBe(1);
    expect(parseSteps('12')).toBe(12);
  });

  it.each(['abc', 'two', '', '0', '-1', '1.5', '1e3', ' 2', '2 ', '0x10', '9007199254740993'])(
    'rejects %p',
    (arg) => {
      expect(() => parseSteps(arg)).toThrow(/invalid steps/);
    },
  );
});
