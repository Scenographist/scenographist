/** Recorded brief -> real scene operations -> review -> real export consumer.
 * Model responses are authored fixtures, never live provider-quality evidence. */
import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {env} from 'cloudflare:test';
import fixtures from '../../evals/breakdown/cases.json';
import {createApp} from '../index';
import {registerUser,resetDatabase,requestAs,request,json} from './helpers';
import {validateScene,type Scene,type SceneObjectInput} from '../../shared/scene';
import {handleExportMessage,type ExportMessage} from '../services/export/handler';
beforeEach(resetDatabase);
afterEach(()=>vi.restoreAllMocks());
for(const fixture of fixtures.slice(0,5))it(`${fixture.discipline}: recorded brief through saved editable scene, review and four handoff packages`,async()=>{
  const owner=await registerUser(`${fixture.discipline}@workflow.example.test`);
  const other=await registerUser('other@workflow.example.test');
  const project=await(await requestAs(owner,'/api/projects',json('POST',{title:fixture.id,category:'stage-design',chatType:'concept'}))).json() as {id:string};
  let recordedCalls=0;
  const app=createApp(async()=>{recordedCalls++;return structuredClone(fixture.response);});
  const breakdown=await app.fetch(new Request('https://example.com/api/breakdowns',{...json('POST',{projectId:project.id,brief:fixture.brief,discipline:fixture.discipline,fixedDimensions:fixture.fixedDimensions}),headers:{'Content-Type':'application/json',Cookie:owner.cookie}}),env);
  expect(breakdown.status).toBe(201);expect(recordedCalls).toBe(1);
  const draft=await breakdown.json() as {id:string};
  let response=await requestAs(owner,`/api/breakdowns/${draft.id}/confirm`,json('POST',{}));expect(response.status).toBe(200);
  let scene=await response.json() as Scene;
  expect(scene.discipline).toBe(fixture.discipline);expect(scene.objects).toHaveLength(fixture.expectedObjectCount);expect(validateScene(scene)).toEqual([]);
  // Find a free location in the existing footprint; do not bypass overlap rules.
  const platform:SceneObjectInput={id:'workshop-platform',parentId:null,name:'Workshop platform',kind:'platform',params:{deckThickness:.018},group:'props',role:'platform',position:{x:0,y:.1,z:0},size:{width:1,depth:1,height:.2},rotation:{x:0,y:0,z:0},asset:null,material:'plywood',notes:null,status:'blockout',visible:true,locked:false};
  let placed=false;
  for(let x=-scene.bounds.width/2+1;x<scene.bounds.width/2-1&&!placed;x+=2)for(let z=-scene.bounds.depth/2+1;z<scene.bounds.depth/2-1&&!placed;z+=2){platform.position={x,y:.1,z};if(!validateScene({...scene,objects:[...scene.objects,{...platform,provenance:'exact'}]}).length)placed=true;}
  expect(placed).toBe(true);
  response=await requestAs(owner,`/api/scenes/${scene.id}/ops`,json('POST',{baseRevision:scene.revision,ops:[{type:'add',object:platform}]}));expect(response.status).toBe(200);scene=await response.json() as Scene;
  response=await requestAs(owner,`/api/scenes/${scene.id}/ops`,json('POST',{baseRevision:scene.revision,ops:[{type:'set notes',id:platform.id,notes:'Reviewed dimensional source'},{type:'rotate',id:platform.id,rotation:{x:0,y:5,z:0}}]}));expect(response.status).toBe(200);scene=await response.json() as Scene;
  const saved=await(await requestAs(owner,`/api/scenes/${scene.id}`)).json();expect(saved).toEqual(scene);
  expect((await requestAs(other,`/api/scenes/${scene.id}`)).status).toBe(404);
  expect((await(await requestAs(owner,`/api/scenes/${scene.id}/ops?since=0`)).json() as unknown[]).length).toBeGreaterThanOrEqual(3);
  const take=await requestAs(owner,`/api/scenes/${scene.id}/takes`,json('POST',{name:'Workflow review'}));expect(take.status).toBe(201);
  const linkResponse=await requestAs(owner,`/api/scenes/${scene.id}/review-links`,json('POST',{access:'comment'}));expect(linkResponse.status).toBe(201);
  const link=await linkResponse.json() as {token:string};
  const review=await request(`/api/review/${link.token}`);expect(review.status).toBe(200);
  // The same objects, without what the review does not show: the role, the notes, what a material is called and a deck's thickness.
  expect((await review.json() as {scene:Scene}).scene.objects).toEqual(scene.objects.map(o=>({...o,params:o.kind==='platform'?{}:o.params,role:'',notes:null,locked:false,material:o.material&&expect.stringMatching(/^material-[0-9]+$/)})));
  expect((await request(`/api/review/${link.token}/decision`,json('POST',{decision:'approved',reviewerName:'Fixture reviewer'}))).status).toBe(201);
  for(const extension of ['pdf','csv','step']){const file=await requestAs(owner,`/api/scenes/${scene.id}/objects/${platform.id}/build-sheet.${extension}`);expect(file.status).toBe(200);expect((await file.arrayBuffer()).byteLength).toBeGreaterThan(100);}
  const messages:ExportMessage[]=[];
  vi.spyOn(env.GENERATION_QUEUE,'sendBatch').mockImplementation(async batch=>{messages.push(...Array.from(batch,m=>m.body as ExportMessage));return {} as QueueSendBatchResponse;});
  for(const kind of ['previs','stage','engine','bim']){
    const estimate=await requestAs(owner,`/api/scenes/${scene.id}/exports/plan`,json('POST',{kind}));expect(estimate.status).toBe(200);
    const created=await requestAs(owner,`/api/scenes/${scene.id}/exports`,json('POST',{kind}));expect(created.status).toBe(202);
    const pkg=await created.json() as {id:string};
    while(messages.length)expect(await handleExportMessage(messages.shift()!,env)).toBe('done');
    const result=await requestAs(owner,`/api/exports/${pkg.id}`);expect(result.status).toBe(200);
    const output=await result.json() as {status:string;files:{url:string|null;bytes:number}[]};expect(output.status).toBe('succeeded');expect(output.files.length).toBeGreaterThan(0);
    for(const file of output.files){expect(file.url).toBeTruthy();const download=await requestAs(owner,file.url!);expect(download.status).toBe(200);expect((await download.arrayBuffer()).byteLength).toBeGreaterThan(0);}
    expect((await requestAs(other,`/api/exports/${pkg.id}`)).status).toBe(404);
  }
  expect((await env.DB.prepare('SELECT COUNT(*) n FROM generation_jobs').first<{n:number}>())!.n).toBe(0);
  expect(recordedCalls).toBe(1);
});
