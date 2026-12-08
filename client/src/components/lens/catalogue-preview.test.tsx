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
const previewBody={revision:1,changed:1,affected:[{id:'chair',name:'Chair'}],skipped:[],parts:[],warnings:[],violations:[]};
function openPreview(fetchMock:ReturnType<typeof vi.fn>){
  vi.stubGlobal('fetch',fetchMock);
  const edit=vi.fn(), view=render(<QueryClientProvider client={new QueryClient()}><ArchSchedulePanel scene={scene('apply')} selected={['chair']} onEdit={edit} onSelect={vi.fn()} disabled={false}/></QueryClientProvider>);
  fireEvent.change(screen.getByLabelText('Catalogue item'),{target:{value:'desk'}});
  fireEvent.click(screen.getByText('Preview replacement'));
  return {edit,view};
}
it('names the item count while a replacement applies and disables the controls',async()=>{
  let resolveApply!:(r:Response)=>void;
  const fetchMock=vi.fn(async(_url:string,init:RequestInit)=>JSON.parse(String(init.body)).dryRun?Response.json(previewBody):new Promise<Response>(r=>resolveApply=r));
  openPreview(fetchMock);
  await screen.findByRole('dialog');
  fireEvent.click(screen.getByText('Apply catalogue replacement'));
  expect((await screen.findByRole('status')).textContent).toBe('Replacing 1 item…');
  expect(screen.getByText('Apply catalogue replacement').closest('button')!.disabled).toBe(true);
  expect(screen.getByText('Preview replacement').closest('button')!.disabled).toBe(true);
  resolveApply(new Response('nope',{status:500}));
  await waitFor(()=>expect(screen.queryByRole('status')).toBeNull());
});
it('shows a checking status while the preview is inspected',async()=>{
  openPreview(vi.fn(()=>new Promise<Response>(()=>{})));
  expect((await screen.findByRole('status')).textContent).toBe('Checking replacement…');
});
it('keeps the preview after a rejected apply, says nothing changed and offers a retry',async()=>{
  let applies=0;
  const fetchMock=vi.fn(async(_url:string,init:RequestInit)=>{
    if(JSON.parse(String(init.body)).dryRun) return Response.json(previewBody);
    applies++;
    return new Response('Scene revision moved on.',{status:409});
  });
  const {edit}=openPreview(fetchMock);
  await screen.findByRole('dialog');
  fireEvent.click(screen.getByText('Apply catalogue replacement'));
  const alert=await screen.findByRole('alert');
  expect(alert.textContent).toBe('409: Scene revision moved on. Nothing in the scene changed: the row, your choice and the preview are kept.');
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect((screen.getByLabelText('Catalogue item') as HTMLSelectElement).value).toBe('desk');
  fireEvent.click(screen.getByText('Retry replacement'));
  await waitFor(()=>expect(applies).toBe(2));
  expect(edit).not.toHaveBeenCalled();
});
it('shows notes and moves between schedule rows from the keyboard',()=>{
  const s=scene('rows');
  const second={...s.objects[0],id:'desk',name:'Desk',role:'desk',notes:'Bring the walnut sample',size:{width:1.6,depth:0.8,height:0.74}};
  const select=vi.fn();
  render(<QueryClientProvider client={new QueryClient()}><ArchSchedulePanel scene={{...s,objects:[...s.objects,second]}} selected={[]} onEdit={vi.fn()} onSelect={select} disabled={false}/></QueryClientProvider>);
  const rows=screen.getAllByRole('row').slice(1);
  expect(rows.map(r=>r.textContent)).toEqual([expect.stringContaining('—'),expect.stringContaining('Bring the walnut sample')]);
  rows[0].focus();
  fireEvent.keyDown(rows[0],{key:'ArrowDown'});
  expect(document.activeElement).toBe(rows[1]);
  fireEvent.keyDown(rows[1],{key:'Enter'});
  expect(select).toHaveBeenCalledWith('desk',false);
});
