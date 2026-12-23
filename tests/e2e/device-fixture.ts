/**
 * Device-operator fixture (#147, #157). Seeds the exact #157 measurement
 * fixtures, plus a small Field Mode scene, a Files project and a Journey scene, into a running
 * DISPOSABLE local server (`node scripts/e2e-server.mjs`). It writes a manifest
 * the operator copies into the evidence record.
 *
 *   npm run build && node scripts/e2e-server.mjs            # terminal 1
 *   node --import tsx tests/e2e/device-fixture.ts [baseURL] # terminal 2
 *
 * The account is synthetic (`@example.test`). Its password is written only to
 * the gitignored test-results/device-fixture/ directory. The generation-job rows
 * are inserted straight into the local D1 file to produce real generating /
 * failed / ready Field Mode states; no provider is called. Never point this at a
 * deployed origin: it refuses anything but a loopback base URL.
 */
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { randomBytes, randomUUID } from 'node:crypto';
import { largeGridGlb, sha256, venueObjects, VENUE_BOUNDS } from './measurement-fixtures';
import { savedPreset } from '../fixtures/experience/saved-preset';
import { avObjects, avSetup } from '../fixtures/experience/av';
import { experienceOp } from '../../shared/lens/experience/saved';
import { avOp } from '../../shared/lens/experience/av-scene';

/** Pinned identities: the same bytes as every #157 record since 2026-12-09. */
export const FIXTURE_IDENTITY = {
  venue: { objects: 208, sha256: '8d4c283cd80aff4d259641850a42ec8a823804b54f7769abaf4354f96c15c2a9' },
  largeAsset: { bytes: 17_657_396, triangles: 980_000, sha256: '49d6ae4874c5b90ac305105a1ccbd25bc421573177398f34a91834df2709868b' },
} as const;

/** What spoken assistive technology should name for each Field Mode object (DOM names from #156). */
export const FIELD_STATES = [
  { id: 'Screen', status: 'running', progress: 42, error: null, r2Key: null, expected: 'Screen · generating 42%' },
  { id: 'Plinth', status: 'failed', progress: 0, error: 'Fixture failure', r2Key: null, expected: 'Plinth · failed' },
  { id: 'Assembly', status: 'succeeded', progress: 100, error: null, r2Key: 'fixture-candidate.glb', expected: 'Assembly · candidates ready' },
] as const;

const run = promisify(execFile);
const object = (id: string, x: number) => ({
  id, parentId: null, name: id, group: 'set', role: 'platform', kind: 'box', params: {},
  position: { x, y: 0.5, z: 0 }, size: { width: 1.5, height: 1, depth: 1.5 }, rotation: { x: 0, y: 0, z: 0 },
  status: 'draft', asset: null, material: null, notes: null, visible: true, locked: false,
});
const sql = (v: string | number | null) => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${v.replace(/'/g, "''")}'`);

export interface DeviceFixtureManifest {
  schema: 'scenographist.device-fixture/1';
  createdAt: string;
  commit: string;
  baseURL: string;
  identity: typeof FIXTURE_IDENTITY;
  computed: { venueSha256: string; largeAssetSha256: string; largeAssetBytes: number; matchesPinned: boolean };
  account: { email: string; password: string };
  routes: Record<'landing' | 'projects' | 'venue' | 'largeAsset' | 'field' | 'fieldDirect' | 'files' | 'apps' | 'settings' | 'health' | 'journey', string>;
  editable: { venue: string; largeAsset: string };
  fieldStates: { object: string; expected: string }[];
}

export async function seedDeviceFixture(baseURL: string): Promise<DeviceFixtureManifest> {
  const base = new URL(baseURL);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)) throw new Error('device fixture: loopback base URL only (a disposable local server)');
  const { configPath, statePath } = JSON.parse(await readFile(new URL('../../.wrangler/e2e-runtime.json', import.meta.url), 'utf8'));
  const wrangler = (args: string[]) => run(process.execPath, ['node_modules/wrangler/bin/wrangler.js', ...args, '--local', '--config', configPath, '--persist-to', statePath], { env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' }, maxBuffer: 16 << 20 });

  let cookie = '';
  const api = async (path: string, init: { method?: string; body?: unknown } = {}) => {
    const res = await fetch(new URL(path, base), { method: init.method ?? 'GET', headers: { 'content-type': 'application/json', cookie }, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
    const set = res.headers.getSetCookie?.() ?? [];
    if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
    if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path}: ${res.status} ${await res.text()}`);
    return res.json();
  };

  const email = `device-${randomUUID()}@example.test`, password = randomBytes(12).toString('base64url');
  await api('/api/auth/register', { method: 'POST', body: { email, password } });
  const user = await api('/api/auth/user');
  const project = await api('/api/projects', { method: 'POST', body: { title: 'Device acceptance fixture', category: 'stage-design', chatType: 'concept' } });

  const objects = venueObjects();
  const venue = await api(`/api/projects/${project.id}/scenes`, { method: 'POST', body: { title: 'Measured venue', bounds: VENUE_BOUNDS } });
  await api(`/api/scenes/${venue.id}/ops`, { method: 'POST', body: { baseRevision: venue.revision, ops: objects.map((o) => ({ type: 'add', object: o })) } });

  const asset = largeGridGlb();
  const key = `users/${user.id}/models/measurement-grid.glb`;
  await mkdir('test-results/device-fixture', { recursive: true });
  const glbPath = 'test-results/device-fixture/measurement-grid.glb';
  await writeFile(glbPath, asset.bytes);
  await wrangler(['r2', 'object', 'put', `scenographist-assets/${key}`, '--file', glbPath, '--content-type', 'model/gltf-binary']);
  const heavy = await api(`/api/projects/${project.id}/scenes`, { method: 'POST', body: { title: 'Large asset', bounds: { width: 8, depth: 6, height: 4 } } });
  await api(`/api/scenes/${heavy.id}/ops`, { method: 'POST', body: { baseRevision: heavy.revision, ops: [{ type: 'add', object: { ...objects[4], id: 'grid', name: 'Large grid', position: { x: 0, y: 1, z: 0 }, size: { width: 4, height: 0.2, depth: 4 }, asset: key } }] } });

  const field = await api(`/api/projects/${project.id}/scenes`, { method: 'POST', body: { title: 'Field states', bounds: { width: 12, depth: 10, height: 4 } } });
  await api(`/api/scenes/${field.id}/ops`, { method: 'POST', body: { baseRevision: field.revision, ops: FIELD_STATES.map((s, i) => ({ type: 'add', object: object(s.id, -3 + i * 3) })) } });
  const rows = FIELD_STATES.map((s, i) => `INSERT INTO generation_jobs (id, user_id, project_id, kind, mode, status, prompt, scene_id, object_id, quality, progress, error, r2_key, created_at, updated_at) VALUES (${[`device-${s.id.toLowerCase()}-${randomUUID()}`, user.id, project.id, 'object', '3D', s.status, `Device fixture ${s.id}`, field.id, s.id, 'draft', s.progress, s.error, s.r2Key].map(sql).join(', ')}, datetime('now', '-${i} seconds'), datetime('now'));`);
  await wrangler(['d1', 'execute', 'scenographist', '--command', rows.join(' ')]);
  const jobs = await api(`/api/scenes/${field.id}/dress/jobs`);
  for (const s of FIELD_STATES) if (!jobs.jobs.some((j: { objectId: string; status: string }) => j.objectId === s.id && j.status === s.status)) throw new Error(`device fixture: job state for ${s.id} not visible through the API`);

  // Session 07's Journey rows (#135, #136): the same three-stop plan and AV setup as experience-journey.spec.ts.
  const journey = await api(`/api/projects/${project.id}/scenes`, { method: 'POST', body: { title: 'Journey', bounds: { width: 20, depth: 20, height: 8 } } });
  const avObjs = avObjects(), setup = avSetup({ ...journey, objects: avObjs }, false);
  setup.zoneId = 'zone-entry'; setup.routeId = 'route-journey'; setup.input.lensThrowRatio = { state: 'missing' };
  await api(`/api/scenes/${journey.id}/ops`, { method: 'POST', body: { baseRevision: journey.revision, ops: [...avObjs.map(({ provenance: _p, ...o }) => ({ type: 'add', object: o })), experienceOp(savedPreset(journey)), avOp(setup)] } });

  const commit = (await run('git', ['rev-parse', 'HEAD'])).stdout.trim();
  const computed = { venueSha256: sha256(JSON.stringify(objects)), largeAssetSha256: sha256(asset.bytes), largeAssetBytes: asset.bytes.length, matchesPinned: false };
  computed.matchesPinned = computed.venueSha256 === FIXTURE_IDENTITY.venue.sha256 && computed.largeAssetSha256 === FIXTURE_IDENTITY.largeAsset.sha256 && computed.largeAssetBytes === FIXTURE_IDENTITY.largeAsset.bytes;
  const manifest: DeviceFixtureManifest = {
    schema: 'scenographist.device-fixture/1', createdAt: new Date().toISOString(), commit, baseURL: base.origin,
    identity: FIXTURE_IDENTITY, computed, account: { email, password },
    // #5: a new account opens Studio in Guided. The packet's venue, large-asset
    // and Journey rows were approved against Advanced Studio (outliner, Dress,
    // viewport stats, Journey rail), so those routes ask for Advanced for the
    // visit. The parameter is never stored: the collector leaves app storage alone.
    routes: {
      landing: '/', projects: '/projects', venue: `/studio/${venue.id}?workspace=advanced`, largeAsset: `/studio/${heavy.id}?workspace=advanced`,
      field: `/studio/${field.id}`, fieldDirect: `/studio/${field.id}?field=1`, files: `/files?project=${project.id}`,
      apps: '/apps', settings: '/settings', health: '/api/health', journey: `/studio/${journey.id}?workspace=advanced`,
    },
    editable: { venue: 'Stage', largeAsset: 'Large grid' },
    fieldStates: FIELD_STATES.map((s) => ({ object: s.id, expected: s.expected })),
  };
  await writeFile('test-results/device-fixture/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const port = Number(process.env.SCENOGRAPHIST_E2E_PORT ?? 4180);
  const manifest = await seedDeviceFixture(process.argv[2] ?? `http://127.0.0.1:${port}`);
  if (!manifest.computed.matchesPinned) { console.error('Fixture digests differ from the pinned identity: do not record this run.'); process.exitCode = 1; }
  const { account: _secret, ...shown } = manifest;
  console.log(JSON.stringify(shown, null, 2));
  console.log('\nAccount email/password: test-results/device-fixture/manifest.json (gitignored).');
}
