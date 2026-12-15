import { useCallback, useEffect, useState } from 'react';
import type { Scene } from '@shared/scene';
import { Button } from '@/components/ui/button';
import { useShortcut, useShortcuts } from '@/lib/shortcuts';

/** Guidance is presentation state over the existing editor. No scene, object,
 * selection, take, history or execution identity is created or replaced. */
export function useStudioGuidanceCommand(guided:boolean,onChange:(value:boolean)=>void,available:boolean){
  const toggle=useCallback(()=>onChange(!guided),[guided,onChange]);
  const enabled=useCallback(()=>available,[available]);
  useShortcut({id:'studio-guidance',key:'',label:'Studio: toggle guided help / professional controls',run:toggle,enabled});
}
function StudioWorkspaceControl({onChange}:{onChange:(value:boolean)=>void}){
  return <section aria-label="Studio guidance" className="text-xs">
    <label>Workspace <select aria-label="Studio workspace" className="rounded border bg-background px-1 py-1" value="guided" onChange={event=>onChange(event.target.value==='guided')}>
      <option value="professional">Professional</option><option value="guided">Guided</option>
    </select></label>
  </section>;
}
export function StudioGuide({enabled,onGuidanceChange,scene,selected,onPlace,onWalk,onRehearse,onExport}:{enabled:boolean;onGuidanceChange:(value:boolean)=>void;scene:Scene;selected:string[];onPlace:()=>void;onWalk:()=>void;onRehearse:()=>void;onExport:()=>void}){
  const commands=useShortcuts();
  const walk=commands.find(command=>command.id==='games-walk');
  const [walkRequested,setWalkRequested]=useState<string|null>(null);
  useEffect(()=>{
    if (!walkRequested) return;
    if(walkRequested !== scene.id) {setWalkRequested(null);return;}
    if(walk) {if(walk.enabled?.()!==false)walk.run();setWalkRequested(null);}
  },[walkRequested,scene.id,walk]);
  const walkReady=scene.discipline==='game' && !walkRequested && walk?.enabled?.()!==false;
  if(!enabled)return null;
  return <section role="region" aria-label="Guided Studio actions" className="max-h-[25dvh] shrink-0 overflow-y-auto border-b px-3 py-2 text-xs space-y-2">
      <StudioWorkspaceControl onChange={onGuidanceChange} />
      <p>{scene.objects.filter(object=>selected.includes(object.id)).length} selected · same scene and saved takes</p>
      <p>Place a measured proxy, select it in Plan or the Outliner, then edit it in the Inspector. Saving uses the same scene; Undo reverses the current session's editor changes.</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={onPlace}>Place</Button>
        <Button size="sm" disabled={!walkReady} aria-describedby="guide-walk-reason" onClick={()=>{onWalk();setWalkRequested(scene.id);}}>Walk</Button>
        <Button size="sm" onClick={onRehearse} aria-describedby="guide-rehearse-reason">Rehearse</Button>
        <Button size="sm" disabled aria-describedby="guide-render-reason">Render</Button>
        <Button size="sm" onClick={onExport}>Export</Button>
      </div>
      <p id="guide-walk-reason">Walk opens Game's existing Blockout walk controls, including from a phone's Outliner. It is unavailable in other disciplines or while already walking; Esc exits.</p>
      <p id="guide-rehearse-reason">Rehearse opens the existing score dock. A playable cue is required for playback; opening it saves nothing and starts no job.</p>
      <p id="guide-render-reason">An admitted render recipe and approved quote are required. No render submission is connected here, and this guide starts no job.</p>
      <p className="text-muted-foreground">Generated assets and proxy boxes do not establish engineering accuracy. Keep dimensions and provenance visible when handing off a frozen revision.</p>
  </section>;
}
