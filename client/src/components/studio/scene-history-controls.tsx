import {useCallback} from 'react';
import {Redo2,Undo2} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {useShortcut} from '@/lib/shortcuts';
import {typingIn} from './studio-shortcuts';
interface History {canUndo:boolean;canRedo:boolean;undo:()=>Promise<void>;redo:()=>Promise<void>;/** What Undo would reverse. */undoNote?:string;/** Why Redo is off, when there is a reason to give. */redoNote?:string}
/** One mounted copy owns ⌘Z and ⌘⇧Z; a second set of buttons passes shortcuts={false}.
 * Undo and redo stay on while a save is in progress: they are saved in order after it. */
export function SceneHistoryControls({history,shortcuts=true,icons=false}:{history:History;shortcuts?:boolean;icons?:boolean}){
 const undo=useCallback(()=>void history.undo(),[history.undo]),redo=useCallback(()=>void history.redo(),[history.redo]);
 const size=icons?'h-11 w-11 px-0':undefined;
 return <span role="group" aria-label="Scene history" className={icons?'inline-flex shrink-0':undefined} title={`${history.redoNote?`${history.redoNote} `:''}Object edits in this session only; up to 20 steps / 8 MiB serialized snapshots. Reload, take changes or another revision clear history. Text fields retain native text undo.`}>
  {shortcuts && <HistoryShortcuts canUndo={history.canUndo} canRedo={history.canRedo} undo={undo} redo={redo}/>}
  <Button size="sm" variant="ghost" className={size} disabled={!history.canUndo} onClick={undo} aria-label="Undo scene edit" title={history.undoNote}>{icons?<Undo2 className="h-4 w-4" aria-hidden/>:'Undo'}</Button>
  <Button size="sm" variant="ghost" className={size} disabled={!history.canRedo} onClick={redo} aria-label="Redo scene edit" title={history.redoNote}>{icons?<Redo2 className="h-4 w-4" aria-hidden/>:'Redo'}</Button>
 </span>;
}
/** New scene and its sketch board cover the scene: a key pressed there must not change what nobody sees. */
const covered=()=>!!document.querySelector('[data-new-scene][data-state="open"]');
function HistoryShortcuts({canUndo,canRedo,undo,redo}:{canUndo:boolean;canRedo:boolean;undo:()=>void;redo:()=>void}){
 const undoEnabled=useCallback(()=>canUndo && !typingIn(document.activeElement) && !covered(),[canUndo]);
 const redoEnabled=useCallback(()=>canRedo && !typingIn(document.activeElement) && !covered(),[canRedo]);
 useShortcut({id:'studio-undo-edit',key:'mod+z',label:'Studio: undo scene object edit',run:undo,enabled:undoEnabled,reserved:true});
 useShortcut({id:'studio-redo-edit',key:'mod+shift+z',label:'Studio: redo scene object edit',run:redo,enabled:redoEnabled,reserved:true});
 return null;
}
