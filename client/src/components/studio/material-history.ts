import { useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { sceneContent, type Scene } from '@shared/scene';
import { apiRequest } from '@/lib/queryClient';

type Entry = { snapshot: ReturnType<typeof sceneContent>; label: string };
type History = { revision:number; past:Entry[]; future:Entry[] };
const histories = new Map<string,History>(), listeners = new Set<()=>void>();
const publish = (id:string, value:History) => { histories.set(id,value); listeners.forEach(fn=>fn()); };

/** Bounded, session-only bulk-material history shared by the palette and
 * catalogue. Any unrelated edit disables stale restores; the server also
 * checks the revision. Uses the existing atomic scene replacement route. */
export function useMaterialHistory(scene:Scene) {
  const client=useQueryClient();
  if(!histories.has(scene.id)) {
    if(histories.size>=5) histories.delete(histories.keys().next().value!);
    histories.set(scene.id,{revision:scene.revision,past:[],future:[]});
  }
  const history=useSyncExternalStore(fn=>{listeners.add(fn);return()=>listeners.delete(fn);},()=>histories.get(scene.id)!,()=>histories.get(scene.id)!);
  const restore=async(direction:'undo'|'redo')=>{
    const current=histories.get(scene.id)!;
    if(current.revision!==scene.revision) throw new Error('Scene changed; this material history cannot overwrite newer edits.');
    const entry=(direction==='undo'?current.past:current.future).at(-1);
    if(!entry) return;
    const response=await apiRequest('PUT',`/api/scenes/${scene.id}`,{baseRevision:current.revision,...entry.snapshot});
    const next:Scene=await response.json(), inverse={snapshot:sceneContent(scene),label:entry.label};
    publish(scene.id,direction==='undo'?{revision:next.revision,past:current.past.slice(0,-1),future:[...current.future,inverse].slice(-20)}:{revision:next.revision,past:[...current.past,inverse].slice(-20),future:current.future.slice(0,-1)});
    client.setQueryData(['/api/scenes',scene.id],next);
  };
  return {
    canUndo:history.revision===scene.revision && !!history.past.length,
    canRedo:history.revision===scene.revision && !!history.future.length,
    undoLabel:history.past.at(-1)?.label, redoLabel:history.future.at(-1)?.label,
    undo:()=>restore('undo'), redo:()=>restore('redo'),
    record:(before:Scene,after:Scene,label:string)=>{
      const current=histories.get(scene.id)!;
      publish(scene.id,{revision:after.revision,past:[...(current.revision===before.revision?current.past:[]),{snapshot:sceneContent(before),label}].slice(-20),future:[]});
      client.setQueryData(['/api/scenes',scene.id],after);
    },
  };
}
