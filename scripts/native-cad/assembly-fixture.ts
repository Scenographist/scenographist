import {mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {nativeStepBundle,nativeStepZipBundle} from '../../worker/services/export/native-step';
export {assemblyFixture} from '../../shared/native-cad/assembly-fixture';
import {assemblyFixture,supplementalStepFixtures} from '../../shared/native-cad/assembly-fixture';

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const path=resolve(process.argv[2]??'test-results/native-step');await mkdir(path,{recursive:true});
  const bundle=await nativeStepZipBundle(assemblyFixture,'2026-12-15T12:00:00Z');
  await writeFile(resolve(path,'native-rig.zip'),bundle.bytes);
  await writeFile(resolve(path,'native-rig.step'),bundle.step);await writeFile(resolve(path,'recipe.json'),bundle.recipe);
  await writeFile(resolve(path,'manifest.json'),JSON.stringify(bundle.manifest,null,2)+'\n');
  for(const fixture of supplementalStepFixtures){
    const sample=await nativeStepBundle(fixture,'2026-12-15T12:00:00Z');
    await writeFile(resolve(path,fixture.id+'.step'),sample.step);
    await writeFile(resolve(path,fixture.id+'-recipe.json'),sample.recipe);
    await writeFile(resolve(path,fixture.id+'-manifest.json'),JSON.stringify(sample.manifest,null,2)+'\n');
  }
  console.log(JSON.stringify({schema:bundle.manifest.schema,stepSha256:bundle.manifest.stepSha256,definitions:2,partOccurrences:3,sourceAuthority:bundle.manifest.source.authority}));
}
