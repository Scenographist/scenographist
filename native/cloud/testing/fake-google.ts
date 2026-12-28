/**
 * A stand-in for the few Compute Engine calls the farm makes, in memory and on a
 * fake clock. The answers have the shapes that Google publishes. It is not
 * Google: what it does about timing, limits and permissions is made up.
 */
import { googleApi, type GoogleCall, type Json } from '../google-api';
import { googleInventory, googleProvider, INVENTORY_CALLS, PROVISION_CALLS, type GoogleLaunch } from '../google';
import type { Cloud } from './rehearsal';

export const PROJECT = 'fixture-project', ZONE = 'europe-west4-a';
export const launch: GoogleLaunch = {
  machineType: 'fixture-standard-4', gpu: { type: 'fixture-gpu', count: 1 }, image: 'projects/fixture-project/global/images/farm-1', subnetwork: 'projects/fixture-project/regions/europe-west4/subnetworks/farm',
  diskType: 'pd-balanced', diskGb: 100, maximumLifetimeMs: 3 * 3_600_000, cap: { currency: 'XTS', micros: 5_000_000 },
};
export class FakeGoogle {
  machines = new Map<string, Json & { changesAt: number }>();
  disks = new Map<string, Json>();
  addresses = new Map<string, Json>();
  snapshots = new Map<string, Json>();
  operations = new Map<string, Json>();
  readonly requests: { method: string; path: string; body: Json | null }[] = [];
  readonly history = new Map<string, { kind: 'instance' | 'disk'; startMs: number; endMs: number | null }>();
  /** Next N changing requests take effect, but their answer is lost. */
  loseAnswers = 0;
  /** The next launch is accepted and then fails with this code. */
  failInsert: string | null = null;
  slowInsert = false;
  unreachable = false;
  pageSize = 1;
  constructor(readonly clock: { now(): number }) {}

  private end(m: Json) { if (m.status !== 'STOPPING') { m.status = 'STOPPING'; m.changesAt = this.clock.now() + 45_000; } }
  /** Google's own timers: they run whether or not anything of ours is alive. */
  settle() {
    const now = this.clock.now();
    for (const m of this.machines.values()) {
      if (now >= Date.parse(m.scheduling.terminationTime)) this.end(m);
      if (now < m.changesAt) continue;
      if (m.status === 'PROVISIONING') m.status = 'RUNNING';
      else if (m.status === 'STOPPING') {
        this.machines.delete(m.name);
        this.history.get(m.name)!.endMs = m.changesAt;
        if (this.disks.get(m.name)?.auto) { this.disks.delete(m.name); this.history.get(`${m.name}-disk`)!.endMs = m.changesAt; }
      }
    }
  }
  fetch = async (url: string, init: RequestInit): Promise<Response> => {
    this.settle();
    const { origin, pathname, searchParams } = new URL(url), prefix = `/compute/v1/projects/${PROJECT}/`;
    if (origin !== 'https://compute.googleapis.com' || !pathname.startsWith(prefix)) return new Response(null, { status: 502 });
    const path = pathname.slice(prefix.length), body = init.body ? JSON.parse(String(init.body)) as Json : null;
    this.requests.push({ method: init.method!, path, body });
    if ((init.headers as Record<string, string>).authorization !== 'Bearer fixture') return this.fail(401, 'authError');
    const answer = this.answer(`${init.method} ${path}`, path.split('/').at(-1)!, body, searchParams);
    if (this.loseAnswers > 0 && init.method !== 'GET') { this.loseAnswers -= 1; throw new Error('connection reset'); }
    return answer;
  };
  private fail = (status: number, reason: string) => Response.json({ error: { code: status, message: `projects/${PROJECT} said no`, errors: [{ reason }] } }, { status });
  private operation(name: string, status = 'DONE', error?: string) {
    const op = { kind: 'compute#operation', name, status, ...(error ? { httpErrorStatusCode: 503, error: { errors: [{ code: error, message: `projects/${PROJECT}` }] } } : {}) };
    this.operations.set(name, op);
    return op;
  }
  private page(all: Json[], q: URLSearchParams, set: string | null) {
    const wanted = [...(q.get('filter') ?? '').matchAll(/\(labels\.([a-z-]+) = "([^"]+)"\)/g)].map(m => [m[1], m[2]]);
    const found = all.filter(t => wanted.every(([k, v]) => t.labels?.[k] === v)), from = Number(q.get('pageToken') ?? 0), next = from + this.pageSize;
    const items = found.slice(from, next), scopes: Json = { 'zones/other-zone': { warning: { code: 'NO_RESULTS_ON_PAGE' } } };
    if (items.length) scopes[`zones/${ZONE}`] = { [set ?? '']: items };
    return Response.json({ ...(set ? { items: scopes } : items.length ? { items } : {}), ...(next < found.length ? { nextPageToken: String(next) } : {}), ...(this.unreachable ? { unreachables: ['zones/x'] } : {}) });
  }
  private answer(key: string, name: string, body: Json | null, q: URLSearchParams): Response {
    const now = this.clock.now(), zone = `zones/${ZONE}/`;
    if (key === `POST ${zone}instances`) {
      const m = body!;
      if (this.machines.has(m.name)) return this.fail(409, 'alreadyExists');
      const op = `operation-${this.operations.size + 1}`;
      if (this.failInsert) { this.operation(op, 'DONE', this.failInsert); this.failInsert = null; return Response.json({ name: op, status: 'RUNNING' }); }
      this.machines.set(m.name, { ...m, status: 'PROVISIONING', changesAt: now + 45_000 });
      this.disks.set(m.name, { name: m.name, labels: m.disks[0].initializeParams.labels, zone: `https://www.googleapis.com/x/${ZONE}`, users: ['x'], auto: m.disks[0].autoDelete });
      this.history.set(m.name, { kind: 'instance', startMs: now, endMs: null });
      this.history.set(`${m.name}-disk`, { kind: 'disk', startMs: now, endMs: null });
      this.operation(op, this.slowInsert ? 'RUNNING' : 'DONE');
      return Response.json({ name: op, status: 'RUNNING' });
    }
    if (key.startsWith(`POST ${zone}operations/`)) return Response.json(this.operations.get(key.split('/')[3]));
    if (key.startsWith(`GET ${zone}instances/`)) return this.machines.has(name) ? Response.json(this.machines.get(name)) : this.fail(404, 'notFound');
    if (key.startsWith(`DELETE ${zone}instances/`)) { const m = this.machines.get(name); if (!m) return this.fail(404, 'notFound'); this.end(m); return Response.json({ name: 'operation-d', status: 'RUNNING' }); }
    if (key.startsWith(`DELETE ${zone}disks/`)) return this.disks.delete(name) ? Response.json({ name: 'operation-d', status: 'RUNNING' }) : this.fail(404, 'notFound');
    if (key === 'GET aggregated/instances') return this.page([...this.machines.values()], q, 'instances');
    if (key === 'GET aggregated/disks') return this.page([...this.disks.values()], q, 'disks');
    if (key === 'GET aggregated/addresses') return this.page([...this.addresses.values()], q, 'addresses');
    if (key === 'GET global/snapshots') return this.page([...this.snapshots.values()], q, null);
    return this.fail(404, 'notFound');
  }
}
export const fixtureApi = (google: FakeGoogle, allowed: readonly GoogleCall[]) => googleApi({ project: PROJECT, allowed, token: async () => 'fixture', fetch: google.fetch });

export function googleCloud(clock: { now(): number }, farmTag: string): Cloud {
  const google = new FakeGoogle(clock);
  return {
    providerName: 'google-stand-in', provider: googleProvider(fixtureApi(google, PROVISION_CALLS), { farmTag, zone: ZONE }, launch, clock.now),
    inventory: googleInventory(fixtureApi(google, INVENTORY_CALLS)), loseAnswers: n => { google.loseAnswers = n; },
    history: () => { google.settle(); return [...google.history].map(([id, h]) => ({ id, ...h })); },
  };
}
