import { useCallback, useState } from 'react';
import { Link } from 'wouter';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useShortcut } from '@/lib/shortcuts';
import { openNewScene } from '@/components/new-scene/new-scene-sheet';
import { THREE_ROOM_BRIEF } from '@shared/deterministic-breakdown';

export const WORKSPACE_HELP_VERSION='workspace-tools/v1';
export const WORKSPACE_TOOLS=[
  ['Studio','An existing or new scene','Place and edit dimensioned proxy objects; save takes and review links','Manual placement, editing, saving and viewing use 0 credits. Available actions depend on the selected discipline.'],
  ['Draw','A blank canvas or a project photograph','Keyboard/pointer markup; download or save a flattened image','Drawing is free. Generate is separate, requires an available recipe and an approved server quote.'],
  ['Voice','Typed scene brief; microphone optional','Editable text sent into the same New scene flow','Typing works after microphone denial. Manual breakdown is free; hosted assistance is unavailable.'],
  ['Files','An explicitly selected project and your uploads','Project-owned file list and downloads','No model analysis. Storage is measured per project; account-wide limits are not claimed.'],
  ['Tasks','A title and optional owned project','Saved task on Kanban','Free. Sprint creation is unavailable; Scrum explains its prerequisite and returns to Kanban.'],
  ['Apps / Connect','An available connector and its authorized scope','Connection setup and permitted exchanges','Availability depends on configuration and authorization. Opening Apps starts no job; exported files remain one-way unless a live connector explicitly supports an exchange.'],
  ['Settings','The signed-in account, display preferences and a selected project','Account identity, display units and scoped uploaded-file usage','Reading and changing display preferences is free. Metres remain canonical; cached project storage is not an account quota.'],
  ['Render queue','A submitted job','Job status, failure reason and permitted retry/cancel','No job is started by opening Queue. Execution needs its configured capability and approved versioned quote.'],
  ['Review and Export','A saved take or frozen revision','Review link or a one-way handoff package','Link access, expiry and revocation apply. File validation is not receiving-tool interoperability.'],
] as const;
/** The same help in the dialog and at /help. */
export function WorkspaceHelpContent({onLeave}:{onLeave?:()=>void}){
  return <>
        <section className="space-y-2" aria-label="Free sample workflow">
          <h2 className="font-serif text-xl">Plan a three-room exhibition · sample v1</h2>
          <p className="text-sm">Open the sample, choose its project, then Parse explicit dimensions. Review every row and room, Preview and Draft blockout. The boxes are proxies; their supplied sizes are not surveyed geometry.</p>
          <p className="text-sm">In Studio edit an opening and use Experience / Exhibition planning to draw a quiet route. Rehearse visible cues only when a playback score is saved. Save a take before sharing or handing off its frozen revision. Undo uses the existing editor history.</p>
          <Button onClick={()=>{onLeave?.();openNewScene({newProject:{title:'Three-room exhibition',category:'stage-design'},brief:THREE_ROOM_BRIEF});}}>Open free three-room sample</Button>
          <Link href="/guides" className="block underline underline-offset-4" onClick={() => onLeave?.()}>Read the exhibition revision guide</Link>
          <p className="text-xs text-muted-foreground">Synthetic inputs only. Optional photos are references, not extracted measurements. No generation, upload or credits are requested by opening this sample.</p>
        </section>
        <dl className="text-sm space-y-4">{WORKSPACE_TOOLS.map(([name,inputs,outputs,availability])=><div key={name}>
          <dt className="font-semibold">{name}</dt><dd>Inputs: {inputs}. Outputs: {outputs}. {availability}</dd>
        </div>)}</dl>
  </>;
}
export function WorkspaceHelp(){
  const [open,setOpen]=useState(false);
  const show=useCallback(()=>setOpen(true),[]);
  useShortcut({id:'workspace-tool-help',key:'',label:'Help: workspace tools and free three-room sample',run:show});
  // Commands already exposes Help. A duplicate header button widens the
  // mobile layout at enlarged text and breaks touch coordinates on rotation.
  return <>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader><DialogTitle>From a brief to a first editable scene</DialogTitle>
          <DialogDescription>Purpose, inputs, outputs and availability · {WORKSPACE_HELP_VERSION}</DialogDescription></DialogHeader>
        <WorkspaceHelpContent onLeave={()=>setOpen(false)}/>
      </DialogContent>
    </Dialog>
  </>;
}
