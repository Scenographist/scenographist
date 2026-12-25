// Material schedule and A/V inspector receipts (#591), against real product output and altered copies of it.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { experienceHandoff } from '../../shared/lens/experience/handoff';
import { sceneSchema } from '../../shared/scene';
import { materialAssembly } from '../../tests/fixtures/experience/material-assembly';
import { ASSEMBLY, AV_CASES, MATERIAL_FIXTURES, avMeasurements, main, materialMeasurements, scheduleReceipts } from './schedule-receipts.mjs';
import { validate } from './schemas.mjs';
import { parseCsv, receiptOutcome } from './spatial-receipts.mjs';

const SHA = 'a'.repeat(40), AT = '2026-12-24T00:00:00Z', SOURCE = 'tests/fixtures/experience';
const FILES = { material: 'material-assignments.csv', installation: 'installation-components.csv', av: 'av-equipment.csv', graphics: 'graphics.csv' };
const authored = (fixture: string) => JSON.parse(readFileSync(`${SOURCE}/${fixture === ASSEMBLY ? 'experiential' : fixture.slice('authored-'.length)}.json`, 'utf8'));
const handoff = (fixture: string): Record<string, string> => {
  if (fixture === ASSEMBLY) { const { p, s } = materialAssembly(); return experienceHandoff(p as any, s) as any; }
  const { plan, scene } = authored(fixture); return experienceHandoff(plan, sceneSchema.parse(scene)) as any;
};
const bytesOf = (files: Record<string, string>) => Object.fromEntries(Object.entries(FILES).map(([role, file]) => [role, Buffer.from(files[file])]));
const csv = (rows: string[][]) => Buffer.from(rows.map((r) => r.map((c) => `"${c.replaceAll('"', '""')}"`).join(',')).join('\n'));

let root: string, av: any;
before(() => {
  root = mkdtempSync(join(tmpdir(), 'schedule-'));
  for (const fixture of MATERIAL_FIXTURES) {
    mkdirSync(join(root, fixture));
    for (const [name, text] of Object.entries(handoff(fixture))) writeFileSync(join(root, fixture, name), text);
  }
  const text = execFileSync(process.execPath, ['--import', 'tsx', 'script/evaluate-av-inspector.ts'], { encoding: 'utf8' });
  writeFileSync(join(root, 'av-inspector.json'), text); av = JSON.parse(text);
});
after(() => rmSync(root, { recursive: true, force: true }));

test('every fixture and every A/V case passes, with a valid record', () => {
  for (const [check, names] of [['material-schedule', MATERIAL_FIXTURES], ['av-inspector', AV_CASES]] as const) {
    const receipts = scheduleReceipts({ check, root, sourceRoot: SOURCE, testedSha: SHA, measuredAt: AT } as any) as any[];
    assert.deepEqual(receipts.map((r) => r.name), [...names]);
    for (const { doc } of receipts) { assert.deepEqual(validate('domain-receipt', doc), []); assert.equal(doc.outcome, 'passed'); }
  }
});

test('changing, blanking, dropping, repeating or swapping any schedule row or cell is caught', (t) => {
  let changes = 0;
  for (const fixture of MATERIAL_FIXTURES) {
    const good = bytesOf(handoff(fixture)), source = authored(fixture);
    const outcome = (role: string, rows: string[][]) => receiptOutcome(materialMeasurements(fixture, source, { ...good, [role]: csv(rows) }));
    for (const role of Object.keys(FILES)) {
      const rows = parseCsv(good[role].toString('utf8')) as string[][];
      assert.equal(outcome(role, rows), 'passed', 'the rewritten file is equivalent');
      const altered: [string, string[][]][] = [];
      for (let r = 1; r < rows.length; r++) {
        for (let c = 0; c < rows[0].length; c++) {
          // Sizes belong to the equipment-fit receipt.
          if (/^(Width|Depth|Height)/.test(rows[0][c])) continue;
          for (const value of [`${rows[r][c]}x`, rows[r][c] && '']) if (value !== rows[r][c])
            altered.push([`${rows[0][c]} of row ${r}`, rows.map((row, i) => (i === r ? row.map((cell, k) => (k === c ? value : cell)) : row))]);
        }
        altered.push([`row ${r} dropped`, rows.filter((_, i) => i !== r)], [`row ${r} repeated`, [...rows, rows[r]]]);
        if (r > 1) altered.push([`rows ${r - 1} and ${r} swapped`, rows.map((row, i) => (i === r ? rows[r - 1] : i === r - 1 ? rows[r] : row))]);
      }
      for (const [what, next] of altered) { assert.notEqual(outcome(role, next), 'passed', `${fixture} ${role}: ${what}`); changes++; }
    }
  }
  t.diagnostic(`${changes} changes`);
  assert.ok(changes > 800);
});

test('changing any A/V input, answer, label, dependency or unresolved question is caught', (t) => {
  let changes = 0;
  // Not measured: which scene objects were bound, the free text of references, notices and questions, and input labels.
  const skipped = new Set(['reference', 'notice', 'question']);
  const leaves = (node: any, path: (string | number)[] = []): (string | number)[][] =>
    node !== null && typeof node === 'object' ? Object.keys(node).filter((k) => !skipped.has(k)).flatMap((k) => leaves(node[k], [...path, k])) : [path];
  for (const { id, report } of av.cases) {
    const outcome = (change: (copy: any) => void) => {
      const copy = structuredClone(report); change(copy);
      try { return receiptOutcome(avMeasurements(id, copy)); } catch (error: any) { return error.name; }
    };
    assert.equal(outcome(() => {}), 'passed');
    for (const part of ['units', 'inputs', 'results', 'unresolved']) for (const path of leaves(report[part])) {
      if (part === 'inputs' && ['label', 'unit'].includes(`${path[1]}`)) continue;
      const at = (copy: any) => path.slice(0, -1).reduce((node, k) => node[k], copy[part]), key = path.at(-1)!;
      const old = at(report)[key];
      for (const value of [typeof old === 'number' ? old + 1e-6 : typeof old === 'boolean' ? !old : `${old}x`, null]) {
        if (value === old) continue;
        assert.notEqual(outcome((copy) => { at(copy)[key] = value; }), 'passed', `${id} ${part} ${path.join('.')} = ${value}`); changes++;
      }
    }
    for (const part of ['inputs', 'results']) for (let i = 0; i < report[part].length; i++) {
      assert.notEqual(outcome((c) => c[part].splice(i, 1)), 'passed'); assert.notEqual(outcome((c) => c[part].push(c[part][i])), 'passed');
      changes += 2;
    }
  }
  t.diagnostic(`${changes} changes`);
  assert.ok(changes > 1000);
});

test('a missing file, fixture or case, or another scene, is refused and leaves no earlier receipt', (t) => {
  t.mock.method(console, 'log', () => {}); t.mock.method(console, 'error', () => {});
  const out = join(root, 'out'), run = (check: string) => main([check, root, '--out', out, '--tested-sha', SHA, '--measured-at', AT, '--source', SOURCE]);
  const damage = (check: string, file: string, receipt: string, next: (text: string) => string | null) => {
    const path = join(root, file), text = readFileSync(path, 'utf8'), changed = next(text);
    assert.equal(run(check), 0); assert.equal(JSON.parse(readFileSync(join(out, receipt), 'utf8')).outcome, 'passed');
    if (changed === null) rmSync(path); else { assert.notEqual(changed, text); writeFileSync(path, changed); }
    try { assert.equal(run(check), 2, file); assert.throws(() => readFileSync(join(out, receipt)), /ENOENT/); } finally { writeFileSync(path, text); }
  };
  const museum = 'spatial.material-schedule.authored-museum.json', known = 'spatial.av-inspector.known.json';
  damage('material-schedule', `${ASSEMBLY}/material-assignments.csv`, museum, () => null);
  damage('material-schedule', 'authored-museum/graphics.csv', museum, (s) => s.replace('"Item","Zone"', '"Zone","Item"'));
  damage('av-inspector', 'av-inspector.json', known, () => null);
  damage('av-inspector', 'av-inspector.json', known, (s) => s.replace('"id": "rolled"', '"id": "known"'));
  damage('av-inspector', 'av-inspector.json', known, (s) => s.replace('"providerCalls": 0', '"providerCalls": 1'));
  damage('av-inspector', 'av-inspector.json', known, () => '{');
  assert.equal(run('other'), 2);
});
