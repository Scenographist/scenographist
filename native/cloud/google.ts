/**
 * Google Compute Engine behind the #451 provider interface (#1443). Built and
 * tested against published shapes only: no account exists, nothing calls this,
 * and no provider, zone, machine type or spend is approved.
 *
 * Every launch names the time at which Google itself deletes the machine, in the
 * same request, so there is no moment without one.
 */
import { GoogleError, word, type GoogleApi, type GoogleCall, type Json } from './google-api';
import type { CreateRequest, ProvisionProvider } from './provision';

/** Where the farm's machines are found. Needed to check and remove them, also after an approval is withdrawn. */
export interface GoogleFarm { farmTag: string; zone: string }
/** What the owner approved for a launch. Nothing here has a default. */
export interface GoogleLaunch {
  machineType: string;
  gpu: { type: string; count: number } | null;
  /** projects/<project>/global/images/<image>: one image, never a family, which changes. */
  image: string;
  /** projects/<project>/regions/<region>/subnetworks/<name> */
  subnetwork: string;
  diskType: string;
  diskGb: number;
  maximumLifetimeMs: number;
  /** The recorded cap. The provisioner's budget counts against it. */
  cap: { currency: string; micros: number };
}
export const FARM_LABEL = 'scenographist-farm', MACHINE_LABEL = 'scenographist-machine';
/** The calls that `googleProvider` makes, and those of the separate reader. */
export const PROVISION_CALLS: readonly GoogleCall[] = ['instances.insert', 'instances.get', 'instances.delete', 'operations.wait', 'disks.aggregatedList', 'disks.delete'];
export const INVENTORY_CALLS: readonly GoogleCall[] = ['instances.aggregatedList', 'disks.aggregatedList', 'addresses.aggregatedList', 'snapshots.list'];

const MAX_PAGES = 50;
const whole = (n: number) => Number.isSafeInteger(n) && n > 0;
const last = (url: unknown) => String(url ?? '').split('/').at(-1)!;

export function launchProblem(l: GoogleLaunch | null): string | null {
  if (!l) return 'no launch is approved';
  if (!whole(l.cap?.micros) || !/^[A-Z]{3}$/.test(l.cap?.currency)) return 'no spending cap is recorded';
  if (!whole(l.maximumLifetimeMs)) return 'no maximum lifetime is recorded';
  if (!whole(l.diskGb) || (l.gpu && !whole(l.gpu.count))) return 'the launch record is not complete';
  const name = '[a-z0-9][a-z0-9-]*', shapes: [string, RegExp][] = [
    [l.machineType, new RegExp(`^${name}$`)], [l.diskType, new RegExp(`^${name}$`)], [l.gpu?.type ?? 'none', new RegExp(`^${name}$`)],
    [l.image, new RegExp(`^projects/${name}/global/images/${name}$`)], [l.subnetwork, new RegExp(`^projects/${name}/regions/${name}/subnetworks/${name}$`)],
  ];
  return shapes.some(([v, shape]) => !shape.test(v)) ? 'the launch record is not complete' : null;
}

async function list(api: GoogleApi, call: 'instances.aggregatedList' | 'disks.aggregatedList' | 'addresses.aggregatedList' | 'snapshots.list', labels: Record<string, string>): Promise<Json[]> {
  const filter = Object.entries(labels).map(([k, v]) => `(labels.${k} = "${v}")`).join(' ');
  const found: Json[] = [];
  let next = '';
  for (let page = 0; page < MAX_PAGES; page++) {
    const answer = await api(call, {}, { filter, ...(next ? { pageToken: next } : {}) });
    // A zone that did not answer may still hold machines.
    if (answer.unreachables?.length) throw new Error('The provider list is not complete');
    if (call === 'snapshots.list') found.push(...(answer.items ?? []));
    else for (const scope of Object.values((answer.items ?? {}) as Json)) found.push(...((scope as Json)[call.split('.')[0]] ?? []));
    if (!(next = answer.nextPageToken ?? '')) return found;
  }
  throw new Error('The provider list has too many pages');
}

export function googleProvider(api: GoogleApi, farm: GoogleFarm, launch: GoogleLaunch | null, now: () => number) {
  if (!/^[a-z][a-z0-9-]{0,29}$/.test(farm.farmTag) || !/^[a-z]+-[a-z]+\d+-[a-z]$/.test(farm.zone)) throw new Error('Refused: no farm label or zone');
  const { zone } = farm;
  const nameOf = (id: string) => {
    const name = `${farm.farmTag}-${id}`;
    if (!/^[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(name)) throw new Error('Refused: the machine id does not fit a provider name');
    return name;
  };
  const labels = (id: string) => ({ [FARM_LABEL]: farm.farmTag, [MACHINE_LABEL]: id });
  const read = async (id: string): Promise<Json | null> => {
    try { return await api('instances.get', { zone, name: nameOf(id) }); }
    catch (e) { if (e instanceof GoogleError && e.status === 404) return null; throw e; }
  };
  const gone = (e: unknown) => { if (!(e instanceof GoogleError && e.status === 404)) throw e; };

  return {
    async createInstance({ instanceId, farmTag, endsAtMs }: CreateRequest): Promise<void> {
      const problem = launchProblem(launch);
      if (problem) throw new Error(`Refused: ${problem}`);
      const l = launch!, name = nameOf(instanceId);
      if (farmTag !== farm.farmTag) throw new Error('Refused: another farm');
      // Rounded down to a second, so that Google never stops the machine later than approved.
      const stopMs = Math.floor(endsAtMs / 1000) * 1000;
      if (!Number.isFinite(endsAtMs) || stopMs <= now()) throw new Error('A create request needs a maximum lifetime');
      if (stopMs - now() > l.maximumLifetimeMs) throw new Error('Refused: longer than the approved lifetime');
      const at = new Date(stopMs).toISOString().replace('.000Z', 'Z');
      let operation: Json;
      try {
        operation = await api('instances.insert', { zone }, {}, {
          name, labels: labels(instanceId), machineType: `zones/${zone}/machineTypes/${l.machineType}`,
          ...(l.gpu ? { guestAccelerators: [{ acceleratorType: `zones/${zone}/acceleratorTypes/${l.gpu.type}`, acceleratorCount: l.gpu.count }] } : {}),
          scheduling: { terminationTime: at, instanceTerminationAction: 'DELETE', onHostMaintenance: 'TERMINATE', automaticRestart: false, provisioningModel: 'STANDARD' },
          disks: [{ boot: true, autoDelete: true, initializeParams: { sourceImage: l.image, diskType: `zones/${zone}/diskTypes/${l.diskType}`, diskSizeGb: String(l.diskGb), labels: labels(instanceId) } }],
          // No outside address and no Google identity on the machine.
          networkInterfaces: [{ subnetwork: l.subnetwork }], serviceAccounts: [],
        });
      } catch (e) {
        // The name is taken: by an earlier try whose answer was lost, if it is this machine with this end.
        if (!(e instanceof GoogleError && e.status === 409)) throw e;
        const there = await read(instanceId);
        if (there?.labels?.[FARM_LABEL] !== farmTag || there.scheduling?.instanceTerminationAction !== 'DELETE' || Date.parse(there.scheduling?.terminationTime) !== stopMs) throw e;
        return;
      }
      // Accepted is not made: Google says later that it has no such machine free, for example.
      if (operation.status !== 'DONE') operation = await api('operations.wait', { zone, name: last(operation.name) });
      if (operation.error) throw new GoogleError('instances.insert', Number(operation.httpErrorStatusCode) || 0, word(operation.error.errors?.[0]?.code));
      if (operation.status !== 'DONE') throw new Error('The machine is not made yet');
    },
    async isRunning(instanceId: string): Promise<boolean> {
      return ['PROVISIONING', 'STAGING', 'RUNNING', 'REPAIRING', 'PENDING'].includes((await read(instanceId))?.status);
    },
    async destroyInstance(instanceId: string): Promise<boolean> {
      const there = await read(instanceId);
      if (there) {
        if (there.labels?.[FARM_LABEL] !== farm.farmTag) throw new Error('Refused: not a machine of this farm');
        if (there.status !== 'STOPPING') await api('instances.delete', { zone, name: nameOf(instanceId) }).catch(gone);
        return false;
      }
      const disks = await list(api, 'disks.aggregatedList', labels(instanceId));
      for (const d of disks) if (!d.users?.length) await api('disks.delete', { zone: last(d.zone), name: d.name }).catch(gone);
      return !disks.length;
    },
  } satisfies ProvisionProvider;
}

/** Everything billable with the farm's label. For the separate reader, with its own read-only key. */
export function googleInventory(api: GoogleApi) {
  return async (farmTag: string): Promise<{ id: string; kind: 'instance' | 'disk' | 'address' | 'snapshot' }[]> => {
    const label = { [FARM_LABEL]: farmTag };
    const kinds = [['instance', 'instances.aggregatedList'], ['disk', 'disks.aggregatedList'], ['address', 'addresses.aggregatedList'], ['snapshot', 'snapshots.list']] as const;
    // A stopped machine still pays for its disk, so any machine that exists is listed.
    return (await Promise.all(kinds.map(async ([kind, call]) => (await list(api, call, label)).map(r => ({ id: String(r.name), kind }))))).flat();
  };
}
