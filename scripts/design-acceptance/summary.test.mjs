import { test } from 'node:test';
import assert from 'node:assert/strict';
import { designSummary } from './summary.mjs';

test('the public summary states what was proved and what still needs human or device evidence', () => {
  const text = designSummary('success');
  assert.match(text, /\*\*Result: passed\*\*/);
  assert.match(text, /\| Required rows \(#149 \/ #158\) \| 115 \(70 \/ 45\) \|/);
  assert.match(text, /\| Rows that also need physical-device evidence \| 80 \|/);
  assert.match(text, /What it does not prove \(needs human or device evidence\)/);
  assert.match(designSummary('failure'), /\*\*Result: failure\*\*[\s\S]*Reproduce locally/);
});

test('the summary is built from the public contract only, whatever the outcome argument says', () => {
  const secret = 'https://claude.ai/chat/PRIVATE-INPUT#artboard-x';
  const text = designSummary(secret);
  assert.equal(text.includes(secret), false);
  assert.match(text, /\*\*Result: not reported\*\*/);
  assert.equal(/claude\.ai\/chat|privateUrl|nativeId/.test(text), false);
});
