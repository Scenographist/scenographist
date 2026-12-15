/** Synthetic fixtures only; never reads user files or starts a hosted job. */
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {evaluatePlanarCad} from '../../shared/native-cad/planar';
import {evaluateAnalyticCad} from '../../shared/native-cad/analytic';
const output=process.argv[2];
if(!output)throw new Error('Usage: node --import tsx scripts/native-cad/fixtures.ts <output-directory>');
const rect=(x:number,y:number,w:number,h:number)=>[[x,y],[x+w,y],[x+w,y+h],[x,y+h],[x,y]];
const plane={origin:[0,0,0],u:[1,0,0],v:[0,1,0]};
const panel=evaluatePlanarCad({version:2,units:'m',id:'panel',revision:0,tolerance:1e-7,workplane:plane,
  profile:{id:'outline',outer:[[0,0],[2,0],[2,.8],[1.5,.8],[1.5,1],[0,1],[0,0]],holes:[{id:'opening',loop:rect(.3,.3,.3,.2)}]},
  extrusion:{id:'thickness',distance:.1},pockets:[{id:'pocket',loop:rect(.9,.2,.4,.3),depth:.05}]});
const bore=evaluateAnalyticCad({version:3,units:'m',id:'plate',revision:0,tolerance:1e-7,workplane:plane,
  kind:'plate-bore',width:.5,height:.4,thickness:.02,bore:{id:'offset-hole',center:[.05,0],radius:.1},chordError:.001,maximumSegments:4096});
const angle=33*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle);
const rotate=(loop:number[][])=>loop.map(([x,y])=>[c*x-s*y,s*x+c*y]);
const rotated=evaluatePlanarCad({...panel.spec,profile:{...panel.spec.profile,outer:rotate(panel.spec.profile.outer),holes:panel.spec.profile.holes.map(h=>({...h,loop:rotate(h.loop)}))},
  pockets:panel.spec.pockets.map(p=>({...p,loop:rotate(p.loop)}))});
const oblique=evaluatePlanarCad({...panel.spec,profile:{...panel.spec.profile,outer:[[0,0],[2,0],[1,1],[0,1],[0,0]]}});
await mkdir(output,{recursive:true});
await writeFile(join(output,'fixtures.json'),JSON.stringify({contract:'scenographist.native-cad-fixtures/v1',units:'m',upAxis:'Y',cases:[{id:'notched-panel',...panel},{id:'offset-bore',...bore},{id:'rotated-panel',...rotated},{id:'oblique-panel',...oblique}]},null,2)+'\n');
console.log('Wrote four synthetic native CAD fixtures; no receiver or device acceptance claimed.');
