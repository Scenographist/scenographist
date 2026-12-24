/** Memory, process and processor limits on a running recipe (#448), with real processes. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { validateConfig } from './config';
import { probeIsolation } from './isolation';
import { copyJob, enrolledAgent, tempConfig } from './testing/harness';
import { MockControlPlane } from './testing/mock-control-plane';
import type { RecipeLimits } from './usage';

const MiB = 1024 ** 2;
const { isolated } = await probeIsolation(await tempConfig({ recipeIsolation: 'required' }));
const cases: [kind: string, params: Record<string, unknown>, limit: Partial<RecipeLimits>][] = [
  ['memory', { holdBytes: 500 * MiB, stepMs: 8000 }, { memoryBytes: 400 * MiB }],
  ['processes', { children: 30, stepMs: 8000 }, { processes: 20 }],
  ['cpu', { spin: true, stepMs: 12_000 }, { cpuMs: 3000 }],
];

for (const separate of isolated ? [false, true] : [false]) describe(separate ? 'an isolated recipe' : 'an ordinary recipe', () => {
  for (const [kind, params, recipe] of cases) it(`is stopped at its ${kind} limit, with the reason, and leaves nothing running`, { timeout: 30_000 }, async () => {
    const mock = new MockControlPlane(), config = await tempConfig({ slots: 1, ...(separate ? { recipeIsolation: 'required' as const } : {}) });
    config.limits.recipe = recipe;
    const { agent } = await enrolledAgent({ mock, config });
    mock.enqueue(copyJob(mock, 'over', Buffer.alloc(10), params));
    mock.enqueue(copyJob(mock, 'within', Buffer.alloc(10)));
    await agent.run(2);
    assert.deepEqual(mock.finals.map(f => [f.jobId, f.status, f.failure]), [['over', 'failed', kind], ['within', 'succeeded', undefined]]);
    assert.match(mock.finals[0].reason!, /exceed/);
    assert.throws(() => execFileSync('pgrep', ['-f', config.scratchRoot]), 'a process of the stopped recipe is still running');
  });
});

it('refuses a limit it does not know', async () => {
  const config = await tempConfig(), errors = (recipe: object) => { const r = validateConfig({ ...config, limits: { ...config.limits, recipe } }); return r.ok ? [] : r.errors; };
  assert.deepEqual(errors({ memoryBytes: MiB, processes: 4, cpuMs: 1000 }), []);
  assert.equal(errors({ memory: MiB }).length, 1);
  assert.equal(errors({ processes: 0 }).length, 1);
});
