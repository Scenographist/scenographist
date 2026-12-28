/** #1442 on a stand-in for AWS. No account, no network and no spending. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { AWS_CALLS, AwsError, awsApi, items, parseXml, signAws, value } from './aws-api';
import { awsInventory, awsProvider, FARM_TAG, INVENTORY_CALLS, launchProblem, MACHINE_TAG, PROVISION_CALLS, type AwsLaunch } from './aws';
import { EgressRefused } from './egress';
import { FakeClock } from './lifecycle';
import { FakeAws, fixtureApi, GROUP, launch } from './testing/fake-aws';

const START = Date.UTC(2026, 11, 26, 12), MIN = 60_000, HOUR = 60 * MIN, farmTag = 'farm';
function setup(approved: AwsLaunch | null = launch) {
  const clock = new FakeClock(START), aws = new FakeAws(clock);
  return { clock, aws, provider: awsProvider(fixtureApi(aws, PROVISION_CALLS), { farmTag, scheduleGroup: GROUP }, approved, clock.now), inventory: awsInventory(fixtureApi(aws, INVENTORY_CALLS)) };
}
const request = { instanceId: 'vm-1', farmTag, endsAtMs: START + HOUR };
const calls = (aws: FakeAws) => aws.requests.map(r => r.call);

test('signs as AWS\'s own library does', async () => {
  // Made with botocore 1.45.8 for the same requests, keys and time.
  const keys = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' };
  const post = await signAws({ method: 'POST', url: 'https://ec2.eu-west-1.amazonaws.com/', body: 'Action=DescribeInstances&Version=2016-11-15', contentType: 'application/x-www-form-urlencoded; charset=utf-8', service: 'ec2', region: 'eu-west-1', keys, nowMs: START });
  assert.equal(post.authorization, 'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20261226/eu-west-1/ec2/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=61093dcbe9de8ea1ba47184754f37647219ced4d316e7e58cd3f1c55c47c0ca8');
  assert.equal(post['x-amz-date'], '20261226T120000Z');
  const del = await signAws({ method: 'DELETE', url: 'https://scheduler.eu-west-1.amazonaws.com/schedules/farm-vm-1?groupName=farm', body: '', service: 'scheduler', region: 'eu-west-1', keys: { ...keys, sessionToken: 'session+token/=' }, nowMs: START });
  assert.match(del.authorization, /SignedHeaders=host;x-amz-date;x-amz-security-token, Signature=488e5938c2d6c259530108c819531c40a94de55f0d47302d5dbe9fb03305b01b$/);
});

test('sends only the calls on the list, to one region, and follows no redirect', async () => {
  const sent: string[] = [], base = { region: 'eu-west-1', keys: { accessKeyId: 'a', secretAccessKey: 'b' }, now: () => START };
  const api = (allowed: typeof AWS_CALLS[number][], status = 200) => awsApi({ ...base, allowed, fetch: async url => { sent.push(url); return new Response('<a/>', { status }); } });
  await assert.rejects(api([]).ec2('DescribeInstances', {}), EgressRefused);
  await assert.rejects(api(['ec2:DescribeInstances']).ec2('RunInstances', {}), EgressRefused);
  await assert.rejects(api([...AWS_CALLS]).schedule('GetSchedule', 'g', '../../x'), EgressRefused);
  assert.deepEqual(sent, []);
  await api(['ec2:DescribeInstances']).ec2('DescribeInstances', {});
  assert.deepEqual(sent, ['https://ec2.eu-west-1.amazonaws.com/']);
  await assert.rejects(api(['ec2:DescribeInstances'], 302).ec2('DescribeInstances', {}), EgressRefused);
  for (const region of ['evil.example/', 'eu-west-1.evil.example', '']) assert.throws(() => awsApi({ ...base, region, allowed: [], fetch }), EgressRefused);
  assert.ok(!AWS_CALLS.some(c => /bedrock|sagemaker/i.test(c)));
});

test('reads its answers strictly', () => {
  assert.equal(value(items(parseXml('<r xmlns="x"><set><item><a>1 &lt; 2 &#x41;</a></item><item/></set></r>'), 'set')[0], 'a'), '1 < 2 A');
  for (const bad of ['', 'text', '<a>', '<a></b>', '<a/><b/>', '<!DOCTYPE a><a/>', '<a>&evil;</a>', '<a><!-- x --></a>', '<a>1 < 2</a>', `${'<a>'.repeat(50)}${'</a>'.repeat(50)}`])
    assert.throws(() => parseXml(bad), /Unreadable/, bad);
});

test('launches one machine with the tags, the encrypted disk and the stop that AWS runs itself', async () => {
  const { aws, clock, provider, inventory } = setup();
  await provider.createInstance({ ...request, endsAtMs: request.endsAtMs + 900 });
  assert.deepEqual(calls(aws), ['RunInstances', 'CreateSchedule']);
  const p = aws.requests[0].params;
  assert.deepEqual([p.MinCount, p.MaxCount, p.ClientToken, p.InstanceInitiatedShutdownBehavior, p['BlockDeviceMapping.1.Ebs.DeleteOnTermination'], p['BlockDeviceMapping.1.Ebs.Encrypted'], p['MetadataOptions.HttpTokens']],
    ['1', '1', 'farm_vm-1', 'terminate', 'true', 'true', 'required']);
  const [stop] = aws.stops.values(), [machine] = aws.machines.values();
  assert.deepEqual(machine.tags, { [FARM_TAG]: farmTag, [MACHINE_TAG]: 'vm-1' });
  assert.equal(stop.body.ScheduleExpression, 'at(2026-12-26T13:00:00)');
  assert.deepEqual(JSON.parse(stop.body.Target.Input), { InstanceIds: [machine.id] });
  assert.equal(await provider.isRunning('vm-1'), true);
  // Nothing of ours runs from here on.
  clock.advance(HOUR); aws.settle();
  clock.advance(MIN);
  assert.equal(await provider.isRunning('vm-1'), false);
  assert.deepEqual(await inventory(farmTag), []);
});

test('refuses to launch without a complete approval, and still removes what exists', async () => {
  const bad: [AwsLaunch | null, RegExp][] = [
    [null, /no launch is approved/], [{ ...launch, cap: { currency: 'XTS', micros: 0 } }, /no spending cap/], [{ ...launch, cap: undefined as never }, /no spending cap/],
    [{ ...launch, maximumLifetimeMs: 0 }, /no maximum lifetime/], [{ ...launch, imageId: '' }, /not complete/], [{ ...launch, stopRoleArn: 'role' }, /not complete/],
  ];
  for (const [record, why] of bad) {
    const { aws, provider } = setup(record);
    assert.match(launchProblem(record)!, why);
    await assert.rejects(provider.createInstance(request), why);
    assert.deepEqual(aws.requests, []);
  }
  const { aws, clock, provider } = setup();
  for (const change of [{ endsAtMs: START }, { endsAtMs: NaN }, { endsAtMs: START + 4 * HOUR }, { farmTag: 'other' }, { instanceId: 'a/b' }, { instanceId: 'x'.repeat(64) }])
    await assert.rejects(provider.createInstance({ ...request, ...change }));
  assert.deepEqual(aws.requests, []);
  await provider.createInstance(request);
  const withdrawn = awsProvider(fixtureApi(aws, PROVISION_CALLS), { farmTag, scheduleGroup: GROUP }, null, clock.now);
  assert.equal(await withdrawn.isRunning('vm-1'), true);
  assert.equal(await withdrawn.destroyInstance('vm-1'), false);
  clock.advance(MIN);
  assert.equal(await withdrawn.destroyInstance('vm-1'), true);
});

test('repeats a launch whose answer was lost without a second machine', async () => {
  const { aws, provider } = setup();
  aws.loseAnswers = 1;
  await assert.rejects(provider.createInstance(request), /connection reset/);
  await provider.createInstance(request);
  await provider.createInstance(request);
  assert.equal(aws.machines.size, 1);
  assert.equal(aws.stops.size, 1);
});

test('ends a machine at once when AWS did not confirm its stop time', async () => {
  const { aws, clock, provider } = setup();
  aws.refuse = 'CreateSchedule';
  await assert.rejects(provider.createInstance(request), (e: Error) => e instanceof AwsError && e.code === 'AccessDeniedException');
  assert.equal([...aws.machines.values()][0].state, 'shutting-down');
  clock.advance(MIN);
  // The same request finds the ended machine. It does not start another.
  await provider.createInstance(request);
  assert.equal(await provider.isRunning('vm-1'), false);
  assert.equal(await provider.destroyInstance('vm-1'), true);
  assert.equal(aws.machines.size, 1);
});

test('does not accept a stop that is for another machine or another time', async () => {
  const { aws, provider } = setup();
  await provider.createInstance(request);
  await assert.rejects(provider.createInstance({ ...request, endsAtMs: request.endsAtMs + MIN }), AwsError);
  assert.equal([...aws.machines.values()][0].state, 'shutting-down');
});

test('is done removing only when machine, disk and stop are gone', async () => {
  const { aws, clock, provider, inventory } = setup();
  await provider.createInstance(request);
  aws.volumes.set('vol-kept', { id: 'vol-kept', tags: { [FARM_TAG]: farmTag, [MACHINE_TAG]: 'vm-1' }, status: 'available' });
  aws.volumes.set('vol-other', { id: 'vol-other', tags: { [FARM_TAG]: 'other', [MACHINE_TAG]: 'vm-1' }, status: 'available' });
  assert.equal(await provider.destroyInstance('vm-1'), false);
  assert.equal(await provider.destroyInstance('vm-1'), false);
  clock.advance(MIN);
  assert.equal(await provider.destroyInstance('vm-1'), false);
  assert.equal(aws.stops.size, 1);
  assert.equal(await provider.destroyInstance('vm-1'), true);
  assert.deepEqual([[...aws.volumes.keys()], aws.stops.size, await inventory(farmTag)], [['vol-other'], 0, []]);
  assert.equal(await provider.destroyInstance('vm-1'), true);
});

test('does not call a machine gone because AWS does not list it yet', async () => {
  const { aws, clock, provider } = setup();
  aws.hiddenMs = 2 * MIN;
  await provider.createInstance(request);
  await assert.rejects(provider.isRunning('vm-1'), /not list the machine yet/);
  assert.equal(await provider.destroyInstance('vm-1'), false);
  clock.advance(2 * MIN);
  assert.equal(await provider.destroyInstance('vm-1'), false);
  clock.advance(MIN);
  assert.equal(await provider.destroyInstance('vm-1'), true);
});

test('lists every billable thing of the farm, over several pages, and nothing of anyone else', async () => {
  const { aws, clock, provider, inventory } = setup();
  for (const n of [1, 2, 3]) await provider.createInstance({ ...request, instanceId: `vm-${n}` });
  aws.addresses.set('eipalloc-1', { id: 'eipalloc-1', tags: { [FARM_TAG]: farmTag }, status: '' });
  aws.snapshots.set('snap-1', { id: 'snap-1', tags: { [FARM_TAG]: farmTag }, status: '' });
  aws.snapshots.set('snap-2', { id: 'snap-2', tags: { [FARM_TAG]: 'other' }, status: '' });
  const found = await inventory(farmTag);
  assert.deepEqual(['instance', 'disk', 'address', 'snapshot'].map(k => found.filter(f => f.kind === k).length), [3, 3, 1, 1]);
  // A list with no end is an error, never a short list.
  const endless = awsApi({ region: 'eu-west-1', allowed: INVENTORY_CALLS, keys: { accessKeyId: 'a', secretAccessKey: 'b' }, now: clock.now, fetch: async () => new Response('<r><nextToken>x</nextToken></r>') });
  await assert.rejects(awsInventory(endless)(farmTag), /too many pages/);
});

test('keeps keys and AWS\'s own words out of errors', async () => {
  const { aws, provider } = setup();
  aws.refuse = 'RunInstances';
  await assert.rejects(provider.createInstance(request), (e: Error) => {
    assert.equal(e.message, 'ec2:RunInstances answered 403 UnauthorizedOperation');
    return !/000000000000|fixture/.test(JSON.stringify(e) + e.stack);
  });
});

test('the role allows what the code calls and no more, and changes only what has the farm\'s tag', () => {
  const roles = JSON.parse(readFileSync(new URL('./aws-role.json', import.meta.url), 'utf8')) as Record<string, { Statement: { Sid: string; Action: string | string[]; Resource: string | string[]; Condition?: { StringEquals?: Record<string, string> } }[] }>;
  const actions = (role: string) => [...new Set(roles[role].Statement.flatMap(s => s.Action))].sort();
  assert.deepEqual(actions('provisioner'), [...PROVISION_CALLS, 'ec2:CreateTags', 'iam:PassRole'].sort());
  assert.deepEqual(actions('reader'), [...INVENTORY_CALLS].sort());
  assert.deepEqual(actions('stopRole'), ['ec2:TerminateInstances']);
  for (const s of Object.values(roles).flatMap(r => r.Statement)) {
    const acts = [s.Action].flat();
    assert.ok(!acts.some(a => a.includes('*')), s.Sid);
    if (acts.some(a => /Terminate|DeleteVolume/.test(a))) assert.equal(s.Condition?.StringEquals?.['aws:ResourceTag/scenographist-farm'], 'FARM_TAG');
    if ([s.Resource].flat().includes('*')) assert.ok(acts.every(a => a.startsWith('ec2:Describe')), s.Sid);
  }
});
