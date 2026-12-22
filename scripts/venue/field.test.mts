import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveLocalFinding, sendLocalFinding } from './field.mts';
import { sha256Hex } from '../../shared/export/take-publication';

test('private offline record survives a lost acknowledgement and restart with one server finding', async () => {
  const root = await mkdtemp(join(tmpdir(), 'venue-finding-'));
  try {
    const photo = Buffer.from('synthetic photo');
    const original = { version: 1, id: 'finding-a', venueId: 'venue-a', subject: 'display-frame', source: { takeId: 'take-a', projectId: 'museum', revision: 7, sha256: 'a'.repeat(64) },
      measured: { value: 2000, unit: 'mm' }, observation: 'Check after widening', assignee: 'installer', due: '2027-01-05',
      photo: { type: 'image/png', size: photo.length, sha256: await sha256Hex(photo) } };
    const stored = await saveLocalFinding(root, original, photo);
    const document = join(root, 'museum', 'finding-a.finding.json');
    const initial = await readFile(document);
    await assert.rejects(saveLocalFinding(root, { ...original, observation: 'New content' }, photo), /different bytes/);
    assert.deepEqual(await readFile(document), initial);
    const photos = new Map<string, Uint8Array>(), remote = new Map<string, string>();
    let attempts = 0;
    let allowed = false;
    const port = {
      canWrite: async (project: string) => allowed && project === 'museum',
      uploadPhoto: async (project: string, ref: typeof original.photo, bytes: Uint8Array) => { photos.set(project + ref.sha256, bytes); },
      submit: async (entry: typeof original, sha: string) => {
        if (!remote.has(entry.id)) remote.set(entry.id, sha);
        if (++attempts === 1) throw new Error('simulated reply lost after commit');
        assert.equal(remote.get(entry.id), sha);
        return { id: entry.id, payloadSha256: sha };
      },
    };
    assert.deepEqual(await sendLocalFinding(root, 'museum', 'finding-a', port), { status: 'denied' });
    assert.equal(photos.size, 0);
    allowed = true;
    await assert.rejects(sendLocalFinding(root, 'museum', 'finding-a', port), /reply lost/);
    assert.deepEqual(await readFile(document), initial);
    const expected = { status: 'recorded', ack: stored };
    assert.deepEqual(await sendLocalFinding(root, 'museum', 'finding-a', port), expected);
    assert.deepEqual(await sendLocalFinding(root, 'museum', 'finding-a', port), expected);
    assert.equal(attempts, 2);
    assert.equal(remote.size, 1);
    assert.deepEqual([...photos.values()][0], new Uint8Array(photo));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('fresh CLI process reopens a relocated offline inventory and scopes missing or changed files', async () => {
  const { mkdir, rename, writeFile, symlink } = await import('node:fs/promises');
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const { hashRecord } = await import('../../shared/venue/operations');
  const root = await mkdtemp(join(tmpdir(), 'venue-restore-'));
  try {
    const original = join(root, 'original'), relocated = join(root, 'relocated');
    await mkdir(original);
    const bytes = Buffer.from('artwork');
    const item = { id: 'graphic', path: 'graphic.txt', bytes: bytes.length, sha256: await sha256Hex(bytes),
      installNotes: 'Hang as shown in the frozen plan', installationChecks: ['position'], dependencies: [] };
    const inventory = { version: 1, source: { takeId: 'take-a', projectId: 'museum', revision: 7, sha256: 'a'.repeat(64) },
      migration: { from: 1, instructions: 'Restore unchanged from v1' }, items: [item] };
    await writeFile(join(original, item.path), bytes);
    await writeFile(join(original, 'inventory.json'), JSON.stringify(inventory));
    await rename(original, relocated);
    const sealed = await hashRecord(inventory);
    const run = () => spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./field.mts', import.meta.url)),
      'restore', join(relocated, 'inventory.json'), sealed, relocated], { encoding: 'utf8' });
    const passed = run();
    assert.equal(passed.status, 0, passed.stderr);
    assert.deepEqual(JSON.parse(passed.stdout), { ready: true, source: inventory.source, rows: [{ id: 'graphic', status: 'verified', reasons: [], recheck: [] }] });
    await writeFile(join(relocated, item.path), 'changed');
    const changed = run();
    assert.equal(changed.status, 2, changed.stderr);
    assert.deepEqual(JSON.parse(changed.stdout).rows[0].reasons, ['file fixity differs']);
    await rm(join(relocated, item.path));
    const missing = run();
    assert.equal(missing.status, 2, missing.stderr);
    assert.deepEqual(JSON.parse(missing.stdout).rows[0].reasons, ['missing file']);
    await symlink(join(relocated, 'inventory.json'), join(relocated, item.path));
    assert.equal(run().status, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});
