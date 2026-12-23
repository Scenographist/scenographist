import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {checkLanes} from '../device/lanes.mjs';
const entry=(id,file,settings='same')=>({id,file,settings});
const a=entry('a','studio.spec.ts'),p=entry('p','device-packet.spec.ts');
test('every discovered case belongs to exactly one lane with unchanged settings',()=>{
  assert.equal(checkLanes([a,p],[a],[p]).ok,true);
  for(const [ordinary,packet] of [[[a],[]],[[a,p],[p]],[[a],[{...p,settings:'changed'}]],[[a],[entry('other',p.file)]],[[p],[a]]])assert.equal(checkLanes([a,p],ordinary,packet).ok,false);
});
test('device case limit fits its actual CI job, and ordinary shards exclude it',()=>{
  const ci=readFileSync(new URL('../../.github/workflows/ci.yml',import.meta.url),'utf8');
  const block=ci.match(/^  device-software:\n([\s\S]*?)(?=^  [a-zA-Z0-9_-]+:)/m)?.[1];assert.ok(block);
  const minutes=Number(block.match(/timeout-minutes:\s*(\d+)/)?.[1]);
  const source=readFileSync(new URL('../../tests/e2e/device-packet.spec.ts',import.meta.url),'utf8');
  const limits=[...source.matchAll(/test\.setTimeout\((\d+)\s*\*\s*60_000\)/g)].map(m=>Number(m[1]));
  assert.equal(limits.length,(source.match(/test\.setTimeout\(/g)??[]).length,'unrecognised timeout needs explicit review');
  assert.ok(limits.length>0);assert.ok(minutes>Math.max(...limits),'job must leave setup time beyond every original case timeout');
  assert.match(block,/npm run test:device:software/);assert.match(block,/device\/lanes\.mjs/);assert.match(block,/e2e-diagnostics\.mjs/);
  assert.match(readFileSync(new URL('../../playwright.config.ts',import.meta.url),'utf8'),/testIgnore:\s*\['\*\*\/device-packet\.spec\.ts'\]/);
  assert.match(readFileSync(new URL('../../playwright.device.config.ts',import.meta.url),'utf8'),/shard:\s*\{current:1,total:1\}/,'the report must identify the planned single shard');
});
