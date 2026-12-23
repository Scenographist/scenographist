import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import ReviewPage from '@/pages/review';
import {avScene} from '../../../../tests/fixtures/experience/av';
import {savedPreset} from '../../../../tests/fixtures/experience/saved-preset';
import {reorderExperienceStops} from '@shared/lens/experience/saved';
vi.mock('@/components/studio/viewport',()=>({Viewport:(props:any)=><output data-testid="camera">{JSON.stringify({scene:props.scene,pose:props.goTo})}</output>}));
const scene=avScene();scene.settings['lens-experience']=savedPreset(scene);
const source={scene,link:{takeId:'source',access:'comment',takeName:'Source take',takeDate:'2026-12-09',sceneName:scene.title},viewpoints:[]};
const target=structuredClone(source);target.link.takeId='target';target.link.takeName='Compared take';target.scene.revision++;
target.scene.settings['lens-experience']=reorderExperienceStops(savedPreset(scene),'route-journey',['stop-arrival','stop-return','stop-immersive']);
(target.scene.settings['lens-experience'] as any).zones[1].outline=(target.scene.settings['lens-experience'] as any).zones[1].outline.map((p:any)=>({...p,x:p.x+2}));
class Socket {static OPEN=1;readyState=0;close(){}send(){}}
beforeEach(()=>{vi.stubGlobal('WebSocket',Socket);vi.stubGlobal('matchMedia',()=>({matches:false,addEventListener(){},removeEventListener(){}}));});
afterEach(()=>{cleanup();vi.unstubAllGlobals();sessionStorage.clear();});
const camera=()=>JSON.parse(screen.getByTestId('camera').textContent!);
async function compare(){fireEvent.change(screen.getByLabelText('Revised take review link'),{target:{value:'/review/target'}});fireEvent.submit(screen.getByRole('form',{name:'Compare a revised take'}));await screen.findByRole('region',{name:'Take comparison'});}
function serve(revised:typeof source=target){vi.stubGlobal('fetch',vi.fn((url:string)=>Promise.resolve(Response.json(url.endsWith('/comments')?{threads:[],decisions:[]}:url.includes('/target')?revised:source))));}
it('moves the actual viewport inputs to the same stable stop in each frozen take and restores focus',async()=>{
 serve();render(<ReviewPage token="source"/>);
 fireEvent.click(await screen.findByRole('button',{name:'2. Immersive room / Exit'}));
 expect(camera().pose.target.x).toBe(6);const original=structuredClone(camera().scene);
 await compare();expect(camera().scene.revision).toBe(scene.revision+1);expect(camera().pose.target.x).toBe(8);
 expect(screen.getByRole('button',{name:'3. Immersive room / Exit · Selected'})).toBeTruthy();
 expect((screen.getByRole('button',{name:'Comment on stop'}) as HTMLButtonElement).closest('fieldset')!.disabled).toBe(true);
 fireEvent.click(screen.getByRole('button',{name:'Return to source take'}));
 await waitFor(()=>expect(document.activeElement).toBe(screen.getByRole('button',{name:'2. Immersive room / Exit · Selected'})));
 expect(camera().pose.target.x).toBe(6);expect(camera().scene).toEqual(original);
});
it('reports an absent stop without focusing a different visit at its old number',async()=>{
 const removed=structuredClone(target);const plan=removed.scene.settings['lens-experience'] as any;plan.routes[0].stopIds.pop();plan.routes[0].zoneIds.pop();
 serve(removed);render(<ReviewPage token="source"/>);fireEvent.click(await screen.findByRole('button',{name:'2. Immersive room / Exit'}));
 await compare();expect(screen.getByRole('region',{name:'Take comparison'}).textContent).toContain('absent');
 expect(camera().pose).toBeUndefined();expect(document.querySelector('[data-review-stop][aria-current="step"]')).toBeNull();
});
