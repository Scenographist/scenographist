/**
 * A second, made-up provider that differs from `FakeProvider` where real ones
 * do: it answers over HTTP, creates and deletes later than it says, takes a
 * lifetime in whole minutes, and leaves disks to be deleted one by one. In
 * memory only; the names, paths and token are fixtures.
 */
import { providerApi, type EgressRule } from '../egress';
import type { CreateRequest, ProvisionProvider } from '../provision';

const ORIGIN = 'https://second-provider.example.test';
interface Machine { id: string; tag: string; phase: 'starting' | 'up' | 'stopping'; changesAt: number; stopsAt: number }

export class SecondProviderService {
  private machines = new Map<string, Machine>();
  private volumes = new Map<string, { id: string; tag: string; machine: string }>();
  readonly requests: string[] = [];
  /** Next N answers are lost after the request took effect. */
  loseAnswers = 0;
  /** What existed and when, for the bill. */
  readonly history = new Map<string, { kind: 'instance' | 'disk'; startMs: number; endMs: number | null }>();
  constructor(private readonly clock: { now(): number }) {}

  private settle() {
    for (const m of this.machines.values()) {
      if (m.phase !== 'stopping' && this.clock.now() >= m.stopsAt) { m.phase = 'stopping'; m.changesAt = this.clock.now(); }
      if (this.clock.now() < m.changesAt) continue;
      if (m.phase === 'starting') m.phase = 'up';
      else if (m.phase === 'stopping') { this.machines.delete(m.id); this.history.get(m.id)!.endMs = m.changesAt; }
    }
  }
  fetch = async (url: string, init: RequestInit): Promise<Response> => {
    this.settle();
    const { origin, pathname } = new URL(url), key = `${init.method} ${pathname}`, id = pathname.split('/')[3];
    this.requests.push(key);
    const token = (init.headers as Record<string, string>).authorization;
    if (origin !== ORIGIN) return new Response(null, { status: 502 });
    if (token !== 'Bearer fixture-write' && !(token === 'Bearer fixture-read' && init.method === 'GET')) return new Response(null, { status: 403 });
    const answer = this.answer(key, id, init);
    if (init.method !== 'GET' && this.loseAnswers > 0) { this.loseAnswers -= 1; throw new Error('connection reset'); }
    return answer;
  };
  private answer(key: string, id: string | undefined, init: RequestInit): Response {
    const now = this.clock.now();
    if (key === 'POST /v2/machines') {
      const b = JSON.parse(String(init.body)) as { name: string; tag: string; lifetime_minutes: number };
      if (!Number.isInteger(b.lifetime_minutes) || b.lifetime_minutes < 1) return new Response(null, { status: 422 });
      if (this.machines.has(b.name)) return new Response(null, { status: 409 });
      this.machines.set(b.name, { id: b.name, tag: b.tag, phase: 'starting', changesAt: now + 45_000, stopsAt: now + b.lifetime_minutes * 60_000 });
      this.volumes.set(`${b.name}-vol`, { id: `${b.name}-vol`, tag: b.tag, machine: b.name });
      this.history.set(b.name, { kind: 'instance', startMs: now, endMs: null });
      this.history.set(`${b.name}-vol`, { kind: 'disk', startMs: now, endMs: null });
      return new Response(null, { status: 202 });
    }
    if (key === 'GET /v2/machines') return Response.json({ items: [...this.machines.values()].map(({ id: name, tag, phase }) => ({ name, tag, phase })) });
    if (key === 'GET /v2/volumes') return Response.json({ items: [...this.volumes.values()] });
    if (key.startsWith('GET /v2/machines/')) { const m = this.machines.get(id!); return m ? Response.json({ phase: m.phase }) : new Response(null, { status: 404 }); }
    if (key.startsWith('DELETE /v2/machines/')) { const m = this.machines.get(id!); if (m && m.phase !== 'stopping') { m.phase = 'stopping'; m.changesAt = now + 45_000; } return new Response(null, { status: m ? 202 : 404 }); }
    if (key.startsWith('DELETE /v2/volumes/')) {
      const v = this.volumes.get(id!);
      if (v && this.machines.has(v.machine)) return new Response(null, { status: 409 });
      if (this.volumes.delete(id!)) this.history.get(id!)!.endMs = now;
      return new Response(null, { status: v ? 204 : 404 });
    }
    return new Response(null, { status: 404 });
  }
}

const READ: EgressRule[] = [{ method: 'GET', path: '/v2/machines' }, { method: 'GET', path: '/v2/volumes' }];
const WRITE: EgressRule[] = [...READ, { method: 'GET', path: '/v2/machines/:id' }, { method: 'POST', path: '/v2/machines' }, { method: 'DELETE', path: '/v2/machines/:id' }, { method: 'DELETE', path: '/v2/volumes/:id' }];
const expect = (res: Response, ...allowed: number[]) => { if (!allowed.includes(res.status)) throw new Error(`Provider answered ${res.status}`); return res; };

/** All the code a new provider needs: the adapter #456 asks for. */
export function secondProvider(service: SecondProviderService, now: () => number): ProvisionProvider {
  const api = providerApi({ origin: ORIGIN, rules: WRITE, token: 'fixture-write', fetch: service.fetch });
  return {
    async createInstance({ instanceId, farmTag, endsAtMs }: CreateRequest) {
      // Rounded down, so the provider never stops the machine later than approved.
      const minutes = Math.floor((endsAtMs - now()) / 60_000);
      if (minutes < 1) throw new Error('A create request needs a maximum lifetime');
      expect(await api('POST', '/v2/machines', { name: instanceId, tag: farmTag, lifetime_minutes: minutes }), 202, 409);
    },
    async isRunning(id) {
      const res = expect(await api('GET', `/v2/machines/${id}`), 200, 404);
      return res.status === 200 && (await res.json() as { phase: string }).phase === 'up';
    },
    async destroyInstance(id) {
      if (expect(await api('DELETE', `/v2/machines/${id}`), 202, 404).status === 202) return false;
      const { items } = await expect(await api('GET', '/v2/volumes'), 200).json() as { items: { id: string; machine: string }[] };
      for (const v of items.filter(x => x.machine === id)) expect(await api('DELETE', `/v2/volumes/${v.id}`), 204, 404);
      return true;
    },
  };
}
/** The independent reader: another token, and only the two lists. */
export function secondInventory(service: SecondProviderService) {
  const api = providerApi({ origin: ORIGIN, rules: READ, token: 'fixture-read', fetch: service.fetch });
  return async (farmTag: string) => {
    const list = async (path: string) => (await expect(await api('GET', path), 200).json() as { items: { name?: string; id?: string; tag: string }[] }).items.filter(x => x.tag === farmTag);
    return [...(await list('/v2/machines')).map(m => ({ id: m.name!, kind: 'instance' })), ...(await list('/v2/volumes')).map(v => ({ id: v.id!, kind: 'disk' }))];
  };
}
