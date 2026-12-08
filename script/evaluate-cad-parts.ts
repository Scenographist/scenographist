/** Offline analytic fixture exports; no model, provider, credentials or scene writes. */
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import cases from '../tests/fixtures/cad/cases.json' with {type:'json'};
import {constructCadPart} from '../shared/cad-part';
import {stepFile} from '../worker/services/buildsheet/step';
const directory=process.argv[2];if(!directory)throw new Error('Usage: node --import tsx script/evaluate-cad-parts.ts OUTPUT_DIRECTORY');
await mkdir(directory,{recursive:true});const results=[];
for(const [index,sample] of cases.entries()){
 const result=constructCadPart(sample.spec),file=`part-${index}.step`;
 await writeFile(path.join(directory,file),stepFile({name:sample.name,primitives:result.solids,timestamp:'2026-12-08T00:00:00Z',geometryDescription:'Authored custom CAD regression fixture; geometry not structurally certified'}));
 results.push({file,name:sample.name,solids:result.solids.length,volumeM3:result.volumeM3,expected:sample.expected,overall:result.overall});
}
await writeFile(path.join(directory,'manifest.json'),JSON.stringify({providerCalls:0,results},null,2)+'\n');
console.log(JSON.stringify({fixtures:results.length,providerCalls:0,output:directory}));
