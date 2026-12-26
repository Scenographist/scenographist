/** PRD15: every line of the launch checklist names an id and who can do it. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const doc = readFileSync(new URL('../../docs/launch-readiness.md', import.meta.url), 'utf8');

const ROLES = ['owner', 'lawyer', 'engineer'];
const GROUPS = ['Decide', 'Merge', 'Build', 'Verify on real hardware and real payments', 'Legal sign-off', 'Launch'];
/** A plan item (PRD2, OD-C3), a register decision (D17a), an issue (#439) or a pull request (PR #1025). */
const ID = /^(?:(?:PR )?#\d+|[A-Z]{1,3}(?:-[A-Z])?\d+[a-z]?)$/;
const LINE = /^- \[ \] (\d+)\. (.+) \[([^\]]*)\] \(([^)]*)\)$/;

/** What is wrong with one checklist line, or null when it is well formed. */
export function lineProblem(line) {
  const m = LINE.exec(line);
  if (!m) return 'not "- [ ] N. text [ids] (roles)"';
  const ids = m[3].split(', ');
  const badId = ids.find((id) => !ID.test(id));
  if (badId !== undefined) return `not an id: "${badId}"`;
  const roles = m[4].split(', ');
  const badRole = roles.find((role) => !ROLES.includes(role));
  if (badRole !== undefined) return `not a role: "${badRole}"`;
  if (new Set(roles).size !== roles.length) return 'a role is named twice';
  return null;
}

const OTHER_PLANS = 'The other plans, one line each';
/** Any list item, however it is written: "- x", "* x", "+ x", "3. x" or "3) x". */
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;

/**
 * The lines that must be well formed: every list item inside the six groups and the
 * other-plans section, ticked or not, with or without a box. A bullet that drops the
 * box is still a checklist entry, so it is checked and fails instead of being skipped.
 * Outside those sections only lines that look like a checkbox count.
 */
export function checklistLines(text) {
  const sections = new Set([...GROUPS, OTHER_PLANS]);
  const lines = [];
  let inside = false;
  for (const line of text.split('\n')) {
    if (line.startsWith('## ')) inside = sections.has(line.slice(3).trim());
    else if (inside ? LIST_ITEM.test(line) : /^\s*[-*+] \[/.test(line)) lines.push(line);
  }
  return lines;
}

const checklist = checklistLines(doc);

test('every checklist line has an id and an owner role', () => {
  assert.ok(checklist.length >= 38, `only ${checklist.length} checklist lines`);
  for (const line of checklist) assert.equal(lineProblem(line), null, line);
});

test('the lines are numbered in order with no gap', () => {
  assert.deepEqual(checklist.map((line) => Number(LINE.exec(line)?.[1])), checklist.map((_, i) => i + 1));
});

test('the six groups come in launch order and none is empty', () => {
  const headings = doc.split('\n').filter((line) => line.startsWith('## ')).map((line) => line.slice(3));
  assert.deepEqual(headings.slice(0, GROUPS.length), GROUPS);
  for (const group of GROUPS) {
    const body = doc.split(`\n## ${group}\n`)[1].split('\n## ')[0];
    assert.match(body, /^- \[ \] /m, `${group} has no line`);
  }
});

test('the other plans have their own section after the six groups', () => {
  const headings = doc.split('\n').filter((line) => line.startsWith('## ')).map((line) => line.slice(3));
  assert.equal(headings[GROUPS.length], OTHER_PLANS);
});

test('the document says it is an unapproved draft for the owner', () => {
  const top = doc.split('\n## ')[0];
  assert.match(top, /Draft for the owner\. Nothing in this document is approved\./);
});

test('control: a line without an id, without a role or with an unknown role is refused', () => {
  assert.equal(lineProblem('- [ ] 1. Sign the go or no-go. [PRD15] (owner)'), null);
  assert.equal(lineProblem('- [ ] 2. Merge it. [PR #1054, D17a, OD-C3, #439] (engineer, owner)'), null);
  for (const line of [
    '- [ ] 1. Sign the go or no-go. (owner)',
    '- [ ] 1. Sign the go or no-go. [PRD15]',
    '- [ ] 1. Sign the go or no-go. [] (owner)',
    '- [ ] 1. Sign the go or no-go. [soon] (owner)',
    '- [ ] 1. Sign the go or no-go. [PRD15] ()',
    '- [ ] 1. Sign the go or no-go. [PRD15] (adviser)',
    '- [ ] 1. Sign the go or no-go. [PRD15] (owner, owner)',
    '- [x] 1. Sign the go or no-go. [PRD15] (owner)',
    '- [ ] Sign the go or no-go. [PRD15] (owner)',
  ]) assert.notEqual(lineProblem(line), null, line);
});

test('control: a list item without a box inside a group is still checked and refused', () => {
  const good = '- [ ] 1. Sign the go or no-go. [PRD15] (owner)';
  const withLine = (line) => `# Title\n\n- How to read a line.\n\n## Launch\n\nSome prose.\n\n${good}\n${line}\n\n## ${OTHER_PLANS}\n\n${line}\n\n## Still open in this draft\n\n- A note.\n`;
  assert.deepEqual(checklistLines(withLine('More prose.')), [good]);
  for (const line of [
    '- Ship it on Friday.',
    '39. Ship it.',
    '+ [ ] 39. Ship it.',
    '* Ship it.',
    '2) Ship it.',
    '  - [ ] 2. Ship it. [PRD15] (owner)',
    '- [x] 2. Ship it. [PRD15] (owner)',
  ]) {
    const found = checklistLines(withLine(line));
    assert.deepEqual(found, [good, line, line], line);
    assert.notEqual(lineProblem(line), null, line);
  }
  // Outside the checklist sections a plain bullet is a note, but a box is still a checklist line.
  assert.deepEqual(checklistLines('# Title\n\n- A note.\n+ [ ] Ship it.\n'), ['+ [ ] Ship it.']);
});
