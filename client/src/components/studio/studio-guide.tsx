import { useCallback } from 'react';
import { useShortcut } from '@/lib/shortcuts';

/** Guided and Advanced are presentation state over the existing editor. No
 * scene, object, selection, take, history or execution identity is created or
 * replaced by a switch (#5). */
export function useStudioGuidanceCommand(guided:boolean,onChange:(value:boolean)=>void,available:boolean){
  const toggle=useCallback(()=>onChange(!guided),[guided,onChange]);
  const enabled=useCallback(()=>available,[available]);
  useShortcut({id:'studio-guidance',key:'shift+g',label:`Studio: switch to the ${guided?'full workspace':'simple Studio'}`,run:toggle,enabled});
}
