/** #580: the control map names real code and real, running tests. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../../', import.meta.url);
const map = JSON.parse(readFileSync(new URL('policy/security-controls.json', root), 'utf8'));

/** Whether a source file declares a test with exactly this title that is not skipped, marked todo or commented out. */
export function hasTest(source, title) {
  const quoted = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^\\s*(?:it|test)(?:\\.each\\([^\\n]*\\)(?: as const\\))?)?\\(\\s*(["'\`])${quoted}\\1`, 'm').test(source);
}

test('the map covers every control #580 names, once', () => {
  assert.deepEqual(map.controls.map((control) => control.id), [
    'ingress-limits', 'authenticated-state-changes', 'origin-restrictions', 'per-tenant-quotas', 'file-quarantine',
    'private-delivery', 'deployment-provenance', 'dependency-review', 'sensitive-log-exclusions',
  ]);
});

test('every control has a response role, existing code and tests that exist and run', () => {
  for (const control of map.controls) {
    assert.ok(map.responseRoles[control.responseRole], `${control.id}: unknown response role`);
    assert.ok(control.enforcedBy.length && control.tests.length && Array.isArray(control.gaps), control.id);
    for (const file of control.enforcedBy) assert.ok(existsSync(new URL(file, root)), `${control.id}: ${file} does not exist`);
    for (const { file, title } of control.tests)
      assert.ok(hasTest(readFileSync(new URL(file, root), 'utf8'), title), `${control.id}: no running test "${title}" in ${file}`);
  }
});

test('control: a renamed, skipped or commented-out test does not count', () => {
  assert.ok(hasTest('  it("stops (a) read", async () => {', 'stops (a) read'));
  for (const source of ['it("stops a read"', 'it.skip("stops (a) read"', 'test.todo("stops (a) read"', '// it("stops (a) read"'])
    assert.equal(hasTest(source, 'stops (a) read'), false, source);
});
