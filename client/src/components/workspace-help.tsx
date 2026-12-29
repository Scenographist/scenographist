import { useCallback, useState } from 'react';
import { Link } from 'wouter';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useShortcut } from '@/lib/shortcuts';
import { openNewScene } from '@/components/new-scene/new-scene-sheet';
import { SAMPLE } from '@/components/new-scene/creation-panel';
import { FREE_SAMPLES } from '@shared/scene-creation';
import { THREE_ROOM_BRIEF } from '@shared/deterministic-breakdown';

export const WORKSPACE_HELP_VERSION='workspace-tools/v4';
export const WORKSPACE_TOOLS=[
  ['Studio','An existing or new scene','Place and edit dimensioned proxy objects; save takes and review links','Manual placement, editing, saving and viewing use 0 credits. Available actions depend on the selected discipline.'],
  ['New scene','What you know: a project, the kind of scene, a room size, a brief, a template. The rest can stay empty','A blank scene, the free sample, or a parts list you check before it becomes a scene','Start blank, the free sample, rows by hand and listed sizes use 0 credits and no AI. An empty size takes the project\'s venue size, else 24 × 18 × 12 m.'],
  ['New scene: Voice and Draw','A brief you type or speak, and a sketch you draw on the board','Editable text in the brief, and the sketch as one of its reference images','Speaking and sketching are free and create nothing by themselves. What was heard waits beside the brief until you add it. A sketch can be named in words, and changed while the form is open. Typing works when the microphone is refused. No model reads a reference image at present.'],
  ['Mark up a photo','A project photograph, opened from Files','Keyboard/pointer markup; download or save a flattened image','Drawing is free. Generate is separate, requires an available recipe and an approved server quote.'],
  ['Files','An explicitly selected project and your uploads','Project-owned file list and downloads','No model analysis. Storage is measured per project; account-wide limits are not claimed.'],
  ['Tasks','A title and optional owned project','Saved task on Kanban','Free. Sprint creation is unavailable; Scrum explains its prerequisite and returns to Kanban.'],
  ['Apps / Connect','An available connector and its authorized scope','Connection setup and permitted exchanges','Availability depends on configuration and authorization. Opening Apps starts no job; exported files remain one-way unless a live connector explicitly supports an exchange.'],
  ['Settings','The signed-in account, display preferences and a selected project','Account identity, display units and scoped uploaded-file usage','Reading and changing display preferences is free. Metres remain canonical; cached project storage is not an account quota.'],
  ['Render queue','A submitted job','Job status, failure reason and permitted retry/cancel','No job is started by opening Queue. Execution needs its configured capability and approved versioned quote.'],
  ['Review and Export','A saved take or frozen revision','Review link or a one-way handoff package','Link access, expiry and revocation apply. File validation is not receiving-tool interoperability.'],
] as const;
/** The first of the exhibition chapters; the page leads to the others. */
export const EXHIBITION_GUIDE='/knowledge/exhibition/visitor-reveal';
/** The two scenes Help can start; search at /help finds them by these names too. */
export const FREE_SAMPLE_START={name:'Open the free sample',about:`${FREE_SAMPLES[SAMPLE].label}: ${FREE_SAMPLES[SAMPLE].summary}. Free.`,open:()=>openNewScene({start:SAMPLE})};
export const THREE_ROOM_START={name:'Open the three-room recipe',about:'Written rooms with their sizes, to read and check before you open them as a scene. Free.',open:()=>openNewScene({newProject:{title:'Three-room exhibition',category:'stage-design'},brief:THREE_ROOM_BRIEF})};
/** The same help in the dialog and at /help. */
export function WorkspaceHelpContent({onLeave}:{onLeave?:()=>void}){
  return <>
        <section className="space-y-2" aria-label="Free sample workflow">
          <h2 className="font-serif text-xl">{FREE_SAMPLES[SAMPLE].label} · free sample</h2>
          <p className="text-sm">New scene opens with the sample's button ready. Choose the project, then press Open the free sample. The scene is your own copy: {FREE_SAMPLES[SAMPLE].summary}, with a measured opening between each pair of rooms. Its sizes are authored for the sample, not surveyed.</p>
          <p className="text-sm">In Studio widen Opening B to 2.20 m, then undo it. Rehearse plays the sample's three silent light cues. Experience / Exhibition planning holds its route. Save a take before sharing or handing off its frozen revision.</p>
          <Button onClick={()=>{onLeave?.();FREE_SAMPLE_START.open();}}>{FREE_SAMPLE_START.name}</Button>
          <Link href={EXHIBITION_GUIDE} className="block underline underline-offset-4" onClick={() => onLeave?.()}>Read the exhibition revision guide</Link>
          <p className="text-xs text-muted-foreground">Synthetic inputs only. No generation, upload or credits are requested by opening this sample.</p>
        </section>
        <section className="space-y-2" aria-label="Three-room recipe">
          <h2 className="font-serif text-xl">Three-room recipe · explicit dimensions</h2>
          <p className="text-sm">Open the recipe, choose its project, press Review brief, then Read the listed sizes. Check every part and size, then press Open the scene. The boxes are proxies; their supplied sizes are not surveyed geometry. Optional photos are references, not extracted measurements. Free · 0 credits.</p>
          <Button variant="outline" onClick={()=>{onLeave?.();THREE_ROOM_START.open();}}>{THREE_ROOM_START.name}</Button>
        </section>
        <dl className="text-sm space-y-4">{WORKSPACE_TOOLS.map(([name,inputs,outputs,availability])=><div key={name}>
          <dt className="font-semibold">{name}</dt><dd>Inputs: {inputs}. Outputs: {outputs}. {availability}</dd>
        </div>)}</dl>
  </>;
}
export function WorkspaceHelp(){
  const [open,setOpen]=useState(false);
  const show=useCallback(()=>setOpen(true),[]);
  useShortcut({id:'workspace-tool-help',key:'',label:'Help: workspace tools and free sample',run:show});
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
