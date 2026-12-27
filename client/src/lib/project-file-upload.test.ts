import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MAX_PROJECT_FILE_BYTES } from '@shared/files';
import { uploadProjectFile, PROJECT_FILE_UPLOAD_TIMEOUT_MS } from './project-file-upload';

const requests: FakeXHR[] = [];
class FakeXHR {
  status = 0;
  responseText = '';
  withCredentials = false;
  timeout = 0;
  url = '';
  headers: Record<string, string> = {};
  body?: File;
  upload: { onprogress: ((event: { loaded: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  constructor() { requests.push(this); }
  open(method: string, url: string) { expect(method).toBe('POST'); this.url = url; }
  setRequestHeader(name: string, value: string) { this.headers[name] = value; }
  send(file: File) { this.body = file; }
  abort() { this.onabort?.(); }
  respond(status: number, body: unknown) { this.status = status; this.responseText = JSON.stringify(body); this.onload?.(); }
}
const file = () => new File(['synthetic photo'], 'étude 1.png', { type: 'image/png' });
const receipt = (photo: File) => ({
  id: 'a'.repeat(64), projectId: 'p1', name: photo.name, contentType: photo.type,
  size: photo.size, createdAt: '2026-12-09T00:00:00.000Z', url: `/api/projects/p1/files/${'a'.repeat(64)}`,
});
beforeEach(() => { requests.length = 0; vi.stubGlobal('XMLHttpRequest', FakeXHR); });
afterEach(() => vi.unstubAllGlobals());

it('sends the original File, encoded filename, credentials and bounded progress', async () => {
  const photo = file(), onProgress = vi.fn();
  const pending = uploadProjectFile('p1', photo, { onProgress });
  const request = requests[0];
  expect(request.url).toBe('/api/projects/p1/files');
  expect(request.body).toBe(photo);
  expect(request.withCredentials).toBe(true);
  expect(request.timeout).toBe(PROJECT_FILE_UPLOAD_TIMEOUT_MS);
  expect(request.headers).toEqual({ 'Content-Type': 'image/png', 'X-Filename': encodeURIComponent(photo.name) });
  request.upload.onprogress?.({ loaded: -1 });
  request.upload.onprogress?.({ loaded: photo.size + 100 });
  expect(onProgress.mock.calls).toEqual([[0], [photo.size]]);
  request.respond(201, receipt(photo));
  await expect(pending).resolves.toEqual({ file: receipt(photo), duplicate: false });
  expect(request.onload).toBeNull();
  expect(request.upload.onprogress).toBeNull();
});

it('retries the same bytes after an uncertain outcome and accepts a deduplicated receipt', async () => {
  const photo = file();
  const first = uploadProjectFile('p1', photo);
  requests[0].onerror?.();
  await expect(first).rejects.toMatchObject({ kind: 'network', mayHaveCommitted: true });
  const retry = uploadProjectFile('p1', photo);
  expect(requests[1].body).toBe(requests[0].body);
  requests[1].respond(200, receipt(photo));
  await expect(retry).resolves.toMatchObject({ duplicate: true });
});

it('does not start an already-cancelled upload', async () => {
  const controller = new AbortController(); controller.abort();
  await expect(uploadProjectFile('p1', file(), { signal: controller.signal })).rejects.toMatchObject({ kind: 'cancelled', mayHaveCommitted: false });
  expect(requests).toHaveLength(0);
});

it('settles once after cancellation and suppresses stale progress and success callbacks', async () => {
  const photo = file(), controller = new AbortController(), onProgress = vi.fn();
  const pending = uploadProjectFile('p1', photo, { signal: controller.signal, onProgress });
  const request = requests[0], staleProgress = request.upload.onprogress, staleLoad = request.onload;
  controller.abort();
  await expect(pending).rejects.toMatchObject({ kind: 'cancelled', mayHaveCommitted: true });
  staleProgress?.({ loaded: photo.size });
  request.status = 201; request.responseText = JSON.stringify(receipt(photo)); staleLoad?.();
  expect(onProgress).not.toHaveBeenCalled();
  expect(request.onload).toBeNull();
});

it('reports timeouts as uncertain and accepts an explicit timeout', async () => {
  const pending = uploadProjectFile('p1', file(), { timeoutMs: 1000 });
  expect(requests[0].timeout).toBe(1000);
  requests[0].ontimeout?.();
  await expect(pending).rejects.toMatchObject({ kind: 'timeout', mayHaveCommitted: true });
});

it.each([400, 404, 413, 500])('preserves Worker error text for HTTP %i', async status => {
  const pending = uploadProjectFile('p1', file());
  requests[0].respond(status, { error: 'Synthetic refusal' });
  await expect(pending).rejects.toMatchObject({ kind: 'http', message: 'Synthetic refusal', mayHaveCommitted: status >= 500 });
});

it.each(['invalid JSON', 'wrong owner', 'wrong size', 'foreign URL', 'bad ID'])('rejects %s receipts without claiming rollback', async variation => {
  const photo = file(), pending = uploadProjectFile('p1', photo), body = receipt(photo);
  if (variation === 'wrong owner') body.projectId = 'p2';
  if (variation === 'wrong size') body.size++;
  if (variation === 'foreign URL') body.url = 'https://example.invalid/file';
  if (variation === 'bad ID') body.id = 'not-a-hash';
  if (variation === 'invalid JSON') { requests[0].status = 201; requests[0].responseText = '{'; requests[0].onload?.(); }
  else requests[0].respond(201, body);
  await expect(pending).rejects.toMatchObject({ kind: 'receipt', mayHaveCommitted: true });
});

it('refuses invalid input before constructing a request', async () => {
  const invalid = [new File([], 'empty.png', { type: 'image/png' }), new File(['x'], 'unsupported.heic', { type: 'image/heic' }), new File([new Uint8Array(MAX_PROJECT_FILE_BYTES + 1)], 'huge.png', { type: 'image/png' })];
  for (const photo of invalid) await expect(uploadProjectFile('p1', photo)).rejects.toMatchObject({ kind: 'validation', mayHaveCommitted: false });
  await expect(uploadProjectFile('', file())).rejects.toMatchObject({ kind: 'validation' });
  await expect(uploadProjectFile('p1', file(), { timeoutMs: 0 })).rejects.toMatchObject({ kind: 'validation' });
  expect(requests).toHaveLength(0);
});

it('a stop after the file was stored ends the wait for its small picture', async () => {
  const photo = file(), controller = new AbortController();
  vi.stubGlobal('createImageBitmap', () => new Promise(() => {}));
  const pending = uploadProjectFile('p1', photo, { signal: controller.signal });
  requests[0].respond(201, receipt(photo));
  controller.abort();
  await expect(pending).resolves.toEqual({ file: receipt(photo), duplicate: false });
});
