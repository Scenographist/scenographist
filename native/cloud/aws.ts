/**
 * AWS behind the #451 provider interface (#1442). Built and tested against
 * recorded shapes only: no account exists, nothing calls this, and no provider,
 * region, machine type or spend is approved.
 *
 * EC2 has no "stop at this time" field for an ordinary machine. So the stop is a
 * one-time EventBridge schedule that terminates it, which AWS runs with no part
 * of ours alive. It needs the machine's id, so it is made right after launch. A
 * machine whose stop could not be confirmed is terminated at once.
 */
import { AwsError, items, value, type AwsApi, type AwsCall, type Xml } from './aws-api';
import type { CreateRequest, ProvisionProvider } from './provision';

/** Where the farm's machines are found. Needed to check and remove them, also after an approval is withdrawn. */
export interface AwsFarm { farmTag: string; scheduleGroup: string }
/** What the owner approved for a launch. Nothing here has a default. */
export interface AwsLaunch {
  imageId: string;
  instanceType: string;
  /** Names the zone too, so a repeated launch request finds the first one. */
  subnetId: string;
  securityGroupId: string;
  rootDevice: string;
  diskGb: number;
  /** Role that the schedule uses: it may only terminate machines with the farm's tag. */
  stopRoleArn: string;
  maximumLifetimeMs: number;
  /** The recorded cap. The provisioner's budget counts against it. */
  cap: { currency: string; micros: number };
}

export const FARM_TAG = 'scenographist-farm', MACHINE_TAG = 'scenographist-machine';
/** The calls that `awsProvider` makes, and those of the separate reader. */
export const PROVISION_CALLS: readonly AwsCall[] = ['ec2:RunInstances', 'ec2:DescribeInstances', 'ec2:DescribeVolumes', 'ec2:TerminateInstances', 'ec2:DeleteVolume', 'scheduler:CreateSchedule', 'scheduler:GetSchedule', 'scheduler:DeleteSchedule'];
export const INVENTORY_CALLS: readonly AwsCall[] = ['ec2:DescribeInstances', 'ec2:DescribeVolumes', 'ec2:DescribeAddresses', 'ec2:DescribeSnapshots'];

/** A new machine can be missing from the lists for a while. */
const VISIBLE_AFTER_MS = 5 * 60_000;
const MAX_PAGES = 50;
const whole = (n: number) => Number.isSafeInteger(n) && n > 0;

export function launchProblem(l: AwsLaunch | null): string | null {
  if (!l) return 'no launch is approved';
  if (!whole(l.cap?.micros) || !/^[A-Z]{3}$/.test(l.cap?.currency)) return 'no spending cap is recorded';
  if (!whole(l.maximumLifetimeMs)) return 'no maximum lifetime is recorded';
  if (!whole(l.diskGb)) return 'no disk size is recorded';
  const shapes: [string, RegExp][] = [
    [l.imageId, /^ami-[0-9a-f]+$/], [l.instanceType, /^[a-z0-9-]+\.[a-z0-9-]+$/], [l.subnetId, /^subnet-[0-9a-f]+$/],
    [l.securityGroupId, /^sg-[0-9a-f]+$/], [l.rootDevice, /^\/dev\/[a-z0-9]+$/], [l.stopRoleArn, /^arn:aws:iam::\d{12}:role\/[\w+=,.@/-]+$/],
  ];
  return shapes.some(([v, shape]) => !shape.test(v)) ? 'the launch record is not complete' : null;
}

async function list(api: AwsApi, action: 'DescribeInstances' | 'DescribeVolumes' | 'DescribeSnapshots' | 'DescribeAddresses', set: string, tags: Record<string, string>): Promise<Xml[]> {
  const filter = Object.fromEntries(Object.entries(tags).flatMap(([k, v], i) => [[`Filter.${i + 1}.Name`, `tag:${k}`], [`Filter.${i + 1}.Value.1`, v]]));
  const found: Xml[] = [];
  let next = '';
  for (let page = 0; page < MAX_PAGES; page++) {
    const answer = await api.ec2(action, { ...filter, ...(action === 'DescribeSnapshots' ? { 'Owner.1': 'self' } : {}), ...(next ? { NextToken: next } : {}) });
    found.push(...items(answer, set));
    if (!(next = value(answer, 'nextToken'))) return found;
  }
  // Half a list would look like a clean one.
  throw new Error('The provider list has too many pages');
}
const instances = async (api: AwsApi, tags: Record<string, string>) =>
  (await list(api, 'DescribeInstances', 'reservationSet', tags)).flatMap(r => items(r, 'instancesSet')).map(i => ({ id: value(i, 'instanceId'), state: value(i, 'instanceState', 'name') }));
const ended = (state: string) => state === 'terminated';

export function awsProvider(api: AwsApi, farm: AwsFarm, launch: AwsLaunch | null, now: () => number) {
  if (!/^[a-z0-9-]{1,30}$/.test(farm.farmTag) || !/^[0-9a-zA-Z_-]{1,64}$/.test(farm.scheduleGroup)) throw new Error('Refused: no farm tag or schedule group');
  const approved = (): AwsLaunch => { const problem = launchProblem(launch); if (problem) throw new Error(`Refused: ${problem}`); return launch!; };
  const tags = (id: string) => ({ [FARM_TAG]: farm.farmTag, [MACHINE_TAG]: id });
  const stopName = (id: string) => {
    const name = `${farm.farmTag}_${id}`;
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) throw new Error('Refused: the machine id does not fit a provider name');
    return name;
  };
  /** The recorded stop, which also remembers the machine's own id. Null when there is none. */
  const readStop = async (id: string) => {
    try {
      const s = await api.schedule('GetSchedule', farm.scheduleGroup, stopName(id)) as { ScheduleExpression?: string; State?: string; CreationDate?: number; Target?: { Input?: string } };
      const ids = (JSON.parse(s.Target?.Input ?? '{}') as { InstanceIds?: string[] }).InstanceIds ?? [];
      return { at: s.ScheduleExpression ?? '', enabled: s.State === 'ENABLED', createdMs: (s.CreationDate ?? 0) * 1000, instanceId: ids.length === 1 ? ids[0] : '' };
    } catch (e) { if (e instanceof AwsError && e.status === 404) return null; throw e; }
  };
  const terminate = async (id: string) => {
    try { await api.ec2('TerminateInstances', { 'InstanceId.1': id }); return true; }
    catch (e) { if (e instanceof AwsError && e.code === 'InvalidInstanceID.NotFound') return false; throw e; }
  };

  return {
    async createInstance({ instanceId, farmTag, endsAtMs }: CreateRequest): Promise<void> {
      const l = approved(), name = stopName(instanceId);
      if (farmTag !== farm.farmTag) throw new Error('Refused: another farm');
      // Rounded down to a second, so that AWS never stops the machine later than approved.
      const stopMs = Math.floor(endsAtMs / 1000) * 1000;
      if (!Number.isFinite(endsAtMs) || stopMs <= now()) throw new Error('A create request needs a maximum lifetime');
      if (stopMs - now() > l.maximumLifetimeMs) throw new Error('Refused: longer than the approved lifetime');
      const tagged = (type: string, n: number) => Object.fromEntries([[`TagSpecification.${n}.ResourceType`, type],
        ...Object.entries(tags(instanceId)).flatMap(([k, v], i) => [[`TagSpecification.${n}.Tag.${i + 1}.Key`, k], [`TagSpecification.${n}.Tag.${i + 1}.Value`, v]])]);
      const answer = await api.ec2('RunInstances', {
        ImageId: l.imageId, InstanceType: l.instanceType, MinCount: '1', MaxCount: '1',
        // The same request again gives the same machine, also when the first answer was lost.
        ClientToken: name, SubnetId: l.subnetId, 'SecurityGroupId.1': l.securityGroupId,
        // The agent can also end the machine by shutting it down; that too removes it and its disk.
        InstanceInitiatedShutdownBehavior: 'terminate',
        'MetadataOptions.HttpTokens': 'required', 'MetadataOptions.HttpPutResponseHopLimit': '1',
        'BlockDeviceMapping.1.DeviceName': l.rootDevice, 'BlockDeviceMapping.1.Ebs.DeleteOnTermination': 'true', 'BlockDeviceMapping.1.Ebs.Encrypted': 'true',
        'BlockDeviceMapping.1.Ebs.VolumeSize': String(l.diskGb), 'BlockDeviceMapping.1.Ebs.VolumeType': 'gp3',
        ...tagged('instance', 1), ...tagged('volume', 2),
      });
      const [machine] = items(answer, 'instancesSet'), id = value(machine, 'instanceId');
      if (!/^i-[0-9a-f]+$/.test(id)) throw new Error('Unreadable provider answer');
      // A repeat of a request whose machine has since ended: nothing to guard. isRunning says so.
      if (['terminated', 'shutting-down'].includes(value(machine, 'instanceState', 'name'))) return;
      const at = `at(${new Date(stopMs).toISOString().slice(0, 19)})`;
      try {
        try {
          await api.schedule('CreateSchedule', farm.scheduleGroup, name, {
            ClientToken: name, ScheduleExpression: at, ScheduleExpressionTimezone: 'UTC', State: 'ENABLED',
            FlexibleTimeWindow: { Mode: 'OFF' }, ActionAfterCompletion: 'NONE',
            Target: { Arn: 'arn:aws:scheduler:::aws-sdk:ec2:terminateInstances', RoleArn: l.stopRoleArn, Input: JSON.stringify({ InstanceIds: [id] }) },
          });
        } catch (e) {
          // Made by an earlier try whose answer was lost: fine if it stops this machine at this time.
          if (!(e instanceof AwsError && e.status === 409)) throw e;
          const stop = await readStop(instanceId);
          if (!stop?.enabled || stop.at !== at || stop.instanceId !== id) throw e;
        }
      } catch (e) {
        await terminate(id);
        throw e;
      }
    },
    async isRunning(instanceId: string): Promise<boolean> {
      const seen = await instances(api, tags(instanceId));
      if (seen.length) return seen.some(i => i.state === 'pending' || i.state === 'running');
      const stop = await readStop(instanceId);
      if (stop && now() - stop.createdMs < VISIBLE_AFTER_MS) throw new Error('The provider does not list the machine yet');
      return false;
    },
    async destroyInstance(instanceId: string): Promise<boolean> {
      const seen = await instances(api, tags(instanceId)), left = seen.filter(i => !ended(i.state));
      for (const i of left) await terminate(i.id);
      if (left.length) return false;
      const stop = await readStop(instanceId);
      // Launched a moment ago and not listed yet: the stop record knows its id.
      if (!seen.length && stop?.instanceId && (await terminate(stop.instanceId) || now() - stop.createdMs < VISIBLE_AFTER_MS)) return false;
      const disks = await list(api, 'DescribeVolumes', 'volumeSet', tags(instanceId));
      for (const d of disks) if (value(d, 'status') === 'available') await api.ec2('DeleteVolume', { VolumeId: value(d, 'volumeId') });
      if (disks.length) return false;
      if (stop) await api.schedule('DeleteSchedule', farm.scheduleGroup, stopName(instanceId)).catch(e => { if (!(e instanceof AwsError && e.status === 404)) throw e; });
      return true;
    },
  } satisfies ProvisionProvider;
}

/** Everything billable with the farm's tag. For the separate reader, with its own keys and only the four lists. */
export function awsInventory(api: AwsApi) {
  return async (farmTag: string): Promise<{ id: string; kind: 'instance' | 'disk' | 'address' | 'snapshot' }[]> => {
    const tag = { [FARM_TAG]: farmTag };
    const [machines, disks, addresses, snapshots] = await Promise.all([
      instances(api, tag), list(api, 'DescribeVolumes', 'volumeSet', tag), list(api, 'DescribeAddresses', 'addressesSet', tag), list(api, 'DescribeSnapshots', 'snapshotSet', tag),
    ]);
    return [
      ...machines.filter(i => !ended(i.state)).map(i => ({ id: i.id, kind: 'instance' as const })),
      ...disks.map(d => ({ id: value(d, 'volumeId'), kind: 'disk' as const })),
      ...addresses.map(a => ({ id: value(a, 'allocationId'), kind: 'address' as const })),
      ...snapshots.map(s => ({ id: value(s, 'snapshotId'), kind: 'snapshot' as const })),
    ];
  };
}
