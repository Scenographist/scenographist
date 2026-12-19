import { useCallback, useEffect } from 'react';
import { useShortcut, useShortcuts } from '@/lib/shortcuts';

/** Guided and Advanced are presentation state over the existing editor. No
 * scene, object, selection, take, history or execution identity is created or
 * replaced by a switch (#5). */
export function useStudioGuidanceCommand(guided:boolean,onChange:(value:boolean)=>void,available:boolean){
  const toggle=useCallback(()=>onChange(!guided),[guided,onChange]);
  const enabled=useCallback(()=>available,[available]);
  useShortcut({id:'studio-guidance',key:'shift+g',label:'Studio: toggle Guided / Advanced workspace',run:toggle,enabled});
}

/** Game's walk lives in Advanced Blockout (the games lens registers it). A
 * request waits until that command is registered for the same scene, then
 * runs it once. A separate component, so only it re-renders on registry
 * changes, not the Studio page. */
export function PendingWalk({sceneId,requested,onDone}:{sceneId:string;requested:string|null;onDone:()=>void}){
  const commands=useShortcuts();
  const walk=commands.find(command=>command.id==='games-walk');
  useEffect(()=>{
    if(!requested)return;
    if(requested!==sceneId){onDone();return;}
    if(walk){if(walk.enabled?.()!==false)walk.run();onDone();}
  },[requested,sceneId,walk,onDone]);
  return null;
}
