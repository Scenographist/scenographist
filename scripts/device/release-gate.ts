/** Component evidence preflight. It never authorizes a release or infers a listening pass. */
import {z} from 'zod';
import {readFileSync,statSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {evaluateTarget,type Q1Expectation,type EvidenceRecord} from '../../shared/acceptance/q1';
// @ts-expect-error Existing ESM evidence validator has no declaration file.
import {validate,realTimestamp,isVoid,DESKTOP_GPU} from './evidence.mjs';

const text=z.string().trim().min(1).max(2000),sha=z.string().regex(/^[a-f0-9]{40}$/),digest=z.string().regex(/^(?:sha256:)?[a-f0-9]{64}$/);
const date=z.string().refine(realTimestamp,'A real zoned timestamp is required');
const deviceClaim=z.object({schema:z.literal('scenographist.device-release-claim/v1'),kind:z.literal('device'),commit:sha,releasedAt:date,
  deviceClass:z.enum(['desktop','phone','tablet']),record:z.unknown()}).strict();
const avClaim=z.object({schema:z.literal('scenographist.device-release-claim/v1'),kind:z.literal('av'),
  expectation:z.object({release:text,worldRevision:z.number().int().nonnegative(),releasedAt:date,
    take:z.object({label:z.enum(['A','B']),takeId:text,digest}).strict(),
    identities:z.object({sound:z.object({emitters:z.array(text).min(1),cues:z.array(text).min(1),tracks:z.array(text).optional()}).strict()}).strict()}).strict(),
  record:z.unknown(),listening:z.unknown()}).strict();
const claimSchema=z.discriminatedUnion('kind',[deviceClaim,avClaim]);
const nonphysical=/fixture|mock|synthetic|headless|emulat|swiftshader|offlineaudiocontext/i;
/** What emulators, simulators and browser device modes call themselves. A person can still write a false record: the owner reviews it. */
const software=/emulat|simulat|devtools|headless|sdk_g?phone|goldfish|ranchu|swiftshader|llvmpipe|softpipe|software (?:rasteri[sz]er|render)|virtualbox|vmware|parallels|virgl|paravirtual|sdk built for|google_sdk|generic_x86|genymotion|bluestacks|ldplayer|nox ?player|\bmemu\b|waydroid|qemu|virtual (?:phone|tablet|device)|mumu ?player|gameloop|gdi generic|browserstack|device farm|test lab|sauce ?labs|lambdatest|cuttlefish|hyper-?v\b|appetize|corellium|\bavd(?:\b|_)/i;
/**
 * The role a person states. A tool's name is refused wherever it stands. "Automated", "harness" and "bot" also occur
 * in stage work ("rigging harness technician"), so they pass only for a person in it, and never beside a word for testing.
 * "Automation", "fixture", "simulation" and "CI" are departments too: they pass when the role names a person.
 */
const tool=/mock|synthetic|headless|playwright|puppeteer|selenium|github actions|\bai\b|\b(?:emulat|simulat)(?:ed|or)\b/i;
const scripted=/\bautomated\b|harness|\b(?:ro)?bots?\b/i,department=/automation|fixture|simulation|emulation|\bci\b/i;
const stage=/lighting|moving.?light|rigging|stage|scenic|scenery|flying|theat(?:re|er)/i,testing=/\b(?:tests?|testing|validation|desktop|scripts?|ci)\b/i;
const person=/\b(?:technician|tech|operator|engineer|designer|programmer|electrician|rigger|manager|director|producer|supervisor|specialist|assistant|artist|stagehand|owner|head|lead|crew|chief)\b/i;
const automated=(role:string)=>tool.test(role)||(scripted.test(role)&&!(stage.test(role)&&person.test(role)&&!testing.test(role)))||(department.test(role)&&!person.test(role));
/** What a browser that hides its GPU, or a hand-filled row, gives instead of one. */
const noGpu=/^(?:unknown|none|null|undefined|n\/?a|tbd|not available|masked|hidden|redacted|(?:webkit )?webgl(?: [\d.]+)?|[^a-z0-9]*)$/i;
/** Reads a name as a person sees it: full-width letters become plain ones, and characters without a width go. */
const seen=(value:unknown)=>String(value??'').normalize('NFKC').replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu,'');
const named=(value:unknown)=>typeof value==='string'&&value.trim().length>1&&!/^(?:unknown|none|n\/?a|tbd|todo|example|test)$/i.test(value.trim());
const valueText=(value:unknown)=>typeof value==='string'&&value.trim().length>0;
export interface ClaimVerdict {eligibleForOwnerReview:boolean;component:string;reasonCodes:string[];releaseAuthorized:false;listeningPassInferred:false}
/** Clocks differ a little; a record from tomorrow was not made yet. */
const CLOCK_SKEW_MS=5*60_000;
export function checkReleaseClaim(raw:unknown,now=Date.now()):ClaimVerdict {
  const future=(t:unknown)=>realTimestamp(t)&&Date.parse(t as string)>now+CLOCK_SKEW_MS;
  const parsed=claimSchema.safeParse(raw),reasonCodes:string[]=[];
  const result=(component:string):ClaimVerdict=>({eligibleForOwnerReview:reasonCodes.length===0,component,reasonCodes:[...new Set(reasonCodes)],releaseAuthorized:false,listeningPassInferred:false});
  if(!parsed.success){reasonCodes.push('invalid-or-missing-claim');return result('unknown');}
  const c=parsed.data;
  if(c.kind==='device'){
    const r=c.record as Record<string,any>|null;
    if(!r||typeof r!=='object'){reasonCodes.push('missing-device-record');return result(c.deviceClass);}
    if(r.device?.physical!==true)reasonCodes.push('not-physical-device-evidence');
    if(r.device?.class!==c.deviceClass)reasonCodes.push('wrong-device-class');
    if(r.build?.commit!==c.commit)reasonCodes.push('wrong-build-commit');
    if(!realTimestamp(r.recordedAt)||Date.parse(r.recordedAt)<Date.parse(c.releasedAt))reasonCodes.push('record-predates-release');
    if(!named(r.operatorRole)||!named(seen(r.operatorRole))||!/\p{L}/u.test(seen(r.operatorRole))||automated(seen(r.operatorRole)))reasonCodes.push('synthetic-or-automated-record');
    const rows=(Array.isArray(r.collected)?r.collected:[]).filter((x:any)=>x&&typeof x==='object'&&!isVoid(x)) as Record<string,any>[],env=rows.map(x=>x.environment??{});
    if([r.device?.model,r.device?.os,r.device?.osVersion,r.device?.browser,r.device?.browserVersion,r.device?.renderer,r.network?.kind,...env.flatMap(e=>[e.renderer,e.vendor,e.userAgent])].some(v=>software.test(seen(v))))reasonCodes.push('emulated-or-software-device');
    // The collector reads both from the page. Without them nothing says which hardware drew it.
    if(!env.length||env.some(e=>[e.renderer,e.vendor].some(v=>!valueText(v)||noGpu.test(seen(v).trim()))))reasonCodes.push('unidentified-graphics-hardware');
    // A Windows tablet may have a desktop GPU; an Android or iPad one does not.
    if(c.deviceClass==='tablet'&&/android|ipad|\bios(?![a-z])|fire ?os|harmony|lineage|hyperos/i.test(seen(r.device?.os))&&env.some(e=>DESKTOP_GPU.test(`${e.renderer??''} ${e.vendor??''}`)))reasonCodes.push('emulated-or-software-device');
    if([r.recordedAt,...rows.map(x=>x.recordedAt)].some(future))reasonCodes.push('record-in-the-future');
    if(rows.some(x=>!realTimestamp(x.recordedAt)||Date.parse(x.recordedAt)<Date.parse(c.releasedAt)))reasonCodes.push('rows-predate-release');
    try{if(validate(r,{draft:false}).errors.length)reasonCodes.push('device-record-invalid-or-incomplete');}catch{reasonCodes.push('device-record-invalid-or-incomplete');}
    if(!Array.isArray(r.briefToReview)||r.briefToReview.length===0||r.briefToReview.some((s:any)=>!s||s.status!=='done')||!Array.isArray(r.blocked)||r.blocked.length)reasonCodes.push('device-workflow-not-complete');
    return result(c.deviceClass);
  }
  const r=c.record as EvidenceRecord|null,l=c.listening as Record<string,any>|null;
  if(!r||typeof r!=='object'){reasonCodes.push('missing-av-record');return result('sound');}
  if(r.target!=='sound'||r.source?.kind!=='receiver'||!named(r.source?.name)||!named(r.source?.version)||nonphysical.test(`${r.source?.name??''} ${r.source?.version??''}`))reasonCodes.push('not-named-av-receiver');
  if(r.device?.kind!=='physical'||!named(r.device?.id)||!named(r.device?.requirementRef)||nonphysical.test(r.device?.id??''))reasonCodes.push('missing-physical-av-device');
  if(!realTimestamp(r.device?.observedAt)||Date.parse(r.device?.observedAt??'')<Date.parse(c.expectation.releasedAt))reasonCodes.push('av-record-predates-release');
  if(future(r.device?.observedAt))reasonCodes.push('record-in-the-future');
  if(!Array.isArray(r.checks)||r.checks.length===0||r.checks.some(x=>!x||!x.pass||!valueText(x.name)||!valueText(x.expected)||!valueText(x.observed)||x.fidelity==='visual-only'))reasonCodes.push('av-checks-not-complete');
  if(!l||l.kind!=='listener-observation'||l.takeId!==c.expectation.take.takeId||l.takeDigest!==c.expectation.take.digest||!named(l.monitor)||!named(l.note)||nonphysical.test(String(l.monitor)))reasonCodes.push('missing-matching-listening-observation');
  // Reuse the Q1 owner's identity/revision/digest/receiver/known-loss policy.
  // A listening observation remains human evidence, never an inferred pass.
  try{if(evaluateTarget(c.expectation as Q1Expectation,'sound',[r]).status!=='pass')reasonCodes.push('q1-sound-evidence-not-ready');}catch{reasonCodes.push('q1-sound-evidence-not-ready');}
  return result('sound');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  let verdict:ClaimVerdict;
  try{
    const [file,...extra]=process.argv.slice(2);if(!file||extra.length||statSync(file).size>1024*1024)throw new Error('Expected one bounded claim file');
    verdict=checkReleaseClaim(JSON.parse(readFileSync(file,'utf8')));
  }catch{verdict={eligibleForOwnerReview:false,component:'unknown',reasonCodes:['unreadable-or-missing-claim-file'],releaseAuthorized:false,listeningPassInferred:false};}
  // No raw record, credentials, device IDs, private links, notes or path names.
  console.log(JSON.stringify(verdict));process.exitCode=verdict.eligibleForOwnerReview?0:1;
}
