import test from 'node:test';
import assert from 'node:assert/strict';
import { releaseBuild, publicRelease, releasePair, RELEASE_CONTRACT } from '../../shared/release';
import { probeReleasePair } from './release-probe';
import { apiReleaseDefine, buildRelease, writeApiBuildRecord } from './release-build';
import { mkdtempSync,rmSync,readFileSync } from 'node:fs';
import { join } from 'node:path';import { tmpdir } from 'node:os';
const time='2026-12-15T00:00:00.000Z';
const front=releaseBuild('frontend','a'.repeat(40),time),api=releaseBuild('api','b'.repeat(40),time);
test('allowlisting omits infrastructure, tags and malformed attribution rather than guessing a source',()=>{
  const record=publicRelease({...front,revision:'private-account',builtAt:'yesterday',token:'PRIVATE',environment:'PRIVATE'},'frontend');
  assert.equal(record.revision,null);assert.equal(record.builtAt,null);assert(!JSON.stringify(record).includes('PRIVATE'));
  assert.equal(releasePair(record,api).state,'unknown');
});
test('contract mismatch and mutually unsupported contracts cannot appear compatible',()=>{
  assert.equal(releasePair(front,{...api,apiContract:'scenographist.api/v2'}).state,'incompatible');
  assert.equal(releasePair({...front,apiContract:'scenographist.api/v2'},{...api,apiContract:'scenographist.api/v2'}).state,'incompatible');
});
test('a non-Git build has unknown attribution; Pages source and fixed build clock are explicit',()=>{
  const root=mkdtempSync(join(tmpdir(),'b1-release-build-'));
  try {assert.equal(buildRelease('api',root,{},()=>time).revision,null);
    assert.equal(buildRelease('frontend',root,{CF_PAGES_COMMIT_SHA:'c'.repeat(40)},()=>time).revision,'c'.repeat(40));
    assert.equal(buildRelease('api',root,{CF_PAGES_COMMIT_SHA:'c'.repeat(40)},()=>time).revision,null);}
  finally{rmSync(root,{recursive:true,force:true});}
});
test('independent frontend/API/capability GETs report both sources; mismatch and missing documents fail visibly',async()=>{
  const seen:string[]=[];
  let supplied=api,missing=false;
  const request:typeof fetch=async input=>{const path=new URL(String(input)).pathname;seen.push(path);
    if(missing && path==='/api/release')return new Response('not found',{status:404});
    return Response.json(path==='/release.json'?{contract:RELEASE_CONTRACT,release:front}:path==='/api/release'?{contract:RELEASE_CONTRACT,release:supplied}:{contract:api.capabilityContract,checkedAt:time});};
  const probe=()=>probeReleasePair(new URL('http://127.0.0.1:1234/'),request);
  const compatible=await probe();assert.equal(compatible.state,'compatible');assert.deepEqual(seen,['/release.json','/api/release','/api/capabilities']);assert.equal(compatible.api.revision,api.revision);
  supplied={...api,apiContract:'scenographist.api/v2'};const bad=await probe();assert.equal(bad.state,'incompatible');assert.equal(bad.reason,'api_contract_mismatch');
  missing=true;assert.equal((await probe()).state,'unknown');
});

test('the API record is embedded by the deployment define, independently of frontend attribution',async()=>{
  const {buildSync}=await import('esbuild');
  const code=buildSync({entryPoints:[join(import.meta.dirname,'../../worker/lib/release.ts')],bundle:true,write:false,platform:'node',format:'cjs',define:{SCENOGRAPHIST_API_RELEASE:JSON.stringify(api)}}).outputFiles[0].text;
  const target:{exports:Record<string,(env:unknown)=>unknown>}={exports:{}};
  new Function('module','exports',code)(target,target.exports);
  assert.deepEqual((target.exports.apiRelease({}) as {release:unknown}).release,api);
});


test("the private build record and Worker define carry exactly the same API declaration", () => {
  const root = mkdtempSync(join(tmpdir(), "release-record-"));
  try {
    writeApiBuildRecord(root, api);
    const saved = JSON.parse(readFileSync(join(root, "dist/api-release.json"), "utf8"));
    assert.deepEqual(saved, { contract: RELEASE_CONTRACT, release: api });
    const [, define] = apiReleaseDefine(root, api);
    assert.deepEqual(JSON.parse(define.slice("SCENOGRAPHIST_API_RELEASE:".length)), saved.release);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
