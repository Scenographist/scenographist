import {useCallback} from 'react';
import {Button} from '@/components/ui/button';
import {useShortcut} from '@/lib/shortcuts';
import {typingIn} from './studio-shortcuts';
interface History {pending:boolean;canUndo:boolean;canRedo:boolean;undo:()=>Promise<void>;redo:()=>Promise<void>}
export function SceneHistoryControls({history}:{history:History}){
 const undo=useCallback(()=>void history.undo(),[history.undo]),redo=useCallback(()=>void history.redo(),[history.redo]);
 const undoEnabled=useCallback(()=>history.canUndo && !history.pending && !typingIn(document.activeElement),[history.canUndo,history.pending]);
 const redoEnabled=useCallback(()=>history.canRedo && !history.pending && !typingIn(document.activeElement),[history.canRedo,history.pending]);
 useShortcut({id:'studio-undo-edit',key:'mod+z',label:'Studio: undo scene object edit',run:undo,enabled:undoEnabled});
 useShortcut({id:'studio-redo-edit',key:'mod+shift+z',label:'Studio: redo scene object edit',run:redo,enabled:redoEnabled});
 return <span role="group" aria-label="Scene history" title="Object edits in this session only; up to 20 steps / 8 MiB serialized snapshots. Reload, take changes or another revision clear history. Text fields retain native text undo.">
  <Button size="sm" variant="ghost" disabled={history.pending || !history.canUndo} onClick={undo} aria-label="Undo scene edit">Undo</Button>
  <Button size="sm" variant="ghost" disabled={history.pending || !history.canRedo} onClick={redo} aria-label="Redo scene edit">Redo</Button>
 </span>;
}
