/** #1166: the contract of `finish.image@1`, with a fake model. No image model runs here. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { enrolledAgent } from '../agent/testing/harness';
import { MockControlPlane, sha256 } from '../agent/testing/mock-control-plane';
import { RECIPES, type RecipeEntry } from '../agent/recipes';
import { FINISH_LABEL, FINISH_RECIPE, FIXTURE_LABEL, finishBinding, finishStill, MAX_STRENGTH, verifyFinish, type Conditioning, type FinishBackend, type FinishMetadata, type FinishRequest } from './finish';
import { encodePng, inspectPng } from './png';
import { LocalReleaseGate } from './release';
import { renderStill, type StillMetadata } from './still';
import { FAKE_ADAPTER, FAKE_MODEL, fakeFinish } from './testing/fake-finish';
import { fixtureTake } from './testing/fixture';

const take = fixtureTake();
const job = (over: Partial<Record<keyof FinishRequest, unknown>> = {}) => ({
  takeDigest: take.digest, cameraId: 'cam-1', cameraRevision: 3, profile: 'preview', seed: 7,
  model: FAKE_MODEL, prompt: 'warm timber stage, évening light', strength: 0.35, steps: 20, guidance: 4, controls: { depth: 1, normal: 0.6, segmentation: 0.8 }, ...over,
});
const finish = (over: Parameters<typeof job>[0] = {}, backend: FinishBackend | null = fakeFinish()) => finishStill(take.bundle, job(over), backend, 'engine');
const refused = (code: string, message: RegExp) => (e: unknown) => { assert.equal((e as { code?: string }).code, code, String(e)); assert.match((e as Error).message, message); return true; };

describe('#1166 generative finish', () => {
  it('records the model, the inputs and the settings, and says what the picture is', async () => {
    const { png, metadata: m } = await finish(), still = renderStill(take.bundle, { takeDigest: take.digest, cameraId: 'cam-1', profile: 'preview', seed: 7 }, 'engine');
    assert.deepEqual([m.kind, m.evidence, m.label], ['generated-finish', 'fixture', FIXTURE_LABEL]);
    assert.deepEqual([m.model, m.settings.seed, m.settings.strength, m.take.takeDigest, m.camera], [FAKE_MODEL, 7, 0.35, take.digest, { id: 'cam-1', revision: 3 }]);
    assert.deepEqual([m.base.sha256, m.base.binding], [still.metadata.output.sha256, still.metadata.binding]);
    assert.equal(m.prompt.sha256, createHash('sha256').update('warm timber stage, évening light').digest('hex'));
    assert.ok(!JSON.stringify(m).includes('timber') && !Buffer.from(png).includes('timber'), 'the text stays with the job');
    assert.equal(m.layout.status, 'kept');
    const info = inspectPng(png);
    assert.equal(info.text['scenographist:label'], FIXTURE_LABEL);
    assert.notDeepEqual(info.rgb, inspectPng(still.png).rgb);
    assert.deepEqual(verifyFinish(png, m), []);
  });
  it('labels what a real model makes as a generative finish', async () => {
    const { png, metadata } = await finish({}, { ...fakeFinish(), evidence: 'model' });
    assert.deepEqual([metadata.label, inspectPng(png).text['scenographist:label']], [FINISH_LABEL, FINISH_LABEL]);
    assert.deepEqual(verifyFinish(png, metadata), []);
  });
  it('gives the same bytes for the same job, and others for another seed, prompt or camera', async () => {
    const a = await finish(), b = await finish();
    assert.deepEqual([b.png, b.metadata.binding], [a.png, a.metadata.binding]);
    for (const over of [{ seed: 8 }, { prompt: 'cold steel' }, { cameraId: 'cam-2', cameraRevision: 1 }]) {
      const c = await finish(over);
      assert.notEqual(c.metadata.output.sha256, a.metadata.output.sha256);
      assert.notEqual(c.metadata.binding, a.metadata.binding);
    }
  });
  it('gives the model nearness, normals as the camera sees them, and kinds', async () => {
    let c!: Conditioning;
    const fake = fakeFinish(), kinds = fixtureTake({ instances: xs => xs.map(i => ({ ...i, kind: i.id === 'floor' ? 'floor' : 'prop' })) });
    const { metadata } = await finishStill(kinds.bundle, job({ takeDigest: kinds.digest }), { ...fake, runs: 0, run: async function (this: unknown, x: Conditioning, r: FinishRequest) { c = structuredClone(x); x.kind.fill(0); x.base.fill(0); return fake.run(c, r); } } as FinishBackend, 'engine');
    assert.deepEqual(c.kinds, ['floor', 'prop']);
    // The bottom row looks at the floor in front: nearest there, and facing up more than towards the camera.
    const at = (x: number, y: number) => y * c.width + x, floor = at(160, 178), screen = at(120, 60), sky = at(2, 2);
    assert.equal(c.kinds[c.kind[floor] - 1], 'floor');
    assert.ok(c.normal[floor * 3 + 1] > 0.9 && c.normal[floor * 3 + 2] > 0);
    assert.ok(c.normal[screen * 3 + 2] > 0.95, 'the panel faces the camera');
    assert.ok(c.nearness[floor] > c.nearness[screen] && Math.max(...c.nearness) === 1);
    assert.deepEqual([c.nearness[sky], c.kind[sky], c.normal[sky * 3 + 2]], [0, 0, 0]);
    assert.equal(metadata.layout.status, 'kept', 'a model that overwrites its input does not change the check');
  });
  it('refuses a picture that moves the stage, is blank or has another size', async () => {
    const shifted = fakeFinish(m => ({ ...m, rgb: Uint8Array.from(m.rgb, (_, i) => { const p = Math.floor(i / 3), x = Math.max(0, (p % m.width) - 8); return m.rgb[(Math.floor(p / m.width) * m.width + x) * 3 + (i % 3)]; }) }));
    await assert.rejects(finish({}, shifted), refused('layout', /the picture moved by 8, 0 pixels/));
    await assert.rejects(finish({}, fakeFinish(m => ({ ...m, rgb: new Uint8Array(m.rgb.length).fill(90) }))), refused('output', /blank/));
    await assert.rejects(finish({}, fakeFinish(m => ({ ...m, width: 64, height: 64, rgb: new Uint8Array(64 * 64 * 3) }))), refused('output', /64×64, not 320×180/));
  });
  it('does not run the model when the view could not be checked afterwards', async () => {
    const fake = fakeFinish(), empty = fixtureTake({ instances: xs => xs.filter(i => i.id === 'floor').map(i => ({ ...i, position_m: { ...i.position_m, y: -500 } })) });
    await assert.rejects(finishStill(empty.bundle, job({ takeDigest: empty.digest }), fake, 'engine'), refused('view', /cannot be checked/));
    assert.equal(fake.runs, 0);
  });
  it('runs only the model and adapters that the job names', async () => {
    await assert.rejects(finish({}, null), refused('model', /No image model is installed/));
    for (const model of [{ ...FAKE_MODEL, digest: 'a'.repeat(64) }, { ...FAKE_MODEL, revision: 'fixture-2' }]) await assert.rejects(finish({ model }), refused('model', /this machine has fake-image-model@fixture-1/));
    const styled = fakeFinish(undefined, [FAKE_ADAPTER]), adapters = [{ ...FAKE_ADAPTER, weight: 0.7 }];
    await assert.rejects(finish({}, styled), refused('model', /adapters/));
    await assert.rejects(finish({ adapters }), refused('model', /adapters/));
    assert.deepEqual((await finish({ adapters }, styled)).metadata.adapters, adapters);
  });
  it('refuses a job outside the contract before it reads the take', async () => {
    const bad: [Parameters<typeof job>[0], RegExp][] = [
      [{ strength: MAX_STRENGTH + 0.01 }, /strength/], [{ strength: 0 }, /strength/], [{ strength: NaN }, /strength/], [{ steps: 1.5 }, /steps/], [{ guidance: -1 }, /guidance/], [{ seed: -1 }, /seed/], [{ seed: undefined }, /seed/],
      [{ prompt: '  ' }, /prompt/], [{ prompt: 'x'.repeat(4001) }, /prompt/], [{ negativePrompt: 3 }, /negativePrompt/],
      [{ controls: { depth: 0, normal: 0, segmentation: 0 } }, /At least one control/], [{ controls: { depth: 1 } }, /controls.normal/], [{ controls: { depth: 1, normal: 1, segmentation: 1, pose: 1 } }, /Unknown control "pose"/],
      [{ model: { id: 'm', revision: '1', digest: 'latest' } }, /SHA-256/], [{ model: { ...FAKE_MODEL, url: 'https://x.test' } }, /Unknown model field "url"/], [{ adapters: [FAKE_ADAPTER] }, /adapter 1 weight/],
    ];
    for (const [over, message] of bad) await assert.rejects(finishStill(new Uint8Array(), job(over), fakeFinish(), 'engine'), refused('request', message));
    await assert.rejects(finishStill(new Uint8Array(), { ...job(), approvedProxies: ['x'] }, fakeFinish(), 'engine'), refused('request', /Unknown parameter "approvedProxies"/));
  });
  it('shows when the file or its record was changed, and never passes as a still', async () => {
    const { png, metadata } = await finish(), info = inspectPng(png);
    assert.deepEqual(verifyFinish(png, { ...metadata, model: { ...metadata.model, id: 'other' } }), ['The metadata was changed']);
    const bare = encodePng(info.rgb, info.width, info.height), claims: FinishMetadata = { ...metadata, output: { mediaType: 'image/png', bytes: bare.length, sha256: sha256(bare) } };
    assert.deepEqual(verifyFinish(bare, { ...claims, binding: finishBinding(claims) }), ['The picture does not say how it was made']);
    assert.match(verifyFinish(png.slice(0, -20), metadata)[0], /does not decode/);
    const out = await new LocalReleaseGate().release({ takeId: 'take-a', takeDigest: take.digest, image: png, metadata: metadata as unknown as StillMetadata });
    assert.ok(!out.ok);
  });
});

describe('#1166 through the agent', () => {
  // On the CPU, because the fake needs no GPU. The real recipe asks for one, with enforced limits.
  const registry: RecipeEntry[] = [...RECIPES, { id: FINISH_RECIPE.id, version: FINISH_RECIPE.version, runtime: 'node', device: 'cpu', inputs: [...FINISH_RECIPE.inputs], outputs: [...FINISH_RECIPE.outputs], entry: 'render/testing/fake-finish-recipe.ts' }];
  const send = (mock: MockControlPlane, params: Record<string, unknown>) => mock.enqueue({
    jobId: 'finish-a', recipe: { id: 'finish.image', version: '1' }, inputs: [mock.addBlob('take', take.bundle)], params,
    outputs: [{ name: 'finish', maxBytes: 1024 * 1024, mediaType: 'image/png' }, { name: 'finish-meta', maxBytes: 64 * 1024, mediaType: 'application/json' }],
    limits: { wallClockMs: 20_000, scratchBytes: 48 * 1024 * 1024, inputBytes: 4 * 1024 * 1024 },
  });
  async function run(params: Record<string, unknown>, withFake = true) {
    const mock = new MockControlPlane(), bodies = new Map<string, Uint8Array>(), upload = mock.upload.bind(mock);
    mock.leaseMs = 30_000;
    mock.upload = async (identity, a, name, bytes) => { await upload(identity, a, name, bytes); bodies.set(name, Uint8Array.from(bytes)); };
    const { agent } = await enrolledAgent({ mock, agent: { sleep: async () => {}, ...(withFake ? { registry } : {}) } });
    send(mock, params);
    await agent.run(1);
    return { mock, bodies };
  }
  it('uploads the picture with its record', async () => {
    const { mock, bodies } = await run(job());
    assert.equal(mock.finals[0].status, 'succeeded', mock.finals[0].reason);
    const metadata = JSON.parse(Buffer.from(bodies.get('finish-meta')!).toString('utf8')) as FinishMetadata;
    assert.deepEqual(verifyFinish(bodies.get('finish')!, metadata), []);
    assert.match(metadata.base.renderer.engineDigest, /^[0-9a-f]{64}$/);
  });
  it('uploads nothing when the machine has another model', async () => {
    const { mock } = await run(job({ model: { ...FAKE_MODEL, revision: 'fixture-2' } }));
    assert.equal(mock.finals[0].status, 'failed');
    assert.match(mock.finals[0].reason!, /refused model: The job names fake-image-model@fixture-2/);
    assert.equal(mock.uploads.length, 0);
  });
  it('is not offered by an ordinary agent, as no model is installed', async () => {
    assert.ok(!RECIPES.some(r => r.id === FINISH_RECIPE.id));
    const { mock } = await run(job(), false);
    assert.equal(mock.uploads.length, 0);
    assert.ok(!mock.finals.some(f => f.status === 'succeeded'));
  });
});
