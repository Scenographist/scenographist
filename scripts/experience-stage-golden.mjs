/** Synthetic stage fixture export witness; never reads a deployed scene. */
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
// Run with TZ=UTC against the unchanged main checkout to regenerate evidence.
if(process.argv.length!==4||process.env.TZ!=='UTC')throw new Error('Usage: TZ=UTC node --import tsx scripts/experience-stage-golden.mjs <baseline checkout> <output.json>');
const root=resolve(process.argv[2]),destination=process.argv[3];
const sourceMain=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
const RealDate=Date;globalThis.Date=class extends RealDate {constructor(...args){super(...(args.length?args:['2026-12-08T00:00:00Z']));}static now(){return new RealDate('2026-12-08T00:00:00Z').getTime();}};
const load=p=>import(pathToFileURL(resolve(root,p)).href);
process.argv[2]='/private/tmp/s03-133-native-baseline';
await load('shared/registrations.ts');
const {sampleScene}=await load('scripts/export-fixtures.ts');
const {sceneSchema}=await load('shared/scene.ts');
const {stagePlanPdf,stageSectionPdf}=await load('shared/export/plans.ts');
const {rigMvr}=await load('shared/export/mvr.ts');
const {writeDxf}=await load('worker/services/export/dxf.ts');
const {materialManifest}=await load('shared/materials.ts');
const content={
 'stage/ground-plan.pdf':await stagePlanPdf(sampleScene),'stage/section.pdf':await stageSectionPdf(sampleScene),
 'stage/rig.mvr':rigMvr(sampleScene),'stage/layout.dxf':writeDxf(sampleScene),
 'materials.json':JSON.stringify(materialManifest(sampleScene),null,2),
};
const hashes=Object.fromEntries(Object.entries(content).map(([p,b])=>[p,createHash('sha256').update(b).digest('hex')]));
writeFileSync(destination,JSON.stringify({sourceMain,fixedTime:'2026-12-08T00:00:00Z',scene:sampleScene,opened:JSON.stringify(sceneSchema.parse(sampleScene)),sha256:hashes},null,2)+'\n');
console.log(hashes);
