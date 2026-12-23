/** Actual rule generator receipt; no model, network, scene write or mocked response. */
import os from 'node:os';
import {heldOutSpatial,threeRoomPlan} from '../evals/spatial/doorway-fixture';
import {generateAlternatives,previewAlternatives} from '../shared/spatial-eval/generate';
import {buildReport,runSuite} from '../shared/spatial-eval/runner';
import {percentile,scalePlan} from '../shared/spatial-eval/evaluate';
const samples=Number(process.argv[2]??30);
if(!Number.isInteger(samples)||samples<1||samples>1000)throw new Error('Samples must be 1–1000');
const generate=(id:string,seed:number)=>{
  const fixture=heldOutSpatial.find(f=>f.plan.id===id);if(!fixture)throw new Error('Unknown fixture');
  return generateAlternatives(fixture.plan,{seed,expectedRevision:fixture.plan.inputRevision});
};
const suite=await runSuite(heldOutSpatial,generate,[1,2,3,17]);
const timing=[];
for(const n of [0,10,100,400]){
  const plan=scalePlan(threeRoomPlan,n,'D'),ms:number[]=[];
  // Execute and time generation itself, not the evaluator's label-mismatch exit.
  for(let i=0;i<samples;i++){const before=performance.now();const r=generateAlternatives(plan,{seed:17,expectedRevision:plan.inputRevision});ms.push(performance.now()-before);if(r.refusal||r.candidates.length!==2)throw new Error('Timing fixture did not generate two candidates');}
  ms.sort((a,b)=>a-b);timing.push({objects:plan.objects.length,samples,p50Ms:percentile(ms,50),p95Ms:percentile(ms,95)});
}
const report={...buildReport({fixtures:heldOutSpatial,suite,reviews:[],timing:null,host:null}),
  actualGenerator:true,generatorTiming:{host:{runtime:process.version,platform:`${process.platform}-${process.arch}`,cpu:os.cpus()[0]?.model??'unknown'},rows:timing},
  traces:await Promise.all(heldOutSpatial.map(f=>previewAlternatives(f.plan,{seed:17,expectedRevision:f.plan.inputRevision}))),
  limitations:['Pure geometry preview; no Studio Apply, persisted route edit, native take admission or designer usefulness acceptance.','Bounded convex rooms and consistent parallel-opening choices; not exhaustive path planning.','No crowd, evacuation, accessibility or safety certification.'],
  cost:{providerCalls:0,costCredits:0},professionalReview:{status:'pending',rows:0}};
console.log(JSON.stringify(report,null,2));
if(suite.runs.some(r=>!r.result.passed))process.exitCode=1;
