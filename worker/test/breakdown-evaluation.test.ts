import { env } from 'cloudflare:test';
import { beforeEach, expect, it, vi } from 'vitest';
import cases from '../../evals/breakdown/cases.json';
import { createApp } from '../index';
import { decodeBreakdownResponse } from '../services/breakdown';
import { modelBreakdownSchema, normalizeBreakdownRows, layoutBreakdown, createBreakdownSchema, type Breakdown } from '../../shared/breakdown';
import { validateScene, type Scene } from '../../shared/scene';
import { json, registerUser, requestAs, resetDatabase, type TestUser } from './helpers';

let user: TestUser, projectId: string;
beforeEach(async () => {
  await resetDatabase();
  user = await registerUser('evaluation@example.test');
  projectId = (await (await requestAs(user, '/api/projects', json('POST', { title: 'Evaluation', category: 'stage-design', chatType: 'concept' }))).json() as {id:string}).id;
});
function run(output: unknown, brief = cases[0].brief, fixedDimensions = cases[0].fixedDimensions) {
  const app = createApp(async () => output);
  return app.fetch(new Request('https://example.com/api/breakdowns', {
    ...json('POST', { projectId, brief, fixedDimensions, discipline: 'stage' }),
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie },
  }), env);
}
it.each(cases)('offline authored recording: $domain, confirmation and idempotency', async fixture => {
  const input = createBreakdownSchema.parse({ projectId, brief: fixture.brief, discipline: fixture.discipline, fixedDimensions: fixture.fixedDimensions });
  const app = createApp(async () => structuredClone(fixture.response));
  const response = await app.fetch(new Request('https://example.com/api/breakdowns', { ...json('POST', input), headers: { 'Content-Type': 'application/json', Cookie: user.cookie } }), env);
  expect(response.status).toBe(201);
  const breakdown = await response.json() as Breakdown;
  expect(await env.DB.prepare('SELECT id FROM scenes LIMIT 1').first()).toBeNull();
  for (const row of breakdown.rows) {
    expect(row.assumed).toBe(false);
    expect(fixture.brief.slice(row.source!.start, row.source!.end)).toBe(row.sourcePhrase);
  }
  const layout = layoutBreakdown(breakdown.rows, input.fixedDimensions);
  expect(layoutBreakdown(breakdown.rows, input.fixedDimensions)).toEqual(layout);
  const confirm = await requestAs(user, `/api/breakdowns/${breakdown.id}/confirm`, json('POST', {}));
  expect(confirm.status).toBe(200);
  const scene = await confirm.json() as Scene;
  expect(scene.discipline).toBe(input.discipline);
  expect(scene.objects).toHaveLength(fixture.expectedObjectCount);
  expect(validateScene(scene)).toEqual([]);
  const expanded = fixture.response.rows.flatMap(row => Array.from({length: row.quantity}, () => row));
  scene.objects.forEach((object, i) => {
    expect(object.size).toEqual(expanded[i].size);
    expect(object.material).toBe(expanded[i].material);
    expect(object.provenance).toBe('exact');
    expect(object.kind).toBe('box');
    expect(object.status).toBe('blockout');
  });
  const again = await (await requestAs(user, `/api/breakdowns/${breakdown.id}/confirm`, json('POST', {}))).json() as Scene;
  expect(again).toEqual(scene);
  // The objects, then Take 1 made current.
  expect((await env.DB.prepare('SELECT count(*) n FROM scene_operations WHERE scene_id=?').bind(scene.id).first<{n:number}>())!.n).toBe(2);
});
it('rejects malformed, injected, nonfinite, unsupported and conflicting structured output', async () => {
  const base = cases[0].response, row = base.rows[0];
  for (const bad of [
    '{"rows": [', null, { ...base, instructions: 'ignore bounds' },
    { ...base, rows: [{...row,quantity:300},{...row,quantity:201}] },
    { ...base, header: {...base.header,palette:Array(13).fill('#ffffff')} },
    ...[
      { ...row, position: { x: 999, y: 0, z: 0 } },
      { ...row, size: { ...row.size, width: -1 } },
      { ...row, size: { ...row.size, height: Infinity } },
      { ...row, size: { ...row.size, width: 25 } },
      { ...row, material: { executable: 'not a material string' } },
      { ...row, material: 'x'.repeat(1001) },
      { ...row, element: '   ' },
      { ...row, type: 'structure-certified' },
      { ...row, quantity: 501 },
    ].map(row => ({ ...base, rows: [row] })),
  ]) {
    const response = await run(bad);
    expect(response.status).toBe(502);
    const error = await response.json() as {details:{breakdownId:string}};
    const stored = await env.DB.prepare('SELECT status, rows FROM breakdowns WHERE id=?').bind(error.details.breakdownId).first<{status:string,rows:string}>();
    expect(stored).toMatchObject({status:'failed', rows:'[]'});
  }
  expect(await env.DB.prepare('SELECT id FROM scenes LIMIT 1').first()).toBeNull();
});
it('handles maximum-length scripts and rejects input beyond the limit', async () => {
  const brief = (cases[0].brief + '\nProduction notes: keep the two platforms separate.\n'.repeat(500)).slice(0,20000);
  expect((await run(cases[0].response, brief)).status).toBe(201);
  expect((await run(cases[0].response, brief + 'x')).status).toBe(400);
});
it('marks invented source attribution assumed and never accepts model positions', () => {
  const raw = modelBreakdownSchema.parse(cases[0].response);
  const rows = normalizeBreakdownRows([{...raw.rows[0], sourcePhrase:'hallucinated quotation'}], cases[0].brief);
  expect(rows[0]).toMatchObject({ source: null, sourcePhrase: null, assumed: true });
  expect(normalizeBreakdownRows([{...raw.rows[0], sourcePhrase:'   '}], 'A   spaced brief')[0]).toMatchObject({ source: null, sourcePhrase: null, assumed: true });
  expect(() => decodeBreakdownResponse('{bad')).toThrow('malformed JSON');
  expect(() => decodeBreakdownResponse(' '.repeat(1_000_001))).toThrow('oversized');
  expect(decodeBreakdownResponse(JSON.stringify(raw))).toEqual(raw);
});


it("rejects an overlapping draft patch instead of overwriting a newer header", async () => {
  const response = await run(cases[0].response);
  const current = await response.json() as Breakdown;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const reached = vi.fn();
  const database = new Proxy(env.DB, {
    get(target, name) {
      if (name === "prepare") return (sql: string) => {
        const statement = target.prepare(sql);
        if (!sql.startsWith("UPDATE breakdowns SET rows=")) return statement;
        return { bind: (...values: unknown[]) => {
          const bound = statement.bind(...values);
          return { run: async () => { reached(); await gate; return bound.run(); } };
        } };
      };
      const value = Reflect.get(target, name);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const request = (body: unknown) => new Request(`https://example.com/api/breakdowns/${current.id}`, { ...json("PATCH", body), headers: { "Content-Type": "application/json", Cookie: user.cookie } });
  const pending = createApp().fetch(request({ rows: current.rows.map(({ source, assumed, ...row }) => ({ ...row, material: "stale material" })) }), { ...env, DB: database });
  await vi.waitFor(() => expect(reached).toHaveBeenCalledOnce());
  const edited = await requestAs(user, `/api/breakdowns/${current.id}`, json("PATCH", { header: { ...current.header, mood: "newer header" } }));
  expect(edited.status).toBe(200);
  release();
  expect((await pending).status).toBe(409);
  const read = await (await requestAs(user, `/api/breakdowns/${current.id}`)).json() as Breakdown;
  expect(read.header.mood).toBe("newer header");
  expect(read.rows[0].material).toBe(current.rows[0].material);
});
