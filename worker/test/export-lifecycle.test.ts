import { env } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { registerUser, resetDatabase, requestAs, json, type TestUser } from './helpers';
import { handleExportMessage } from '../services/export/handler';
import { contributor } from '../services/export/registry';
import { zipStream, zipSize } from '../lib/zip';
let owner: TestUser, stranger: TestUser, packageId: string;
let files: { id: string; path: string; r2_key: string }[];
beforeEach(async () => {
  await resetDatabase();
  owner = await registerUser('handoff-lifecycle@example.test');
  stranger = await registerUser('handoff-stranger@example.test');
  vi.spyOn(env.GENERATION_QUEUE, 'sendBatch').mockResolvedValue({} as QueueSendBatchResponse);
  const project = await (await requestAs(owner, '/api/projects', json('POST', { title: 'Handoff fixture', category: 'stage-design', chatType: 'concept' }))).json() as { id: string };
  const scene = await (await requestAs(owner, `/api/projects/${project.id}/scenes`, json('POST', { title: 'Handoff fixture' }))).json() as { id: string };
  const created = await requestAs(owner, `/api/scenes/${scene.id}/exports`, json('POST', { kind: 'stage' }));
  expect(created.status).toBe(202); packageId = (await created.json() as { id: string }).id;
  files = (await env.DB.prepare('SELECT id,path,r2_key FROM export_files WHERE package_id = ? ORDER BY path').bind(packageId).all<typeof files[number]>()).results;
});
afterEach(() => vi.restoreAllMocks());

it('duplicate file delivery cannot delete or overwrite the winning stored bytes', async () => {
  const file = files.find(f => f.path === 'stage/layout.dxf')!;
  const writer = contributor('dxf-stage')!;
  const original = writer.write.bind(writer);
  let release!: () => void, entered!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const ready = new Promise<void>(resolve => { entered = resolve; });
  let calls = 0;
  vi.spyOn(writer, 'write').mockImplementation(async (...args) => {
    if (++calls === 1) {
      entered(); await waiting;
      return 'synthetic late duplicate with a different stored length';
    }
    return original(...args);
  });
  const message = { kind: 'export' as const, packageId, fileId: file.id };
  const first = handleExportMessage(message, env);
  await ready;
  await handleExportMessage(message, env);
  const winner = await env.BUCKET.get(file.r2_key);
  expect(winner).not.toBeNull();
  const bytes = await winner!.arrayBuffer();
  release(); await first;
  const saved = await env.BUCKET.get(file.r2_key);
  expect(saved).not.toBeNull();
  expect(await saved!.arrayBuffer()).toEqual(bytes);
  expect(await env.DB.prepare('SELECT status,size_bytes FROM export_files WHERE id = ?').bind(file.id).first()).toEqual({ status: 'succeeded', size_bytes: bytes.byteLength });
});

it('HEAD checks archive metadata and ownership without opening any R2 bodies', async () => {
  for (const file of files) await handleExportMessage({ kind: 'export', packageId, fileId: file.id }, env);
  const head = vi.spyOn(env.BUCKET, 'head'), get = vi.spyOn(env.BUCKET, 'get');
  expect((await requestAs(stranger, `/api/exports/${packageId}/archive`, { method: 'HEAD' })).status).toBe(404);
  const response = await requestAs(owner, `/api/exports/${packageId}/archive`, { method: 'HEAD' });
  expect(response.status).toBe(200);
  expect(response.headers.get('Content-Type')).toBe('application/zip');
  expect(Number(response.headers.get('Content-Length'))).toBeGreaterThan(0);
  expect(await response.text()).toBe('');
  expect(head).not.toHaveBeenCalled(); expect(get).not.toHaveBeenCalled();
});

it('GET opens each manifest entry once without an extra HEAD pass', async () => {
  for (const file of files) await handleExportMessage({ kind: 'export', packageId, fileId: file.id }, env);
  const head = vi.spyOn(env.BUCKET, 'head'), get = vi.spyOn(env.BUCKET, 'get');
  const response = await requestAs(owner, `/api/exports/${packageId}/archive`);
  expect(response.status).toBe(200); await response.arrayBuffer();
  expect(head).not.toHaveBeenCalled(); expect(get).toHaveBeenCalledTimes(files.length);
});

it('a supposedly succeeded package cannot silently ZIP only its succeeded subset', async () => {
  for (const file of files) await handleExportMessage({ kind: 'export', packageId, fileId: file.id }, env);
  await env.DB.prepare("UPDATE export_files SET status = 'failed' WHERE id = ?").bind(files[0].id).run();
  const response = await requestAs(owner, `/api/exports/${packageId}/archive`);
  expect(response.status).toBe(409);
});

it('cancelling a ZIP reader cancels its active source and never opens later files', async () => {
  let cancelled = false;
  const source = new ReadableStream<Uint8Array>({ pull(c) { c.enqueue(new Uint8Array([1])); }, cancel() { cancelled = true; } });
  const later = vi.fn(async () => new Uint8Array([2]));
  const reader = zipStream([{ name: 'first.bin', size: 100, open: async () => source }, { name: 'later.bin', size: 1, open: later }]).getReader();
  await reader.read(); await reader.read(); await reader.cancel();
  expect(cancelled).toBe(true); expect(later).not.toHaveBeenCalled();
});

it.each([-1, NaN, Infinity, 0.5])('refuses invalid declared ZIP entry size %s before streaming', size => {
  expect(() => zipSize([{ name: 'file.bin', size }])).toThrow();
});

it('refuses an encoded name that does not fit a ZIP32 filename field', () => {
  expect(() => zipSize([{ name: 'é'.repeat(32768), size: 0 }])).toThrow();
});

it('cancels a pending source read instead of waiting forever for the next chunk', async () => {
  let cancelled = false;
  const source = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array([1])); }, cancel() { cancelled = true; } });
  const reader = zipStream([{ name: 'pending.bin', size: 10, open: async () => source }]).getReader();
  await reader.read(); await reader.read();
  const pending = reader.read();
  await reader.cancel();
  expect(cancelled).toBe(true);
  expect(await pending).toEqual({ done: true, value: undefined });
});

it('takes back an object when cancellation wins during the actual R2 put', async () => {
  const file = files.find(f => f.path === 'stage/layout.dxf')!;
  const put = env.BUCKET.put.bind(env.BUCKET);
  vi.spyOn(env.BUCKET, 'put').mockImplementation(async (...args) => {
    const stored = await put(...args);
    expect((await requestAs(owner, `/api/exports/${packageId}/cancel`, json('POST', {}))).status).toBe(200);
    return stored;
  });
  await handleExportMessage({ kind: 'export', packageId, fileId: file.id }, env);
  expect(await env.BUCKET.head(file.r2_key)).toBeNull();
  const writes = vi.mocked(env.BUCKET.put).mock.calls.length;
  for (const pending of files) await handleExportMessage({ kind: 'export', packageId, fileId: pending.id }, env);
  expect(vi.mocked(env.BUCKET.put).mock.calls).toHaveLength(writes);
  expect((await (await requestAs(owner, `/api/exports/${packageId}`)).json() as { status: string }).status).toBe('cancelled');
});

it('keeps a completed file when a duplicate finishes after the owner cancels the remaining package', async () => {
  const file = files.find(f => f.path === 'stage/layout.dxf')!;
  const put = env.BUCKET.put.bind(env.BUCKET);
  let release!: () => void, entered!: () => void, calls = 0;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const ready = new Promise<void>(resolve => { entered = resolve; });
  vi.spyOn(env.BUCKET, 'put').mockImplementation(async (...args) => {
    if (++calls === 1) { entered(); await waiting; }
    return put(...args);
  });
  const message = { kind: 'export' as const, packageId, fileId: file.id };
  const delayed = handleExportMessage(message, env); await ready;
  await handleExportMessage(message, env);
  const bytes = await (await env.BUCKET.get(file.r2_key))!.arrayBuffer();
  expect((await requestAs(owner, `/api/exports/${packageId}/cancel`, json('POST', {}))).status).toBe(200);
  release(); await delayed;
  expect(await (await env.BUCKET.get(file.r2_key))!.arrayBuffer()).toEqual(bytes);
  expect(await env.DB.prepare('SELECT status FROM export_files WHERE id = ?').bind(file.id).first()).toEqual({ status: 'succeeded' });
});

it('refuses an oversized file manifest before reading any R2 body', async () => {
  const { MAX_ARCHIVE_FILES } = await import('../routes/exports');
  const values = Array.from({ length: MAX_ARCHIVE_FILES + 1 }, (_, i) => env.DB.prepare(
    "INSERT INTO export_files (id,package_id,path,writer,size_bytes,fidelity,r2_key,status) VALUES (?,?,?,'fixture',0,'visual_only',?,'succeeded')",
  ).bind(`large-${i}`, packageId, `fixture/${i}.bin`, `users/${owner.id}/fixture/${i}.bin`));
  for (let i = 0; i < values.length; i += 80) await env.DB.batch(values.slice(i, i + 80));
  await env.DB.prepare("UPDATE export_packages SET status = 'succeeded' WHERE id = ?").bind(packageId).run();
  const get = vi.spyOn(env.BUCKET, 'get');
  expect((await requestAs(owner, `/api/exports/${packageId}/archive`)).status).toBe(413);
  expect(get).not.toHaveBeenCalled();
});

it.each(['missing', 'changed'])('fails the download stream rather than returning an incomplete ZIP when a stored file is %s', async problem => {
  for (const file of files) await handleExportMessage({ kind: 'export', packageId, fileId: file.id }, env);
  if (problem === 'missing') await env.BUCKET.delete(files[0].r2_key);
  else await env.BUCKET.put(files[0].r2_key, new Uint8Array([1]));
  const response = await requestAs(owner, `/api/exports/${packageId}/archive`);
  expect(response.status).toBe(200); // headers are already committed when streaming starts
  await expect(response.arrayBuffer()).rejects.toThrow();
});
