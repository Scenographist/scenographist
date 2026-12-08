import {describe,it,expect} from 'vitest';
import {materialAssembly} from '../../tests/fixtures/experience/material-assembly';
import {PARTS_MATERIALS_KEY} from '../../shared/scene';
import experiential from '../../tests/fixtures/experience/experiential.json';
import exhibition from '../../tests/fixtures/experience/exhibition-event.json';
import {sceneSchema,type Scene} from '../../shared/scene';
import {analyzeExperience} from '../../shared/lens/experience/analysis';
import {experienceHandoff} from '../../shared/lens/experience/handoff';
import {validateExperiencePlan} from '../../shared/lens/experience/schema';
import {polygonArea,validPolygon,polygonDistance,routeDistance,routeClearance,viewingGeometry,objectFootprint,gridOffset,polygonsIntersect} from '../../shared/lens/experience/geometry';
const rect=(x:number,z:number,w:number,d:number)=>[{x,z},{x:x+w,z},{x:x+w,z:z+d},{x,z:z+d}];
const scene=()=>sceneSchema.parse(experiential.scene);
describe('portable experiential/exhibition planning',()=>{
  for(const sample of [experiential,exhibition])it(`analyzes authored ${sample.plan.profile} and exports reusable schedules`,()=>{
    const s=sceneSchema.parse(sample.scene),a=analyzeExperience(sample.plan,s);
    expect(a.routes[0].lengthM).toBe(sample.expected.routeDistanceM);
    expect(a.zones.map(z=>z.areaM2)).toEqual(sample.expected.zoneAreasM2);
    expect(a.indicativePower).toEqual({knownRatedWatts:600,unknownItems:2,estimatedItems:1,diversityApplied:false,circuitSizingAvailable:false});
    expect(a.routes[0].assumedTravelSeconds).toBe(12);
    const files=experienceHandoff(sample.plan,s);
    expect(Object.keys(files)).toHaveLength(8);
    expect(files['graphics.csv']).toContain('Arrival graphic');expect(files['av-equipment.csv']).toContain('Projection surface');
    expect(JSON.parse(files['exhibition-layout.json']).sequence[2].assumedDurationSeconds).toBeNull();
    expect(files['README.txt']).toContain('no fire');
    expect(experienceHandoff(sample.plan,s)).toEqual(files);
  });
  it('works with every existing discipline without changing its schema',()=>{
    for(const discipline of ['stage','film','game','architecture','interior']) {
      const s=sceneSchema.parse({...experiential.scene,discipline});expect(analyzeExperience(experiential.plan,s).plan.profile).toBe('experiential');
    }
    expect(()=>sceneSchema.parse({...experiential.scene,discipline:'experiential'})).toThrow();
  });
  it('rejects dangling/duplicate references, wrong units, outside plans and invented power',()=>{
    for(const edit of [
      (p:any)=>p.units='ft',(p:any)=>p.equipment[0].objectId='missing',
      (p:any)=>p.pointsOfInterest[0].zoneId='missing',(p:any)=>p.zones[0].objectIds.push('missing'),
      (p:any)=>p.sequence[0].zoneId='missing',(p:any)=>p.routes[0].id=p.zones[0].id,
      (p:any)=>p.routes[0].points[0].z=-11,(p:any)=>p.equipment[0].ratedWatts=0,
      (p:any)=>p.equipment.push({...p.equipment[0],id:'duplicate-equipment'}),
      (p:any)=>p.zones[0].outline=[{x:0,z:0},{x:2,z:2},{x:0,z:2},{x:2,z:0}],
    ]) {const plan=structuredClone(experiential.plan);edit(plan);expect(()=>validateExperiencePlan(plan,scene())).toThrow();}
  });
  it('keeps unknowns null and marks generated geometry and misplaced interactions',()=>{
    const s=scene();s.objects[1].provenance='visual only';
    const p=structuredClone(experiential.plan);p.routes[0].assumedSpeedMps=null as any;p.pointsOfInterest[0].position={x:0,z:0};
    const a=analyzeExperience(p,s);expect(a.zones[1].visualOnly).toBe(true);expect(a.equipment[1].provenance).toBe('visual only');
    expect(a.routes[0].assumedTravelSeconds).toBeNull();expect(a.placements).toHaveLength(1);
    const empty={...s,objects:[]};const plan={...p,zones:[],equipment:[],pointsOfInterest:[],sequence:[]};
    expect(analyzeExperience(plan,empty).routes[0].clearanceM).toBeNull();
  });
  it('escapes spreadsheet formulas and quote/newline content in exported user strings',()=>{
    const s=scene();s.objects[0].name='=HYPERLINK("bad")\nTitle';
    const csv=experienceHandoff(experiential.plan,s)['graphics.csv'];
    expect(csv).toContain('"\'=HYPERLINK(""bad"")\nTitle"');
  });
  it('caps conflict output and rejects excessive analysis work',()=>{
    const s=scene();s.objects=Array.from({length:60},(_,i)=>({...s.objects[0],id:`obj${i}`}));
    const p={...experiential.plan,zones:[],equipment:[],pointsOfInterest:[],sequence:[],routes:[]};
    const a=analyzeExperience(p,s);expect(a.conflictCount).toBe(1770);expect(a.conflicts).toHaveLength(1000);expect(a.conflictsTruncated).toBe(true);
    s.objects=Array.from({length:500},(_,i)=>({...s.objects[0],id:`obj${i}`}));
    expect(()=>analyzeExperience({...p,routes:Array.from({length:50},(_,i)=>({...experiential.plan.routes[0],id:`route${i}`,points:Array.from({length:200},(_,j)=>({x:0,z:j/100}))}))},s)).toThrow(/budget/);
  });
});
describe('analytic plan geometry',()=>{
  it('measures concave and reversed areas and rejects self-crossings/degenerate edges',()=>{
    const p=[{x:0,z:0},{x:3,z:0},{x:3,z:1},{x:1,z:1},{x:1,z:3},{x:0,z:3}];
    expect(validPolygon(p)).toBe(true);expect(polygonArea(p)).toBe(5);expect(polygonArea([...p].reverse())).toBe(5);
    expect(validPolygon([{x:0,z:0},{x:2,z:0},{x:1,z:0},{x:1,z:2}])).toBe(false);
    expect(validPolygon([{x:0,z:0},{x:1,z:0},{x:1,z:0}])).toBe(false);
    expect(polygonsIntersect(p,rect(1.5,1.5,.5,.5))).toBe(false);
    expect(polygonsIntersect(p,rect(.2,.2,.5,.5))).toBe(true);
  });
  it('measures footprint gaps including rotation and touching',()=>{
    expect(polygonDistance(rect(0,0,1,2),rect(2.2,0,1,2))).toBeCloseTo(1.2,10);
    expect(polygonDistance(rect(0,0,1,1),rect(1,0,1,1))).toBe(0);
    const o=scene().objects[0];o.size={width:2,depth:1,height:1};o.position={x:0,y:.5,z:0};o.rotation.y=90;
    const f=objectFootprint(o);expect(polygonArea(f.outline)).toBeCloseTo(2,10);expect(polygonDistance(f.outline,rect(1,0,1,1))).toBeCloseTo(.5,10);
    o.rotation.x=30;expect(objectFootprint(o).approximation).toBe('conservative AABB');
  });
  it('checks full route segments, not just endpoints, and preserves unknown clearance',()=>{
    const path=[{x:0,z:0},{x:3,z:4},{x:6,z:4}];expect(routeDistance(path)).toBe(8);
    expect(routeClearance([{x:-3,z:0},{x:3,z:0}],[rect(-.5,-.5,1,1)])).toBe(0);
    expect(routeClearance([{x:-3,z:0},{x:3,z:0}],[rect(-.5,1,1,1)])).toBe(1);
    expect(routeClearance(path,[])).toBeNull();
  });
  it('measures viewing distance/incidence in the surface frame and grid offset',()=>{
    const surface={position:{x:0,y:0,z:0},rotation:{x:0,y:0,z:0},size:{width:2,height:1,depth:.01}};
    expect(viewingGeometry({x:0,y:0,z:2},surface)).toMatchObject({distanceM:2,incidenceDegrees:0});
    expect(viewingGeometry({x:0,y:0,z:2},surface).horizontalSpanDegrees).toBeCloseTo(53.130102,5);
    expect(viewingGeometry({x:0,y:0,z:-2},surface).incidenceDegrees).toBe(180);
    surface.rotation.y=90;expect(viewingGeometry({x:2,y:0,z:0},surface).incidenceDegrees).toBeCloseTo(0,5);
    expect(gridOffset({x:1.2,z:-.4},{x:0,z:0},1)).toEqual({snapped:{x:1,z:0},offsetM:Math.hypot(.2,.4)});
    expect(()=>gridOffset({x:0,z:0},{x:0,z:0},0)).toThrow();
  });
});

describe('source-faithful professional handoffs',()=>{
  it('retains explicit and inherited part finishes without inheriting organizational authored children',()=>{
    const {s,p}=materialAssembly(),before=JSON.stringify(s),a=analyzeExperience(p,s);
    expect(a.equipment.map(e=>e.material)).toEqual(['panel-finish','panel-finish','root-wood',null]);
    expect(a.equipment.slice(0,3).every(e=>e.provenance==='visual only')).toBe(true);
    expect(a.equipment.map(e=>e.materialAssignment)).toEqual(['explicit','inherited','inherited','unassigned']);
    expect(a.equipment.map(e=>e.materialName)).toEqual(['Panel \"A\", satin\nowner label','Panel \"A\", satin\nowner label','Root plywood',null]);
    expect(JSON.stringify(s)).toBe(before);
    const csv=experienceHandoff(p,s)['graphics.csv'];expect(csv).toContain('panel-finish');expect(csv).toContain('root-wood');
  });
  it('exports stable material keys, safely quoted source labels and unassigned values',()=>{
    const {s,p}=materialAssembly(),files=experienceHandoff(p,s);
    expect(files['material-assignments.csv']).toContain('"panel-finish","Panel ""A"", satin\nowner label","explicit","visual only"');
    expect(files['material-assignments.csv']).toContain('"item-3","authored-child","Arrival graphic","graphics","","","unassigned","exact"');
    (s.settings[PARTS_MATERIALS_KEY] as {materials:{name:string}[]}).materials[1].name='=unsafe';
    expect(experienceHandoff(p,s)['material-assignments.csv']).toContain('"\'=unsafe"');
    s.settings={};expect(analyzeExperience(p,s).equipment.map(e=>e.materialName)).toEqual(['panel-finish','panel-finish','root-wood',null]);
  });
  it('rejects a finite positive assumption whose derived travel time exceeds numeric range',()=>{
    const p=structuredClone(experiential.plan);p.routes[0].assumedSpeedMps=Number.MIN_VALUE;
    expect(()=>analyzeExperience(p,scene())).toThrow(/travel time.*numeric range/i);
    expect(()=>experienceHandoff(p,scene())).toThrow(/travel time.*numeric range/i);
  });
  it('keeps very slow finite assumptions and unknown or zero-distance journeys distinct',()=>{
    const p=structuredClone(experiential.plan);p.routes[0].assumedSpeedMps=1e-100;
    expect(analyzeExperience(p,scene()).routes[0].assumedTravelSeconds).toBe(12/1e-100);
    p.routes[0].points=[{x:0,z:0},{x:0,z:0}];p.routes[0].assumedSpeedMps=Number.MIN_VALUE;
    expect(analyzeExperience(p,scene()).routes[0].assumedTravelSeconds).toBe(0);
    p.routes[0].assumedSpeedMps=null as any;expect(analyzeExperience(p,scene()).routes[0].assumedTravelSeconds).toBeNull();
  });
});

it('rejects nonfinite grid candidates from finite positive spacing',()=>{
  expect(()=>gridOffset({x:1,z:0},{x:0,z:0},Number.MIN_VALUE)).toThrow(/numeric range/i);
});
it('rejects nonfinite grid coordinates rather than emitting NaN',()=>{
  expect(()=>gridOffset({x:NaN,z:0},{x:0,z:0},1)).toThrow(/finite/);
  expect(()=>gridOffset({x:0,z:0},{x:Infinity,z:0},1)).toThrow(/finite/);
});

it('rejects positive journey time underflow instead of reporting an instantaneous trip',()=>{
  const p=structuredClone(experiential.plan);p.routes[0].points=[{x:0,z:0},{x:Number.MIN_VALUE,z:0}];p.routes[0].assumedSpeedMps=20;
  expect(()=>analyzeExperience(p,scene())).toThrow(/travel time.*numeric range/i);
});

describe('planning source-scene validation',()=>{
  for(const kind of ['duplicate-id','nonfinite-size','invalid-bounds','hidden-budget'])it(`rejects ${kind} before producing a handoff`,()=>{
    const s=scene(),p=structuredClone(experiential.plan);
    if(kind==='duplicate-id')s.objects.push({...structuredClone(s.objects[0]),material:'wrong-duplicate'});
    if(kind==='nonfinite-size')s.objects[0].size.width=NaN;
    if(kind==='invalid-bounds'){s.bounds.width=NaN;p.zones=[];p.routes=[];p.equipment=[];p.pointsOfInterest=[];p.sequence=[];}
    if(kind==='hidden-budget'){s.objects=Array.from({length:1001},(_,i)=>({...structuredClone(s.objects[0]),id:`hidden${i}`,visible:false}));p.zones=[];p.routes=[];p.equipment=[];p.pointsOfInterest=[];p.sequence=[];}
    expect(()=>analyzeExperience(p,s)).toThrow();
    expect(()=>experienceHandoff(p,s)).toThrow();
  });
});

it.each([' graphic ','\tgraphic\n','Écran A','graphic'])('preserves opaque scene object reference %j',id=>{
  const s=scene(),p=structuredClone(experiential.plan),original=s.objects[0].id;
  s.objects[0].id=id;
  for(const z of p.zones)z.objectIds=z.objectIds.map(value=>value===original?id:value);
  for(const e of p.equipment)if(e.objectId===original)e.objectId=id;
  for(const point of p.pointsOfInterest)if(point.objectId===original)point.objectId=id;
  const before=JSON.stringify({s,p}),a=analyzeExperience(p,s);
  expect(a.equipment[0].objectId).toBe(id);expect(a.equipment[0].material).toBe('plywood');
  expect(JSON.stringify({s,p})).toBe(before);
});
