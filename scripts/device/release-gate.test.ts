/** Synthetic adversarial inputs only. No test fixture is a physical record. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {checkReleaseClaim} from './release-gate';
const commit='a'.repeat(40),releasedAt='2026-12-15T00:00:00Z';
const device=(record:unknown)=>({schema:'scenographist.device-release-claim/v1',kind:'device',commit,releasedAt,deviceClass:'phone',record});
test('missing, draft and historical/emulated records cannot support release claims',()=>{
  assert.equal(checkReleaseClaim(null).eligibleForOwnerReview,false);
  assert.equal(checkReleaseClaim(device(null)).eligibleForOwnerReview,false);
  const old=JSON.parse(readFileSync(new URL('../../docs/measurements/device-packet-2026-12-10/pixel-7-emulated.json',import.meta.url),'utf8'));
  const result=checkReleaseClaim(device(old));assert.equal(result.eligibleForOwnerReview,false);
  assert.ok(result.reasonCodes.includes('not-physical-device-evidence'));assert.ok(result.reasonCodes.includes('wrong-build-commit'));
  const relabelled=structuredClone(old);relabelled.device.physical=true;relabelled.build.commit=commit;relabelled.recordedAt=releasedAt;
  assert.ok(checkReleaseClaim(device(relabelled)).reasonCodes.includes('device-record-invalid-or-incomplete'));
});
test('an absent A/V device or listening observation refuses even a labelled receiver',()=>{
  const takeId='synthetic-take',takeDigest='b'.repeat(64),claim={schema:'scenographist.device-release-claim/v1',kind:'av',
    expectation:{release:'synthetic-release',worldRevision:7,releasedAt,take:{label:'A',takeId,digest:takeDigest},identities:{sound:{emitters:['emitter'],cues:['cue']}}},
    record:{target:'sound',takeId,takeDigest,build:{release:'synthetic-release',worldRevision:7},source:{kind:'receiver',name:'OfflineAudioContext fixture',version:'test'},identities:{emitters:['emitter'],cues:['cue']},checks:[],evidenceLink:`sha256:${'c'.repeat(64)}`},listening:null};
  const v=checkReleaseClaim(claim);assert.equal(v.eligibleForOwnerReview,false);
  for(const code of ['not-named-av-receiver','missing-physical-av-device','av-checks-not-complete','missing-matching-listening-observation'])assert.ok(v.reasonCodes.includes(code));
  assert.equal(v.releaseAuthorized,false);assert.equal(v.listeningPassInferred,false);
});
test('CLI fails closed with no record and prints no submitted private fields',()=>{
  const run=spawnSync(process.execPath,['--import','tsx','scripts/device/release-gate.ts'],{encoding:'utf8'});
  assert.equal(run.status,1);const parsed=JSON.parse(run.stdout);assert.equal(parsed.releaseAuthorized,false);
  assert.equal(parsed.eligibleForOwnerReview,false);assert.deepEqual(Object.keys(parsed).sort(),['component','eligibleForOwnerReview','listeningPassInferred','reasonCodes','releaseAuthorized']);
  const dir=mkdtempSync(join(tmpdir(),'device-private-gate-'));
  try{
    const path=join(dir,'private-claim.json'),marker='PRIVATE_TEST_SENTINEL_NOT_A_CREDENTIAL';
    writeFileSync(path,JSON.stringify(device({device:{physical:false,class:'phone'},briefToReview:[null],privateUrl:`https://private.invalid/${marker}`,note:marker})));
    const actual=spawnSync(process.execPath,['--import','tsx','scripts/device/release-gate.ts',path],{encoding:'utf8'});
    assert.equal(actual.status,1);assert.equal(actual.stdout.includes(marker),false);assert.equal(actual.stdout.includes('private.invalid'),false);
    assert.equal(JSON.parse(actual.stdout).releaseAuthorized,false);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
