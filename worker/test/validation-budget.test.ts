import {beforeEach,it,expect} from 'vitest';
import {registerUser,resetDatabase,requestAs,json} from './helpers';
import {createScene} from './scene-fixtures';
beforeEach(resetDatabase);
it('rejects oversized invalid operation arrays with bounded validation errors and no revision change',async()=>{
  const owner=await registerUser('validation-budget@example.test'),scene=await createScene(owner);
  const response=await requestAs(owner,`/api/scenes/${scene.id}/ops`,json('POST',{baseRevision:scene.revision,ops:Array(100000).fill(null)}));
  expect(response.status).toBe(400);
  const body=await response.json() as {details?:unknown[];violations?:unknown[]};
  expect(JSON.stringify(body).length).toBeLessThan(2000);
  const after=await(await requestAs(owner,`/api/scenes/${scene.id}`)).json();expect(after).toEqual(scene);
});
