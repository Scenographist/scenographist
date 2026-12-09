import { afterEach, expect, it, vi } from 'vitest';
import baseline from '../../tests/fixtures/exports/main-defaults.json';
import { defaultExportFiles, FIXED_DATE, defaultScene } from './fixtures/export-defaults';
import { exportScene } from '../services/export/options';

afterEach(() => vi.useRealTimers());
it('preserves the default bytes recorded from main, rather than comparing a writer with itself', async () => {
  expect(baseline.sourceRevision).toBe('dcd087ef4e380bd20017e3cbf2245442db17433e');
  expect(exportScene(defaultScene, {})).toBe(defaultScene);
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(FIXED_DATE));
  const files = await defaultExportFiles();
  expect(Object.keys(files).sort()).toEqual(Object.keys(baseline.files).sort());
  for (const [path, bytes] of Object.entries(files)) {
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes).buffer))].map(b => b.toString(16).padStart(2, '0')).join('');
    expect({ bytes: bytes.byteLength, sha256: hash }, path).toEqual(baseline.files[path as keyof typeof baseline.files]);
  }
});
