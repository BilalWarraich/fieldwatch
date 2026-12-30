import { describe, expect, it } from 'vitest';
import { exportPath } from './queries';

describe('exportPath', () => {
  it('carries the active filters and drops empty ones', () => {
    expect(exportPath({})).toBe('/observations/export.csv');
    expect(exportPath({ severity: 'high', q: '', overdue: true, siteId: undefined })).toBe('/observations/export.csv?severity=high&overdue=true');
  });
});
