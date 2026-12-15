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
await mkdir(output,{recursive:true});
await writeFile(join(output,'fixtures.json'),JSON.stringify({contract:'scenographist.native-cad-fixtures/v1',units:'m',upAxis:'Y',cases:[{id:'notched-panel',...panel},{id:'offset-bore',...bore}]},null,2)+'\n');
console.log('Wrote two synthetic native CAD fixtures; no receiver or device acceptance claimed.');
