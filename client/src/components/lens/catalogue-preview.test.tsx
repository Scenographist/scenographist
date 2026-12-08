import '@shared/registrations';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import type { Scene } from '@shared/scene';
import { ArchSchedulePanel } from './arch';

afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const scene=(id:string):Scene=>({id,projectId:'p',title:id,discipline:'architecture',revision:1,settings:{},bounds:{width:20,depth:16,height:10},objects:[{id:'chair',parentId:null,name:'Chair',group:'props',role:'chair',kind:'box',params:{},position:{x:0,y:.5,z:0},size:{width:1,depth:1,height:1},rotation:{x:0,y:0,z:0},asset:null,material:null,notes:null,visible:true,locked:false,status:'draft',provenance:'exact'}]});
it('invalidates a pending catalogue preview when its scene changes',async()=>{
  let resolve!:(response:Response)=>void;
  const fetchMock=vi.fn(()=>new Promise<Response>(r=>resolve=r));vi.stubGlobal('fetch',fetchMock);
  const client=new QueryClient(), edit=vi.fn();
  const ui=(s:Scene)=><QueryClientProvider client={client}><ArchSchedulePanel scene={s} selected={['chair']} onEdit={edit} onSelect={vi.fn()} disabled={false}/></QueryClientProvider>;
  const view=render(ui(scene('first')));
  fireEvent.change(screen.getByLabelText('Catalogue item'),{target:{value:'desk'}});
  expect(edit).not.toHaveBeenCalled();expect(fetchMock).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Preview replacement'));
  await waitFor(()=>expect(fetchMock).toHaveBeenCalledTimes(1));
  view.rerender(ui(scene('second')));
  resolve(Response.json({revision:1,changed:1,affected:[{id:'old',name:'OLD SCENE'}],skipped:[],parts:[],warnings:[],violations:[]}));
  await waitFor(()=>expect(screen.getByText('Preview replacement').closest('button')!.disabled).toBe(false));
  expect(screen.queryByRole('dialog')).toBeNull();expect(screen.queryByText('OLD SCENE')).toBeNull();
  expect(edit).not.toHaveBeenCalled();
});
it('discards a displayed preview after a revision or selected row changes',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json({revision:1,changed:1,affected:[],skipped:[],parts:[],warnings:[],violations:[]})));
  const client=new QueryClient(), s=scene('preview');
  const ui=(revision:number)=><QueryClientProvider client={client}><ArchSchedulePanel scene={{...s,revision}} selected={['chair']} onEdit={vi.fn()} onSelect={vi.fn()} disabled={false}/></QueryClientProvider>;
  const view=render(ui(1));fireEvent.change(screen.getByLabelText('Catalogue item'),{target:{value:'desk'}});fireEvent.click(screen.getByText('Preview replacement'));
  await screen.findByRole('dialog');view.rerender(ui(2));
  expect(screen.queryByRole('dialog')).toBeNull();
});
