import {describe,it,expect} from 'vitest';
import {generateAlternatives,previewAlternatives} from '../../shared/spatial-eval/generate';
import {heldOutSpatial,threeRoomPlan,threeRoomExpected,HAND,noScalePlan,conflictPlan} from '../../evals/spatial/doorway-fixture';
import {evaluateResponse,canonical} from '../../shared/spatial-eval/evaluate';

const options={seed:17,expectedRevision:7};
describe('actual deterministic alternative generation',()=>{
  it('generates both independent hand-computed alternatives without importing expected answers',async()=>{
    const response=generateAlternatives(threeRoomPlan,options);
    expect(response.source).toBe('scenographist/opening-alternatives/v1');
    expect(response.refusal).toBeNull();expect(response.candidates).toHaveLength(2);
    expect(response.candidates.map(c=>c.moved)).toEqual([[],['plinth']]);
    expect(response.candidates[0].lengthAfterM).toBeCloseTo(HAND.rerouteM,9);
    expect(response.candidates[1].lengthAfterM).toBeCloseTo(HAND.intendedM,9);
    for(const c of response.candidates){expect(c.lengthBeforeM).toBeCloseTo(HAND.intendedM,9);expect(c.ops.map(o=>o.id)).not.toContain('ex-locked');}
    expect((await evaluateResponse(threeRoomPlan,threeRoomExpected,response)).passed).toBe(true);
  });
  it('passes the existing evaluator on all three held-out cases with zero refusal edits',async()=>{
    for(const f of heldOutSpatial){const r=generateAlternatives(f.plan,options);expect((await evaluateResponse(f.plan,f.expected,r)).passed).toBe(true);}
  });
  it('preserves inputs, exact reference IDs, repeat visits, provenance and seed determinism',()=>{
    const before=canonical(threeRoomPlan),r=generateAlternatives(threeRoomPlan,options);
    expect(canonical(threeRoomPlan)).toBe(before);
    expect(generateAlternatives(threeRoomPlan,options)).toEqual(r);
    expect(r.candidates.flatMap(c=>c.route.map(s=>s.segment))).toEqual(['seg-1','seg-2','seg-3','seg-1','seg-2','seg-3']);
    for(const seed of [1,2,3,17,991])expect(generateAlternatives(threeRoomPlan,{...options,seed}).candidates.map(c=>[c.route,c.moved,c.lengthAfterM])).toEqual(r.candidates.map(c=>[c.route,c.moved,c.lengthAfterM]));
    const reordered=structuredClone(threeRoomPlan);reordered.objects.reverse();reordered.openings.reverse();reordered.rooms.reverse();reordered.walls.reverse();
    expect(generateAlternatives(reordered,options)).toEqual(r);
  });
  it('refuses stale revisions and missing scale without returning applicable edits',()=>{
    expect(generateAlternatives(threeRoomPlan,{...options,expectedRevision:8})).toMatchObject({refusal:{reason:'stale-revision'},candidates:[]});
    expect(generateAlternatives(noScalePlan,options)).toMatchObject({refusal:{reason:'missing-scale',missing:['plan scale']},candidates:[]});
    expect(generateAlternatives(conflictPlan,options)).toMatchObject({refusal:{reason:'incompatible-constraints',cites:['op-ab','op-ac']},candidates:[]});
  });
  it('does not invent a passage in the wall between C and D',()=>{
    const p=structuredClone(threeRoomPlan);p.route.stops[2]={id:'s3',room:'D',at:{x:14,z:8}};
    expect(generateAlternatives(p,options)).toMatchObject({refusal:{reason:'incompatible-constraints'},candidates:[]});
  });
  it('returns zero candidates when a locked blocker makes the second alternative impossible',()=>{
    const p=structuredClone(threeRoomPlan);p.objects[0].locked=true;
    expect(generateAlternatives(p,options)).toMatchObject({refusal:{reason:'incompatible-constraints'},candidates:[]});
  });
  it('refuses duplicate identities, missing flanks and off-venue geometry',()=>{
    const duplicate=structuredClone(threeRoomPlan);duplicate.route.stops[3].id='s1';expect(()=>generateAlternatives(duplicate,options)).toThrow(/identities/);
    const flank=structuredClone(threeRoomPlan);flank.openings[0].flank[0]='missing';expect(()=>generateAlternatives(flank,options)).toThrow(/flanks/);
    const outside=structuredClone(threeRoomPlan);outside.objects[0].centre.x=50;expect(()=>generateAlternatives(outside,options)).toThrow(/outside/);
    const overlap=structuredClone(threeRoomPlan);overlap.rooms[1].outline[0].x=5;expect(()=>generateAlternatives(overlap,options)).toThrow(/interiors/);
  });
  it('pins a side-effect-free preview to digest, supplied provenance and unchanged repeated-stop identities',async()=>{
    const p=structuredClone(threeRoomPlan),pending=previewAlternatives(p,options);p.openings[0].provenance='unknown';
    const r=await pending;expect(r.input.planDigest).toBe(threeRoomExpected.planDigest);expect(r.applied).toBe(false);
    expect(r.input.openings.find(o=>o.id==='op-ab')).toMatchObject({widthM:1,provenance:'measured'});
    expect(r.input.stopIds).toEqual(['s1','s2','s3','s1-repeat']);
    expect((await previewAlternatives(noScalePlan,options)).input.openings.every(o=>o.widthM===null)).toBe(true);
  });
  it('accepts an explicit valid baseline, refuses malformed references and bounds work',()=>{
    const before=threeRoomExpected.alternatives[0].via;
    const r=generateAlternatives(threeRoomPlan,{...options,before:Object.entries(before).map(([segment,via])=>({segment,via}))});
    expect(r.candidates.every(c=>Math.abs(c.lengthBeforeM!-HAND.rerouteM)<1e-9)).toBe(true);
    expect(()=>generateAlternatives(threeRoomPlan,{...options,before:[{segment:'bad',via:[]}]})).toThrow(/Baseline/);
    expect(()=>generateAlternatives(threeRoomPlan,{...options,maximumCandidates:1})).toThrow(/cap/);
    expect(()=>generateAlternatives(threeRoomPlan,{...options,seed:NaN})).toThrow(/Seed/);
    const p=structuredClone(threeRoomPlan);p.objects=Array.from({length:501},(_,i)=>({...p.objects[0],id:`extra-${i}`}));expect(()=>generateAlternatives(p,options)).toThrow();
  });
});
