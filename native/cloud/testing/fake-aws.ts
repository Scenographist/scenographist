/**
 * A stand-in for the few EC2 and EventBridge Scheduler calls the farm makes, in
 * memory and on a fake clock. The answers have the shapes that AWS publishes. It
 * is not AWS: what it does about timing, limits and permissions is made up.
 */
import { awsApi, type AwsCall } from '../aws-api';
import { awsInventory, awsProvider, INVENTORY_CALLS, PROVISION_CALLS, type AwsLaunch } from '../aws';
import type { Cloud } from './rehearsal';

export const REGION = 'eu-west-1', GROUP = 'fixture-farm';
export const launch: AwsLaunch = {
  imageId: 'ami-0123456789abcdef0', instanceType: 'fixture.large', subnetId: 'subnet-0a', securityGroupId: 'sg-0b', rootDevice: '/dev/sda1', diskGb: 100,
  stopRoleArn: 'arn:aws:iam::000000000000:role/farm-stop', maximumLifetimeMs: 3 * 3_600_000, cap: { currency: 'XTS', micros: 5_000_000 },
};
interface Machine { id: string; token: string; tags: Record<string, string>; state: string; changesAt: number; madeAt: number }
interface Item { id: string; tags: Record<string, string>; machine?: string; status: string }
interface Stop { body: Record<string, any>; madeAt: number }
const TITLE = { ec2: 'http://ec2.amazonaws.com/doc/2016-11-15/' };

export class FakeAws {
  machines = new Map<string, Machine>();
  volumes = new Map<string, Item>();
  addresses = new Map<string, Item>();
  snapshots = new Map<string, Item>();
  stops = new Map<string, Stop>();
  readonly requests: { call: string; params: Record<string, string>; host: string; authorization: string }[] = [];
  readonly history = new Map<string, { kind: 'instance' | 'disk'; startMs: number; endMs: number | null }>();
  /** Next N changing requests take effect, but their answer is lost. */
  loseAnswers = 0;
  /** The next request of this name is refused, changing nothing. */
  refuse: string | null = null;
  /** How long a new machine is missing from the lists. */
  hiddenMs = 0;
  pageSize = 1;
  private seq = 0;
  constructor(readonly clock: { now(): number }) {}

  private end(m: Machine) { if (!['shutting-down', 'terminated'].includes(m.state)) { m.state = 'shutting-down'; m.changesAt = this.clock.now() + 45_000; } }
  /** AWS's own timers: they run whether or not anything of ours is alive. */
  settle() {
    const now = this.clock.now();
    for (const { body } of this.stops.values()) {
      const at = Date.parse(`${/^at\((.+)\)$/.exec(body.ScheduleExpression)![1]}Z`);
      if (body.State === 'ENABLED' && now >= at && !body.ran) { body.ran = true; for (const id of JSON.parse(body.Target.Input).InstanceIds) { const m = this.machines.get(id); if (m) this.end(m); } }
    }
    for (const m of this.machines.values()) {
      if (now < m.changesAt) continue;
      if (m.state === 'pending') m.state = 'running';
      else if (m.state === 'shutting-down') {
        m.state = 'terminated';
        this.history.get(m.id)!.endMs = m.changesAt;
        for (const v of this.volumes.values()) if (v.machine === m.id) { this.volumes.delete(v.id); this.history.get(v.id)!.endMs = m.changesAt; }
      }
    }
  }
  fetch = async (url: string, init: RequestInit): Promise<Response> => {
    this.settle();
    const { host, pathname, searchParams } = new URL(url), headers = init.headers as Record<string, string>;
    const ec2 = host === `ec2.${REGION}.amazonaws.com`, params = ec2 ? Object.fromEntries(new URLSearchParams(String(init.body))) : {};
    if (!ec2 && host !== `scheduler.${REGION}.amazonaws.com`) return new Response(null, { status: 502 });
    const verb = { POST: 'CreateSchedule', GET: 'GetSchedule', DELETE: 'DeleteSchedule' }[init.method!]!;
    const call = ec2 ? params.Action : verb;
    this.requests.push({ call, params, host, authorization: headers.authorization });
    if (!headers.authorization?.startsWith('AWS4-HMAC-SHA256 Credential=FIXTURE')) return this.fail('AuthFailure', 401);
    if (this.refuse === call) { this.refuse = null; return ec2 ? this.fail('UnauthorizedOperation', 403) : new Response('{}', { status: 403, headers: { 'x-amzn-errortype': 'AccessDeniedException' } }); }
    const answer = ec2 ? this.ec2(call, params) : this.scheduler(call, decodeURIComponent(pathname.split('/')[2]), searchParams.get('groupName'), init.body as string);
    if (this.loseAnswers > 0 && !/^(Describe|Get)/.test(call)) { this.loseAnswers -= 1; throw new Error('connection reset'); }
    return answer;
  };
  private xml(name: string, inner: string) {
    return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<${name}Response xmlns="${TITLE.ec2}">\n    <requestId>00000000-0000-0000-0000-000000000000</requestId>${inner}</${name}Response>`, { headers: { 'content-type': 'text/xml;charset=UTF-8' } });
  }
  private fail(code: string, status = 400) {
    return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<Response><Errors><Error><Code>${code}</Code><Message>account 000000000000 &amp; role farm</Message></Error></Errors><RequestID>0</RequestID></Response>`, { status });
  }
  private tagSet = (tags: Record<string, string>) => `<tagSet>${Object.entries(tags).map(([k, v]) => `<item><key>${k}</key><value>${v}</value></item>`).join('')}</tagSet>`;
  private machine = (m: Machine) => `<item><instanceId>${m.id}</instanceId><instanceState><code>0</code><name>${m.state}</name></instanceState><clientToken>${m.token}</clientToken>${this.tagSet(m.tags)}</item>`;
  private page<T extends { tags: Record<string, string> }>(p: Record<string, string>, all: T[], set: string, show: (t: T) => string) {
    const wanted = Object.keys(p).filter(k => /^Filter\.\d+\.Name$/.test(k)).map(k => [p[k].replace(/^tag:/, ''), p[k.replace('Name', 'Value.1')]]);
    const found = all.filter(t => wanted.every(([k, v]) => t.tags[k] === v)), from = Number(p.NextToken ?? 0), next = from + this.pageSize;
    return this.xml(p.Action, `<${set}>${found.slice(from, next).map(show).join('')}</${set}>${next < found.length ? `<nextToken>${next}</nextToken>` : '<nextToken/>'}`);
  }
  private ec2(action: string, p: Record<string, string>): Response {
    const now = this.clock.now();
    if (action === 'RunInstances') {
      let m = [...this.machines.values()].find(x => x.token === p.ClientToken);
      if (!m) {
        const tags = (n: number) => Object.fromEntries([1, 2].map(i => [p[`TagSpecification.${n}.Tag.${i}.Key`], p[`TagSpecification.${n}.Tag.${i}.Value`]]));
        const id = `i-${(++this.seq).toString(16).padStart(17, '0')}`, disk = id.replace('i-', 'vol-');
        m = { id, token: p.ClientToken, tags: tags(1), state: 'pending', changesAt: now + 45_000, madeAt: now };
        this.machines.set(id, m);
        this.volumes.set(disk, { id: disk, tags: tags(2), machine: id, status: 'in-use' });
        this.history.set(id, { kind: 'instance', startMs: now, endMs: null });
        this.history.set(disk, { kind: 'disk', startMs: now, endMs: null });
      }
      return this.xml(action, `<reservationId>r-1</reservationId><instancesSet>${this.machine(m)}</instancesSet>`);
    }
    if (action === 'DescribeInstances') return this.page(p, [...this.machines.values()].filter(m => now >= m.madeAt + this.hiddenMs), 'reservationSet', m => `<item><reservationId>r-1</reservationId><instancesSet>${this.machine(m)}</instancesSet></item>`);
    if (action === 'DescribeVolumes') return this.page(p, [...this.volumes.values()], 'volumeSet', v => `<item><volumeId>${v.id}</volumeId><status>${v.status}</status></item>`);
    if (action === 'DescribeAddresses') return this.page({ ...p }, [...this.addresses.values()], 'addressesSet', a => `<item><allocationId>${a.id}</allocationId></item>`);
    if (action === 'DescribeSnapshots') return p['Owner.1'] === 'self' ? this.page(p, [...this.snapshots.values()], 'snapshotSet', s => `<item><snapshotId>${s.id}</snapshotId></item>`) : this.fail('InvalidParameterValue');
    if (action === 'TerminateInstances') {
      const m = this.machines.get(p['InstanceId.1']);
      if (!m || now < m.madeAt + this.hiddenMs) return this.fail('InvalidInstanceID.NotFound');
      this.end(m);
      return this.xml(action, `<instancesSet><item><instanceId>${m.id}</instanceId><currentState><name>${m.state}</name></currentState></item></instancesSet>`);
    }
    if (action === 'DeleteVolume') return this.volumes.delete(p.VolumeId) ? this.xml(action, '<return>true</return>') : this.fail('InvalidVolume.NotFound');
    return this.fail('InvalidAction');
  }
  private scheduler(call: string, name: string, group: string | null, text: string): Response {
    const json = (body: object, status = 200, type?: string) => Response.json(body, { status, headers: type ? { 'x-amzn-errortype': `${type}:http://internal.amazon.com/` } : {} });
    if (call === 'CreateSchedule') {
      const body = JSON.parse(text);
      if (body.GroupName !== GROUP) return json({}, 404, 'ResourceNotFoundException');
      // Refused even for the same token: the adapter has to look at what is there.
      if (this.stops.has(name)) return json({}, 409, 'ConflictException');
      this.stops.set(name, { body, madeAt: this.clock.now() });
      return json({ ScheduleArn: 'arn' });
    }
    const stop = group === GROUP ? this.stops.get(name) : undefined;
    if (!stop) return json({}, 404, 'ResourceNotFoundException');
    if (call === 'GetSchedule') return json({ ...stop.body, CreationDate: stop.madeAt / 1000 });
    this.stops.delete(name);
    return json({});
  }
}

export const fixtureApi = (aws: FakeAws, allowed: readonly AwsCall[]) =>
  awsApi({ region: REGION, allowed, keys: { accessKeyId: 'FIXTURE', secretAccessKey: 'fixture' }, now: () => aws.clock.now(), fetch: aws.fetch });

export function awsCloud(clock: { now(): number }, farmTag: string): Cloud {
  const aws = new FakeAws(clock);
  return {
    providerName: 'aws-stand-in', provider: awsProvider(fixtureApi(aws, PROVISION_CALLS), { farmTag, scheduleGroup: GROUP }, launch, clock.now),
    inventory: awsInventory(fixtureApi(aws, INVENTORY_CALLS)), loseAnswers: n => { aws.loseAnswers = n; },
    history: () => { aws.settle(); return [...aws.history].map(([id, h]) => ({ id, ...h })); },
  };
}
