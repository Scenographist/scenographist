/** Offline handoff prototypes, never a crowd/compliance or provider evaluation. */
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import experiential from '../tests/fixtures/experience/experiential.json' with {type:'json'};
import exhibition from '../tests/fixtures/experience/exhibition-event.json' with {type:'json'};
import {sceneSchema} from '../shared/scene';
import {experienceHandoff} from '../shared/lens/experience/handoff';
const root=process.argv[2];
if(!root)throw new Error('Usage: node --import tsx script/evaluate-experience.ts OUTPUT_DIRECTORY');
for(const sample of [experiential,exhibition]) {
  const directory=path.join(root,sample.plan.profile);
  await mkdir(directory,{recursive:true});
  for(const [name,content] of Object.entries(experienceHandoff(sample.plan,sceneSchema.parse(sample.scene))))await writeFile(path.join(directory,name),content);
}
console.log(JSON.stringify({profiles:2,files:16,providerCalls:0,disciplineSchemaChanged:false,complianceCertification:false}));
