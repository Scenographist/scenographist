import { useCallback, useId, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { apiRequest } from "@/lib/queryClient";
import { useShortcut } from "@/lib/shortcuts";
import { formatLength } from "@/lib/units";
import type { Scene } from "@shared/scene";
import type { SpatialQuantity } from "@shared/spatial-intent";
import type { WorkspaceAction } from "@shared/workspace-edit";
import type { WorkspaceHelp } from "@shared/workspace-repairs";

type Approval = { id: string; digest: string; quotedCredits: 0 };
type Preview =
  | ({ state: "ready"; before: number; after: number; revision: number; evidence: SpatialQuantity } & Approval)
  | { state: "clarify"; reason: string }
  | { state: "blocked"; violations: { message: string }[]; help?: WorkspaceHelp | null };

/** Why nothing is offered, in the designer's terms. */
function noAlternative(help: Exclude<WorkspaceHelp, { state: "alternatives" }>): string {
  switch (help.state) {
    case "conflict": return `Inside the scene boundary, no value here can meet: ${help.requirements.join("; ")}.`;
    case "no-room": return "This object does not fit inside the scene boundary at any value here.";
    case "keep-current": return `The current ${formatLength(help.current, undefined, 3)} is the closest value that passes.`;
    case "other-checks": return `The closest values that meet your requirements fail another check: ${help.messages.join("; ")}.`;
    case "locked": return "It is locked. Unlock it before changing it.";
    case "unknown": return `Some requirements can't be measured${help.requirements.length ? `: ${help.requirements.join("; ")}` : ""}. Fix them first.`;
    case "inconclusive": return "No checked alternative was found. One may still exist.";
  }
}

export function WorkspaceEditDialog({ scene }: { scene: Scene }) {
  const client = useQueryClient();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState("");
  const [operation, setOperation] = useState<"width" | "x" | "left" | "right">("width");
  const [reference, setReference] = useState("");
  const [observer, setObserver] = useState<"facing-positive-z" | "facing-negative-z" | null>(null);
  const [text, setText] = useState("");
  const [locale, setLocale] = useState<SpatialQuantity["locale"]>("en");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [receipt, setReceipt] = useState<Approval | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const input = useId();
  const base = `/api/scenes/${scene.id}/workspace-edit`;
  const relative = operation === "left" || operation === "right";

  const openFromPalette = useCallback(() => trigger.current?.click(), []);
  useShortcut({ id: "studio-workspace-edit", label: "Preview a spatial edit", key: "", run: openFromPalette });
  const resetPreview = () => { setPreview(null); setError(""); setStatus(""); };
  async function prepare(alternative?: WorkspaceAction) {
    if (alternative) setText(alternative.quantity.text);
    const quantity: SpatialQuantity = { text, locale, evidence: "designer-supplied" };
    const action: WorkspaceAction = alternative ? alternative : operation === "width"
      ? { kind: "resize", axis: "width", mode: "delta", target, quantity }
      : operation === "x" ? { kind: "position", axis: "x", target, quantity }
        : { kind: "relative", target, reference, observer, direction: operation, quantity };
    setPending(true);
    resetPreview();
    try {
      setPreview(await (await apiRequest("POST", `${base}/preview`, { action, baseRevision: scene.revision })).json());
    } catch {
      setError("Preview unavailable. Your values are kept. Recheck the scene and try again.");
      void client.invalidateQueries({ queryKey: ["/api/scenes", scene.id] });
    } finally {
      setPending(false);
    }
  }
  async function decide(action: "apply" | "cancel" | "undo", approval: Approval) {
    const { id, digest, quotedCredits } = approval;
    setError("");
    setPending(true);
    try {
      await apiRequest("POST", `${base}/${action}`, { id, digest, quotedCredits });
      if (action === "apply") {
        setReceipt({ id, digest, quotedCredits });
        setStatus("Edit saved.");
      } else if (action === "undo") {
        setReceipt(null);
        setStatus("Edit undone.");
      } else setStatus("Preview discarded.");
      setPreview(null);
      void client.invalidateQueries({ queryKey: ["/api/scenes", scene.id] });
    } catch {
      setError(action === "undo" ? "Undo is unavailable. Review the current object before editing it."
        : "This decision could not be confirmed. Retry it or recheck the current scene.");
      void client.invalidateQueries({ queryKey: ["/api/scenes", scene.id] });
    } finally {
      setPending(false);
    }
  }

  const selectClass = "h-11 sm:h-9 w-full rounded-md border border-input bg-background px-2 text-foreground focus-visible:outline-ring";
  const objects = scene.objects.map(object => <option key={object.id} value={object.id}>{object.name}</option>);
  return (
    <Dialog open={open} onOpenChange={next => { if (!pending) setOpen(next); }}>
      <Button ref={trigger} variant="outline" type="button" size="sm" onClick={() => setOpen(true)}>Manual preview</Button>
      <DialogContent
        className="max-h-[90dvh] max-w-lg overflow-y-auto [&_button]:min-h-11 sm:[&_button]:min-h-0 [&>button:last-child]:min-w-11 sm:[&>button:last-child]:min-w-0 [&>button:last-child]:right-1 [&>button:last-child]:top-1"
        onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus(); }}
      >
        <DialogHeader>
          <DialogTitle>Preview a spatial edit</DialogTitle>
          <DialogDescription>Enter a dimension you know. Review the change before applying it. No credits are used.</DialogDescription>
        </DialogHeader>
        <form onSubmit={e => { e.preventDefault(); void prepare(); }} className="space-y-3">
          <fieldset disabled={pending} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="space-y-1 text-sm">Object<select className={selectClass} value={target}
              onChange={e => { setTarget(e.target.value); resetPreview(); }} required><option value="">Choose object</option>{objects}</select></label>
            <label className="space-y-1 text-sm">Edit<select className={selectClass} value={operation}
              onChange={e => { setOperation(e.target.value as typeof operation); resetPreview(); }}>
              <option value="width">Change width by</option><option value="x">Set world X to</option>
              <option value="left">Move left of</option><option value="right">Move right of</option>
            </select></label>
            {relative && <>
              <label className="space-y-1 text-sm">Reference object<select className={selectClass} value={reference}
                onChange={e => { setReference(e.target.value); resetPreview(); }} required><option value="">Choose object</option>{objects}</select></label>
              <label className="space-y-1 text-sm">Observer<select className={selectClass} value={observer ?? ""}
                onChange={e => { setObserver(e.target.value ? e.target.value as typeof observer : null); resetPreview(); }}>
                <option value="">Choose whose direction</option><option value="facing-positive-z">Performer, facing the audience (+Z)</option>
                <option value="facing-negative-z">Audience, facing the stage (−Z)</option>
              </select></label>
            </>}
            <label htmlFor={input} className="space-y-1 text-sm">Quantity with units
              <Input id={input} className="h-11 sm:h-9" value={text} dir="auto" placeholder="20 cm" required maxLength={140}
                onChange={e => { setText(e.target.value); resetPreview(); }} />
            </label>
            <label className="space-y-1 text-sm">Number notation<select className={selectClass} value={locale}
              onChange={e => { setLocale(e.target.value as typeof locale); resetPreview(); }}>
              <option value="en">English</option><option value="fr">French</option>
              <option value="tr">Turkish</option><option value="ar">Arabic</option>
            </select></label>
          </fieldset>
          <Button type="submit" variant="outline" disabled={pending}>Preview change</Button>
        </form>
        {preview?.state === "ready" && (
          <section aria-label="Previewed edit" className="space-y-2 border p-3">
            <p><bdi>{preview.evidence.text}</bdi> · {formatLength(preview.before, undefined, 3)} → {formatLength(preview.after, undefined, 3)}</p>
            <p className="text-muted-foreground">{preview.evidence.evidence === "checked-alternative" ? "Checked alternative you chose" : "Designer-supplied"} · revision {preview.revision} · 0 credits</p>
            {preview.revision !== scene.revision && <p role="status">The scene changed. Preview again.</p>}
            <div className="flex flex-wrap gap-2">
              <Button disabled={pending || preview.revision !== scene.revision} onClick={() => void decide("apply", preview)}>Apply once</Button>
              <Button variant="outline" disabled={pending} onClick={() => void decide("cancel", preview)}>Discard preview</Button>
            </div>
          </section>
        )}
        {preview?.state === "clarify" && <p role="status">{preview.reason}</p>}
        {preview?.state === "blocked" && <>
          <ul aria-label="Conflicting requirements" className="list-inside list-disc text-destructive">
            {preview.violations.map((item, index) => <li key={index}>{item.message}</li>)}
          </ul>
          {preview.help?.state === "alternatives" ? (
            <section aria-label="Checked alternatives" className="space-y-2 border p-3">
              <p>You asked for {formatLength(preview.help.requested, undefined, 3)}. The closest values that pass every check:</p>
              <div className="flex flex-wrap gap-2">
                {preview.help.alternatives.map(item => (
                  <Button key={item.after} variant="outline" disabled={pending} onClick={() => void prepare(item.action)}>
                    Preview {formatLength(item.after, undefined, 3)}
                  </Button>
                ))}
              </div>
            </section>
          ) : preview.help && <p role="status">{noAlternative(preview.help)}</p>}
        </>}
        {error && <p role="alert">{error}</p>}
        {status && <p role="status">{status}</p>}
        {receipt && <Button variant="outline" disabled={pending} onClick={() => void decide("undo", receipt)}>Undo last applied edit</Button>}
      </DialogContent>
    </Dialog>
  );
}
