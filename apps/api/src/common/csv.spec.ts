import { csvCell, csvRow } from './csv';

describe('csv', () => {
  it('leaves plain values alone', () => {
    expect(csvCell('Spill kit empty')).toBe('Spill kit empty');
    expect(csvCell(42)).toBe('42');
    expect(csvCell(null)).toBe('');
  });

  it('quotes commas, quotes and line breaks', () => {
    expect(csvCell('a, b')).toBe('"a, b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('line 1\nline 2')).toBe('"line 1\nline 2"');
  });

  it('neutralises spreadsheet formulas', () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe('"\'=HYPERLINK(""http://x"")"');
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
  });

  it('formats dates as ISO and ends rows with CRLF', () => {
    expect(csvRow([new Date('2026-01-02T03:04:05Z'), 'x'])).toBe('2026-01-02T03:04:05.000Z,x\r\n');
  });
});
