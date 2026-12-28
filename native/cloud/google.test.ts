/** #1443 on a stand-in for Google Cloud. No account, no network and no spending. */
import assert from 'node:assert/strict';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import { EgressRefused } from './egress';
import { FARM_LABEL, googleInventory, googleProvider, INVENTORY_CALLS, launchProblem, MACHINE_LABEL, PROVISION_CALLS, type GoogleLaunch } from './google';
import { GOOGLE_CALLS, googleApi, GoogleError, serviceAccountToken, type GoogleCall } from './google-api';
import { FakeClock } from './lifecycle';
import { FakeGoogle, fixtureApi, launch, PROJECT, ZONE } from './testing/fake-google';

const START = Date.UTC(2026, 11, 26, 12), MIN = 60_000, HOUR = 60 * MIN, farmTag = 'farm', farm = { farmTag, zone: ZONE };
function setup(approved: GoogleLaunch | null = launch) {
  const clock = new FakeClock(START), google = new FakeGoogle(clock);
  return { clock, google, provider: googleProvider(fixtureApi(google, PROVISION_CALLS), farm, approved, clock.now), inventory: googleInventory(fixtureApi(google, INVENTORY_CALLS)) };
}
const request = { instanceId: 'vm-1', farmTag, endsAtMs: START + HOUR };
const code = (reason: string) => (e: Error) => e instanceof GoogleError && e.reason === reason;

test('sends only the calls on the list, to one project, and follows no redirect', async () => {
  const sent: string[] = [];
  const api = (allowed: GoogleCall[], status = 200) => googleApi({ project: PROJECT, allowed, token: async () => 't', fetch: async url => { sent.push(url); return Response.json({}, { status }); } });
  await assert.rejects(api([])('instances.get', { zone: ZONE, name: 'a' }), EgressRefused);
  for (const name of ['../x', 'a/b', 'a?b', '%2e', '', undefined]) await assert.rejects(api([...GOOGLE_CALLS])('instances.get', { zone: ZONE, name }), EgressRefused);
  assert.deepEqual(sent, []);
  await api(['instances.get'])('instances.get', { zone: ZONE, name: 'a' });
  assert.deepEqual(sent, [`https://compute.googleapis.com/compute/v1/projects/${PROJECT}/zones/${ZONE}/instances/a`]);
  await assert.rejects(api(['instances.get'], 302)('instances.get', { zone: ZONE, name: 'a' }), EgressRefused);
  for (const project of ['a/b', '../other', '']) assert.throws(() => googleApi({ project, allowed: [], token: async () => '', fetch }), EgressRefused);
});

test('exchanges a signed claim for a token and uses it until shortly before its end', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 }), clock = new FakeClock(START), claims: string[] = [];
  let ok = true;
  const token = serviceAccountToken({ email: 'farm@example.test', privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, scope: 'compute.readonly', now: clock.now, fetch: async (url, init) => {
    assert.equal(url, 'https://oauth2.googleapis.com/token');
    claims.push(new URLSearchParams(String(init.body)).get('assertion')!);
    return ok ? Response.json({ access_token: `token-${claims.length}`, expires_in: 3600 }) : Response.json({ error: 'farm@example.test is unknown' }, { status: 401 });
  } });
  assert.deepEqual([await token(), await token()], ['token-1', 'token-1']);
  const [head, body, signature] = claims[0].split('.');
  assert.ok(createVerify('RSA-SHA256').update(`${head}.${body}`).verify(publicKey, signature, 'base64url'));
  assert.deepEqual(JSON.parse(Buffer.from(body, 'base64url').toString()), { iss: 'farm@example.test', scope: 'https://www.googleapis.com/auth/compute.readonly', aud: 'https://oauth2.googleapis.com/token', iat: START / 1000, exp: START / 1000 + 3600 });
  clock.advance(55 * MIN);
  assert.equal(await token(), 'token-2');
  ok = false;
  clock.advance(HOUR);
  await assert.rejects(token(), (e: Error) => e.message === 'token answered 401 refused');
});

test('launches one machine that Google itself deletes at its end', async () => {
  const { google, clock, provider, inventory } = setup();
  await provider.createInstance({ ...request, endsAtMs: request.endsAtMs + 900 });
  const body = google.requests[0].body!;
  assert.deepEqual([body.name, body.labels], ['farm-vm-1', { [FARM_LABEL]: farmTag, [MACHINE_LABEL]: 'vm-1' }]);
  assert.deepEqual([body.scheduling.terminationTime, body.scheduling.instanceTerminationAction, body.scheduling.automaticRestart], ['2026-12-26T13:00:00Z', 'DELETE', false]);
  assert.deepEqual([body.disks[0].autoDelete, body.disks[0].initializeParams.labels, body.networkInterfaces, body.serviceAccounts], [true, body.labels, [{ subnetwork: launch.subnetwork }], []]);
  assert.equal(await provider.isRunning('vm-1'), true);
  // Nothing of ours runs from here on.
  clock.advance(HOUR); google.settle();
  clock.advance(MIN);
  assert.equal(await provider.isRunning('vm-1'), false);
  assert.deepEqual(await inventory(farmTag), []);
});

test('refuses to launch without a complete approval, and still removes what exists', async () => {
  const bad: [GoogleLaunch | null, RegExp][] = [
    [null, /no launch is approved/], [{ ...launch, cap: { currency: 'XTS', micros: 0 } }, /no spending cap/], [{ ...launch, cap: undefined as never }, /no spending cap/],
    [{ ...launch, maximumLifetimeMs: 0 }, /no maximum lifetime/], [{ ...launch, image: 'projects/fixture-project/global/images/family/farm' }, /not complete/], [{ ...launch, gpu: { type: 'a', count: 0 } }, /not complete/],
  ];
  for (const [record, why] of bad) {
    const { google, provider } = setup(record);
    assert.match(launchProblem(record)!, why);
    await assert.rejects(provider.createInstance(request), why);
    assert.deepEqual(google.requests, []);
  }
  const { google, clock, provider } = setup();
  for (const change of [{ endsAtMs: START }, { endsAtMs: NaN }, { endsAtMs: START + 4 * HOUR }, { farmTag: 'other' }, { instanceId: 'a/b' }, { instanceId: 'x'.repeat(64) }])
    await assert.rejects(provider.createInstance({ ...request, ...change }));
  assert.deepEqual(google.requests, []);
  await provider.createInstance(request);
  const withdrawn = googleProvider(fixtureApi(google, PROVISION_CALLS), farm, null, clock.now);
  assert.equal(await withdrawn.destroyInstance('vm-1'), false);
  clock.advance(MIN);
  assert.equal(await withdrawn.destroyInstance('vm-1'), true);
});

test('repeats a launch whose answer was lost without a second machine, and accepts only its own', async () => {
  const { google, provider } = setup();
  google.loseAnswers = 1;
  await assert.rejects(provider.createInstance(request), /connection reset/);
  await provider.createInstance(request);
  assert.equal(google.machines.size, 1);
  await assert.rejects(provider.createInstance({ ...request, endsAtMs: request.endsAtMs + MIN }), code('alreadyExists'));
  google.machines.get('farm-vm-1')!.labels = {};
  await assert.rejects(provider.createInstance(request), code('alreadyExists'));
  await assert.rejects(provider.destroyInstance('vm-1'), /not a machine of this farm/);
});

test('says when Google has none free, and does not call a launch done before it is', async () => {
  const { google, provider } = setup();
  google.failInsert = 'ZONE_RESOURCE_POOL_EXHAUSTED';
  await assert.rejects(provider.createInstance(request), (e: Error) => e.message === 'instances.insert answered 503 ZONE_RESOURCE_POOL_EXHAUSTED');
  assert.equal(await provider.isRunning('vm-1'), false);
  google.slowInsert = true;
  await assert.rejects(provider.createInstance(request), /not made yet/);
  await provider.createInstance(request);
  assert.equal(google.machines.size, 1);
});

test('is done removing only when machine and disk are gone', async () => {
  const { google, clock, provider, inventory } = setup();
  await provider.createInstance(request);
  const mine = { [FARM_LABEL]: farmTag, [MACHINE_LABEL]: 'vm-1' };
  google.disks.set('kept', { name: 'kept', labels: mine, zone: `x/${ZONE}` });
  google.disks.set('other', { name: 'other', labels: { ...mine, [FARM_LABEL]: 'other' }, zone: `x/${ZONE}` });
  assert.equal(await provider.destroyInstance('vm-1'), false);
  assert.equal(await provider.destroyInstance('vm-1'), false);
  clock.advance(MIN);
  assert.equal(await provider.destroyInstance('vm-1'), false);
  assert.equal(await provider.destroyInstance('vm-1'), true);
  assert.deepEqual([[...google.disks.keys()], await inventory(farmTag)], [['other'], []]);
});

test('lists every billable thing of the farm, over several pages, and never a part as the whole', async () => {
  const { google, provider, inventory } = setup();
  for (const n of [1, 2, 3]) await provider.createInstance({ ...request, instanceId: `vm-${n}` });
  google.addresses.set('a', { name: 'a', labels: { [FARM_LABEL]: farmTag } });
  google.snapshots.set('s', { name: 's', labels: { [FARM_LABEL]: farmTag } });
  google.snapshots.set('t', { name: 't', labels: { [FARM_LABEL]: 'other' } });
  const found = await inventory(farmTag);
  assert.deepEqual(['instance', 'disk', 'address', 'snapshot'].map(k => found.filter(f => f.kind === k).length), [3, 3, 1, 1]);
  google.unreachable = true;
  await assert.rejects(inventory(farmTag), /not complete/);
  const endless = googleApi({ project: PROJECT, allowed: INVENTORY_CALLS, token: async () => 't', fetch: async () => Response.json({ nextPageToken: 'x' }) });
  await assert.rejects(googleInventory(endless)(farmTag), /too many pages/);
});
