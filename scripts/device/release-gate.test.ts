/** Synthetic adversarial inputs only. No test fixture is a physical record. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {checkReleaseClaim} from './release-gate';
// @ts-expect-error Existing ESM test fixture has no declaration file.
import {physical} from './record-fixture.mjs';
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
test('a complete record passes the preflight without authorizing anything, and each missing part refuses it',()=>{
  // Synthetic: this shows the preflight can accept, not that any device was tested.
  const claim=(change:(r:any)=>void=()=>{},over={})=>{const record=physical();record.build.commit=commit;record.recordedAt='2026-12-16T00:00:00Z';for(const row of record.collected)row.recordedAt=row.recordedAt.replace(/^2026-12-\d\d/,'2026-12-16');change(record);return {...device(record),...over};};
  assert.deepEqual(checkReleaseClaim(claim()),{eligibleForOwnerReview:true,component:'phone',reasonCodes:[],releaseAuthorized:false,listeningPassInferred:false});
  // Real roles and systems that only resemble a refused word.
  for(const role of ['Lighting fixture technician','Rigging harness technician','Automated lighting operator','Moving-light bot tech','Simulation engineer','Head of automation','Automation lead','Stage automation crew','Fixture crew chief','Talbot, owner','CI engineer'])
    assert.deepEqual(checkReleaseClaim(claim(r=>{r.operatorRole=role;})).reasonCodes,[],role);
  assert.equal(checkReleaseClaim(claim(r=>{r.device.class='tablet';r.device.os='Windows 11 (BIOS 14.1)';for(const row of r.collected)row.environment.renderer='Intel(R) Iris(R) Xe Graphics';},{deviceClass:'tablet'})).reasonCodes.includes('emulated-or-software-device'),false);
  const refused:[any,string][]=[
    ...['automated desktop validation (S11)','automated desktop harness','CI bot','CI','automation','robot','Playwright','fixture','test fixture','automated operator','headless operator','automated desktop validation operator','automated test engineer','CI bot owner','CI bot (operator)','bot operator','test harness operator','rigging test harness operator','lighting harness','stage harness desktop operator','stage harness scripts operator','lighting bot ci operator','automated stage validation operator','GitHub Actions','AI agent','mock operator','synthetic operator','Puppeteer operator','Selenium operator','head\u200bless operator','\u200b\u200b\u200b'].map(role=>[claim(r=>{r.operatorRole=role;}),'synthetic-or-automated-record'] as [any,string]),
    ...['Android SDK built for x86','google_sdk','generic_x86_64','Genymotion Phone','BlueStacks 5','Pixel 8 AVD','x86_64 AVD_1','LDPlayer 9','NoxPlayer','MEmu','Waydroid','QEMU guest','Virtual phone 3','BrowserStack iPhone 17','Sauce Labs Pixel 8','LambdaTest Pixel 8','AWS Device Farm Pixel 8','Firebase Test Lab Pixel 8','MuMu Player','GameLoop','Cuttlefish x86_64 phone','Hyper-V Virtual Machine','Appetize.io iPhone 15','Corellium iPhone 14','Pixel 8 emu\u200blator','Pixel 8 ｅｍｕｌａｔｏｒ'].map(model=>[claim(r=>{r.device.model=model;}),'emulated-or-software-device'] as [any,string]),
    [claim(r=>{r.device.osVersion='16 (emulator)';}),'emulated-or-software-device'],
    [claim(r=>{r.network={kind:'emulated'};}),'emulated-or-software-device'],
    ...['unknown','n/a','WebKit WebGL','WebKit Web\u200bGL','masked','hidden','redacted','not available','WebGL','-'].map(gpu=>[claim(r=>{r.collected[3].environment.renderer=gpu;}),'unidentified-graphics-hardware'] as [any,string]),
    [claim(r=>{r.device.physical=false;}),'not-physical-device-evidence'],
    [claim(()=>{},{deviceClass:'tablet'}),'wrong-device-class'],
    [claim(()=>{},{commit:'b'.repeat(40)}),'wrong-build-commit'],
    [claim(r=>{r.recordedAt='2026-12-14T00:00:00Z';}),'record-predates-release'],
    [claim(r=>{r.operatorRole='automated fixture';}),'synthetic-or-automated-record'],
    [claim(r=>{delete r.operatorRole;}),'synthetic-or-automated-record'],
    ...[{},true,12345,{name:'x'},['Lighting technician'],'---','\u2800\u2800\u2800','un\u200bknown'].map(role=>[claim(r=>{r.operatorRole=role;}),'synthetic-or-automated-record'] as [any,string]),
    [claim(r=>{r.device.model='Pixel 7 (emulated in DevTools)';}),'emulated-or-software-device'],
    [claim(r=>{r.device.model='iPhone 17 Simulator';}),'emulated-or-software-device'],
    [claim(r=>{r.device.model='sdk_gphone64_x86_64';}),'emulated-or-software-device'],
    [claim(r=>{r.device.browser='HeadlessChrome';}),'emulated-or-software-device'],
    [claim(r=>{r.collected[3].environment.renderer='Android Emulator OpenGL ES Translator';}),'emulated-or-software-device'],
    [claim(r=>{r.collected[3].environment.vendor='Google (Emulator)';}),'emulated-or-software-device'],
    [claim(r=>{r.device.class='tablet';for(const row of r.collected)row.environment.renderer='NVIDIA GeForce RTX 4070';},{deviceClass:'tablet'}),'emulated-or-software-device'],
    [claim(r=>{r.collected[3].environment.renderer='Apple Software Renderer';}),'emulated-or-software-device'],
    [claim(r=>{r.collected[3].environment.renderer='GDI Generic';}),'emulated-or-software-device'],
    ...['iPad','And\u200broid 16','iPad OS 18','iOS\u200b18','iOS18','HarmonyOS','FireOS 8','LineageOS','HyperOS 2'].map(os=>[claim(r=>{r.device.class='tablet';r.device.os=os;for(const row of r.collected)row.environment.renderer='NVIDIA GeForce RTX 4070';},{deviceClass:'tablet'}),'emulated-or-software-device'] as [any,string]),
    [claim(r=>{r.recordedAt='2099-01-01T00:00:00Z';}),'record-in-the-future'],
    [claim(r=>{r.collected[3].recordedAt='2099-01-01T00:00:00Z';}),'record-in-the-future'],
    [claim(r=>{r.collected[3].environment.renderer=null;}),'unidentified-graphics-hardware'],
    [claim(r=>{r.collected[3].environment.vendor='';}),'unidentified-graphics-hardware'],
    [claim(r=>{r.collected[3].recordedAt='2026-12-14T00:00:00Z';}),'rows-predate-release'],
    [claim(r=>{r.blocked=[{step:1,reason:'synthetic'}];}),'device-workflow-not-complete'],
    [claim(r=>{r.collected.pop();r.collected.shift();}),'device-record-invalid-or-incomplete'],
    [claim(r=>{r.briefToReview[0].status='blocked';}),'device-workflow-not-complete'],
  ];
  for(const [c,code] of refused){const v=checkReleaseClaim(c);assert.equal(v.eligibleForOwnerReview,false,code);assert.ok(v.reasonCodes.includes(code),`${code}: ${v.reasonCodes}`);
    // The rows are dated for the release unless the case changes them.
    if(code!=='rows-predate-release')assert.equal(v.reasonCodes.includes('rows-predate-release'),false,code);}
  const made=Date.parse('2026-12-16T00:00:00Z'),early=(now:number)=>{const c=claim();for(const row of (c.record as any).collected)row.recordedAt='2026-12-16T00:00:00Z';return checkReleaseClaim(c,now).reasonCodes.includes('record-in-the-future');};
  assert.deepEqual([early(made-4*60_000),early(made-6*60_000)],[false,true]);
});
test('an absent A/V device or listening observation refuses even a labelled receiver',()=>{
  const takeId='synthetic-take',takeDigest='b'.repeat(64),claim={schema:'scenographist.device-release-claim/v1',kind:'av',
    expectation:{release:'synthetic-release',worldRevision:7,releasedAt,take:{label:'A',takeId,digest:takeDigest},identities:{sound:{emitters:['emitter'],cues:['cue']}}},
    record:{target:'sound',takeId,takeDigest,build:{release:'synthetic-release',worldRevision:7},source:{kind:'receiver',name:'OfflineAudioContext fixture',version:'test'},identities:{emitters:['emitter'],cues:['cue']},checks:[],evidenceLink:`sha256:${'c'.repeat(64)}`},listening:null};
  const later=checkReleaseClaim({...claim,record:{...claim.record,device:{kind:'physical',id:'desk-1',requirementRef:'req-1',observedAt:'2099-01-01T00:00:00Z'}}});
  assert.ok(later.reasonCodes.includes('record-in-the-future'));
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
