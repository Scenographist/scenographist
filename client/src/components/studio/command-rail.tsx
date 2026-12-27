/**
 * Command rail (#11): one input line at the bottom of the viewport that
 * expands upward into a proposal card. Not a chat: no avatars or bubbles.
 * "@" picks a scene object, "/" lists the command palette's actions from the
 * shortcut registry. Checked rows draw a ghost of their change in the viewport.
 */
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import * as THREE from "three";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { outcomeUnknown, refusalDetails, serverReason } from "@/lib/request-reason";
import { changedPrices, runOutcome, type NotStarted, type ShownPrice } from "@/lib/run-outcome";
import { registerShortcut, useShortcuts } from "@/lib/shortcuts";
import { formatLength } from "@/lib/units";
import { useCapability } from "@/hooks/use-assistance-availability";
import { Button } from "@/components/ui/button";
import { CostLine } from "@/components/ui/cost-line";
import { objectBox, type Scene, type SceneOp } from "@shared/scene";
import type { ViewportExtras } from "./viewport";
import { WorkspaceEditDialog } from "./workspace-edit-dialog";

export interface RailChange {
  field: string;
  before: number | string | null;
  after: number | string | null;
  unit: "m" | "°" | null;
}
export interface RailCall {
  tool: string;
  input: Record<string, unknown>;
}
interface Base {
  index: number;
  call: RailCall;
  tool: string;
  objectId: string;
  objectName: string;
}
export type RailRow =
  | (Base & { kind: "operation"; op: SceneOp | null; changes: RailChange[]; credits: number; free: boolean; provider?: string })
  | (Base & { kind: "blocked"; reason: string; violation: { code: string } | null })
  | { kind: "choice"; phrase: string; candidates: { id: string; name: string }[] };
export interface Proposal {
  revision: number;
  rows: RailRow[];
  discarded: number;
}
/** The request that produced a proposal; Apply sends this instruction, not newer text. */
interface ProposeBody {
  instruction: string;
  mentions: string[];
}
export interface Applied {
  command: { id: string };
  summary: string;
  /** Null when the server is answering a retry whose take was never saved. */
  takeId: string | null;
  takeName: string | null;
  /** Paid rows that did not start, by their place in the calls sent. */
  notStarted?: (NotStarted & { index: number })[];
  /** The revision to apply those from. */
  restRevision?: number | null;
}
/** Sent with Apply: a retry of the same selection reuses the id, so it applies once (#552). */
interface ApplyBody {
  instruction: string;
  calls: RailCall[];
  guard: { operationId: string; baseRevision: number };
  /** The price shown for each paid call, in order. */
  prices?: ShownPrice[];
}

const value = (c: RailChange, v: RailChange["before"]) =>
  v === null ? "none" : typeof v === "number" ? (c.unit === "°" ? `${v.toFixed(0)}°` : formatLength(v)) : v;
export function changeText(c: RailChange) {
  if (c.field === "added") return `added ${c.after}`;
  if (c.field === "removed") return "removed";
  return `${c.field} ${value(c, c.before)} → ${value(c, c.after)}`;
}

/** Ghost boxes for checked rows: the new box, or an outline of the object. */
export function railExtras(scene: Scene, rows: RailRow[]): ViewportExtras | undefined {
  const ghosts = rows.filter((r): r is Extract<RailRow, { kind: "operation" }> => r.kind === "operation");
  if (!ghosts.length) return undefined;
  return ({ world }) => {
    const added: THREE.Object3D[] = [];
    for (const row of ghosts) {
      const object = scene.objects.find((o) => o.id === row.objectId);
      const op = row.op;
      let target = object ? { ...object } : null;
      if (op?.type === "move" && target) target = { ...target, position: op.position };
      if (op?.type === "resize" && target) target = { ...target, size: op.size };
      if (op?.type === "rotate" && target) target = { ...target, rotation: op.rotation };
      if (op?.type === "add") target = { ...op.object, provenance: "exact" };
      if (!target) continue;
      const colour = op?.type === "remove" ? 0xe5484d : op === null || op.type === "set material" ? 0xf5d90a : 0x88e9bd;
      const box = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(target.size.width, target.size.height, target.size.depth)),
        new THREE.LineDashedMaterial({ color: colour, dashSize: 0.2, gapSize: 0.1, transparent: true, opacity: 0.9 }),
      );
      box.computeLineDistances();
      box.position.set(target.position.x, target.position.y, target.position.z);
      box.rotation.set(
        ...([target.rotation.x, target.rotation.y, target.rotation.z].map((v) => THREE.MathUtils.degToRad(v)) as [
          number,
          number,
          number,
        ]),
      );
      box.userData.ghost = row.objectId;
      world.add(box);
      added.push(box);
    }
    return () => added.forEach((m) => world.remove(m));
  };
}

/** Text after the last "@" when the caret is still inside that mention. */
const mentionQuery = (text: string) => /(?:^|\s)@([^\s@]*)$/.exec(text)?.[1] ?? null;

export interface CommandRailHandle {
  focus: () => void;
}
interface Props {
  scene: Scene;
  /** The checked rows' ghosts, for the viewport. */
  onGhosts: (extras: ViewportExtras | undefined) => void;
  onApplied: (applied: Applied) => void;
}

/** The Studio page stays open from one scene to the next. The rail does not: a
 * request, a proposal and its Retry belong to the scene they were made for. */
export const CommandRail = forwardRef<CommandRailHandle, Props>(function CommandRail(props, ref) {
  return <SceneRail key={props.scene.id} ref={ref} {...props} />;
});

const SceneRail = forwardRef<CommandRailHandle, Props>(function SceneRail(
  { scene, onGhosts, onApplied },
  ref,
) {
  const input = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => ({ focus: () => input.current?.focus() }), []);
  const [text, setText] = useState(""),
    [mentions, setMentions] = useState<{ id: string; name: string }[]>([]),
    [proposal, setProposal] = useState<(Proposal & { request: ProposeBody }) | null>(null),
    [checked, setChecked] = useState<Set<number>>(new Set()),
    [error, setError] = useState<string | null>(null),
    [failed, setFailed] = useState<ProposeBody | null>(null),
    // An Apply without a known result. Until it has one, only that same request can be sent again.
    [unresolved, setUnresolved] = useState(false),
    [active, setActive] = useState(0),
    [pickerClosed, setPickerClosed] = useState(false),
    [focused, setFocused] = useState(false);
  const client = useQueryClient();
  const actions = useShortcuts();
  // Said before anyone types (#1143). Only a hint: the server still decides on Send.
  const written = useCapability("analysis.commands");
  const unavailable = written && written.state !== "available" ? written.message : null;
  const field = useRef(text);
  field.current = text;
  // Each propose gets a number; a response for an older number (cancelled with
  // Esc, or overtaken) is ignored.
  const latest = useRef(0);
  const attempt = useRef<{ key: string; operationId: string; typed: string }>();
  // Requests outlive the rail: an answer for a scene left behind changes nothing here.
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => { left.current = true; };
  }, []);

  const ghosts = (p: Proposal | null, set: Set<number>) =>
    onGhosts(p ? railExtras(scene, p.rows.filter((r) => r.kind === "operation" && set.has(r.index))) : undefined);
  const reset = () => {
    latest.current++;
    setProposal(null);
    setChecked(new Set());
    setError(null);
    setFailed(null);
    setUnresolved(false);
    onGhosts(undefined);
  };

  const propose = useMutation({
    mutationFn: async ({ body }: { body: ProposeBody; seq: number }) =>
      (await (await apiRequest("POST", `/api/scenes/${scene.id}/commands/propose`, body)).json()) as Proposal,
    onSuccess: (p, { body, seq }) => {
      if (left.current || seq !== latest.current) return;
      setProposal({ ...p, request: body });
      setError(null);
      setFailed(null);
      const free = new Set(p.rows.flatMap((r) => (r.kind === "operation" ? [r.index] : [])));
      setChecked(free);
      ghosts(p, free);
    },
    onError: (e: Error, { body, seq }) => {
      if (left.current || seq !== latest.current) return;
      setError(serverReason(e.message));
      setFailed(body);
    },
  });
  const planning = propose.isPending && propose.variables?.seq === latest.current;
  const apply = useMutation({
    mutationFn: async ({ body }: { body: ApplyBody; typed: string; card: NonNullable<typeof proposal>; sent: Extract<RailRow, { kind: "operation" }>[] }) =>
      (await (await apiRequest("POST", `/api/scenes/${scene.id}/commands/apply`, body)).json()) as Applied,
    onSuccess: (applied, { typed, sent }) => {
      if (!left.current && applied.notStarted?.length && proposal) {
        attempt.current = undefined;
        setUnresolved(false);
        onApplied(applied);
        // Only what surely did not start can be applied again, as a new command.
        const rest = applied.notStarted.filter((n) => !n.unknown).map((n) => sent[n.index]);
        const card = { ...proposal, rows: rest, discarded: 0, revision: applied.restRevision ?? proposal.revision };
        const kept = new Set(rest.map((r) => r.index));
        setProposal(rest.length ? card : null);
        setChecked(kept);
        ghosts(card, kept);
        setError(runOutcome({
          started: sent.filter((_, i) => !applied.notStarted!.some((n) => n.index === i)).map((r) => r.objectName),
          notStarted: applied.notStarted,
        }));
      } else if (!left.current) {
        attempt.current = undefined;
        onApplied(applied);
        reset();
        // What was typed while this was saving is the next command: keep it.
        if (field.current === typed) {
          setText("");
          setMentions([]);
        }
      }
      void client.invalidateQueries({
        predicate: (q) => typeof q.queryKey[0] === "string" && q.queryKey[0].startsWith(`/api/scenes`),
      });
    },
    onError: (e: Error, { sent, body, card }) => {
      if (left.current) return;
      const unknown = outcomeUnknown(e);
      if (unknown || refusalDetails(e)?.reason === "in_progress") {
        // The card goes back to what was sent, so that applying again is that request.
        const kept = new Set(sent.map((r) => r.index));
        setProposal(card);
        setChecked(kept);
        ghosts(card, kept);
        setUnresolved(true);
        return setError(!unknown ? serverReason(e.message) : `${serverReason(e.message)} Apply again to see what ${body.prices ? "started. Nothing is started or paid" : "was applied. Nothing is applied"} twice.`);
      }
      setUnresolved(false);
      const prices = changedPrices(e);
      if (prices && proposal) {
        // The new price stands in the card, and applying again confirms it.
        const paid = sent.filter((r) => !r.free);
        setProposal({ ...proposal, rows: proposal.rows.map((r) => (r.kind === "operation" && paid.includes(r) ? { ...r, ...prices[paid.indexOf(r)] } : r)) });
      }
      // Only a stale preview names the revision the scene is at now. Any other
      // 409 is a refusal with its own reason, such as resizing a CAD part.
      if (!/^409:.*"revision":\d/.test(e.message)) return setError(serverReason(e.message));
      // The scene moved on. Retry sends the request again for a fresh preview.
      setError("The scene changed since this preview. Nothing was applied");
      setFailed(proposal?.request ?? null);
    },
  });

  const send = (body: ProposeBody) => {
    // One request at a time: a second submit while planning or applying is ignored.
    if (planning || apply.isPending) return;
    if (unresolved) return setError("The last Apply has no answer yet. Apply again to see its result, or discard it first.");
    setError(null);
    propose.mutate({ body, seq: ++latest.current });
  };
  const run = (extra: string[] = []) => {
    const instructionText = text.trim();
    if (!instructionText) return;
    send({
      instruction: instructionText,
      mentions: Array.from(new Set([...mentions.filter((m) => instructionText.includes(`@${m.name}`)).map((m) => m.id), ...extra])),
    });
  };
  const cancel = () => {
    latest.current++;
    propose.reset();
  };

  const at = mentionQuery(text);
  const picker =
    at !== null && !pickerClosed
      ? scene.objects.filter((o) => o.name.toLowerCase().includes(at.toLowerCase())).slice(0, 8)
      : [];
  const slash =
    text.startsWith("/") && !pickerClosed
      ? actions.filter((a) => a.label.toLowerCase().includes(text.slice(1).toLowerCase())).slice(0, 8)
      : [];
  const options = picker.length ? picker.length : slash.length;
  const activeIndex = Math.min(active, Math.max(0, options - 1));
  const pickObject = (o: { id: string; name: string }) => {
    setText(text.replace(/@([^\s@]*)$/, `@${o.name} `));
    setMentions((m) => [...m.filter((x) => x.id !== o.id), { id: o.id, name: o.name }]);
    setActive(0);
    input.current?.focus();
  };
  const runAction = (a: (typeof actions)[number]) => {
    setText("");
    setActive(0);
    a.run();
  };
  const rows = proposal?.rows ?? [];
  const operations = rows.filter((r): r is Extract<RailRow, { kind: "operation" }> => r.kind === "operation");
  const selected = operations.filter((r) => checked.has(r.index));
  const choice = rows.find((r): r is Extract<RailRow, { kind: "choice" }> => r.kind === "choice");
  const total = selected.reduce((s, r) => s + r.credits, 0);
  const canApply = !!proposal && !!selected.length && !apply.isPending && !(!!choice && !operations.length);
  const applySelected = () => {
    if (!proposal || !canApply) return;
    const body = { instruction: proposal.request.instruction, calls: selected.map((r) => r.call) };
    const key = JSON.stringify([proposal.revision, body]);
    if (attempt.current?.key !== key) attempt.current = { key, operationId: crypto.randomUUID(), typed: text };
    const prices = selected.filter((r) => !r.free).map((r) => ({ credits: r.credits, provider: r.provider ?? "unknown" }));
    apply.mutate({
      typed: attempt.current.typed,
      card: proposal,
      sent: selected,
      body: {
        ...body,
        guard: { operationId: attempt.current.operationId, baseRevision: proposal.revision },
        ...(prices.length ? { prices } : {}),
      },
    });
  };
  const applyRef = useRef(applySelected);
  applyRef.current = applySelected;
  // A palette entry while a card is open. ⌘/Ctrl+Enter is taken globally by
  // the New scene sheet, so the rail handles it on its own keydown (below).
  useEffect(() => {
    if (!proposal) return;
    return registerShortcut({
      id: "command-rail-apply",
      label: `Command rail: apply selected (${selected.length})`,
      key: "",
      run: () => applyRef.current(),
      enabled: () => canApply,
    });
  }, [!!proposal, selected.length, canApply]);

  return (
    <div
      className="absolute inset-x-3 bottom-3 z-10 flex flex-col gap-1 font-mono text-xs"
      data-testid="command-rail"
      onKeyDown={(e) => {
        if (!e.currentTarget.contains(e.target as Node)) return;
        // ⌘/Ctrl+Enter applies the checked rows while a card is open.
        if (proposal && (e.metaKey || e.ctrlKey) && e.key === "Enter") {
          e.preventDefault();
          applySelected();
        }
      }}
    >
      {proposal && (
        <section aria-label="Proposed operations" className="border bg-background/95 shadow-sm">
          {failed && (
            <p className="px-2 pt-2 text-muted-foreground">Previous proposal · kept for “{proposal.request.instruction}”</p>
          )}
          <ul className="divide-y">
            {rows.map((row, i) =>
              row.kind === "choice" ? (
                <li key={`choice-${i}`} className="p-2 space-y-1">
                  <p>“{row.phrase}” matches more than one object. Choose one:</p>
                  <div className="flex gap-2 flex-wrap">
                    {row.candidates.map((c) => (
                      <Button key={c.id} size="sm" variant="outline" disabled={planning} onClick={() => run([c.id])}>
                        {c.name}
                      </Button>
                    ))}
                  </div>
                </li>
              ) : (
                <li
                  key={row.index}
                  className={`flex items-center gap-2 p-2 ${row.kind === "blocked" ? "opacity-60" : ""}`}
                  data-row-kind={row.kind}
                >
                  <input
                    type="checkbox"
                    aria-label={`${row.tool} ${row.objectName}`}
                    disabled={row.kind === "blocked" || unresolved}
                    checked={row.kind === "operation" && checked.has(row.index)}
                    onChange={(e) => {
                      const next = new Set(checked);
                      if (e.target.checked) next.add(row.index);
                      else next.delete(row.index);
                      setChecked(next);
                      ghosts(proposal, next);
                    }}
                  />
                  <span className="flex-1">
                    <span className="font-semibold">{row.tool}</span> {row.objectName}
                    {row.kind === "operation"
                      ? row.changes.map((c, j) => <span key={j}> · {changeText(c)}</span>)
                      : <span className="block text-destructive">{row.reason}</span>}
                  </span>
                  {row.kind === "operation" && (
                    <span className={row.free ? "text-muted-foreground" : ""}>
                      {row.free ? "free" : `${row.credits} credits${row.provider ? ` · ${row.provider}` : ""}`}
                    </span>
                  )}
                </li>
              ),
            )}
            {!rows.length && <li className="p-2 text-muted-foreground">No operations proposed.</li>}
          </ul>
          {proposal.discarded > 0 && (
            <p className="px-2 text-muted-foreground">{proposal.discarded} call(s) did not match a tool and were dropped.</p>
          )}
          {operations.length > 0 && (
            <p className="px-2 pt-2 text-muted-foreground">
              {selected.length} of {operations.length} selected · free rows are local edits; credits are charged only for
              regeneration
            </p>
          )}
          {selected.length > 0 && (
            <p className="px-2 text-muted-foreground" data-testid="ghost-legend">
              Dashed outlines in the viewport are proposed, not applied.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2 p-2 border-t">
            <CostLine amount={total} unit="credits" state="known" />
            <Button size="sm" className="ml-auto" disabled={!canApply} onClick={applySelected} aria-keyshortcuts="Control+Enter Meta+Enter">
              <span>Apply selected</span> · {selected.length}
              <kbd className="ml-1 opacity-70">⌘⏎</kbd>
            </Button>
            <Button size="sm" variant="ghost" onClick={() => {
              reset();
              if (unresolved) setError("The last Apply may have been carried out. Look at the scene and its jobs before you ask for it again.");
            }}>
              Discard
            </Button>
          </div>
        </section>
      )}
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 bg-background/95 border border-destructive p-2 text-destructive">
          <span className="flex-1">
            {error}
            {failed ? ` · your text is kept${proposal ? " and the previous proposal is still above" : ""}.` : ""}
          </span>
          {failed && (
            <Button size="sm" variant="outline" disabled={planning} onClick={() => send(failed)}>
              Retry
            </Button>
          )}
        </div>
      )}
      {(picker.length > 0 || slash.length > 0) && (
        <ul
          role="listbox"
          id="command-rail-options"
          aria-label={picker.length ? "Scene objects" : "Actions"}
          className="border bg-background/95"
        >
          {picker.map((o, i) => (
            <li key={o.id} role="presentation">
              <button
                id={`command-rail-option-${i}`}
                role="option"
                aria-selected={i === activeIndex}
                className={`w-full text-left p-2 hover:bg-muted ${i === activeIndex ? "bg-muted" : ""}`}
                onClick={() => pickObject(o)}
              >
                {o.name} <span className="text-muted-foreground">{o.kind}</span>
              </button>
            </li>
          ))}
          {slash.map((a, i) => (
            <li key={a.id} role="presentation">
              <button
                id={`command-rail-option-${i}`}
                role="option"
                aria-selected={i === activeIndex}
                className={`w-full text-left p-2 hover:bg-muted flex ${i === activeIndex ? "bg-muted" : ""}`}
                onClick={() => runAction(a)}
              >
                {a.label}
                {a.key && <kbd className="ml-auto text-muted-foreground">{a.key}</kbd>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {unavailable && (
        // Seen while an empty field has focus. A line that stayed would cover the cost and Dress
        // on a phone, and one that left as Apply takes the focus would move Apply from under the pointer.
        <p
          id="command-rail-unavailable"
          data-testid="command-rail-unavailable"
          className={focused && !text && !proposal ? "border bg-background/95 px-2 py-1" : "sr-only"}
        >
          {unavailable} Type / for actions.
        </p>
      )}
      <div className="flex items-center gap-1 large-text:flex-wrap">
      <form
        className="flex min-w-0 flex-1 large-text:basis-72 items-center gap-2 border bg-background/95 px-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.startsWith("/")) {
            if (slash[activeIndex]) runAction(slash[activeIndex]);
          } else run();
        }}
      >
        <span aria-hidden className="text-muted-foreground">›</span>
        <input
          ref={input}
          aria-label="Command"
          aria-describedby={unavailable ? "command-rail-unavailable" : undefined}
          role="combobox"
          aria-expanded={options > 0}
          aria-controls={options > 0 ? "command-rail-options" : undefined}
          aria-autocomplete="list"
          aria-activedescendant={options > 0 ? `command-rail-option-${activeIndex}` : undefined}
          value={text}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onChange={(e) => {
            setText(e.target.value);
            setActive(0);
            setPickerClosed(false);
          }}
          onKeyDown={(e) => {
            if (options > 0 && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
              e.preventDefault();
              setActive((activeIndex + (e.key === "ArrowDown" ? 1 : options - 1)) % options);
              return;
            }
            if (picker.length > 0 && (e.key === "Enter" || e.key === "Tab") && !(e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              pickObject(picker[activeIndex]);
              return;
            }
            if (e.key === "Escape") {
              // Close an open picker first, then cancel planning, then clear the card.
              if (options > 0) setPickerClosed(true);
              else if (planning) cancel();
              else if (!unresolved) {
                reset();
                input.current?.blur();
              }
            }
          }}
          placeholder={unavailable ? "Commands unavailable · / action" : "lower the ring truss by 1.5 m · @ object · / action"}
          className="min-w-24 flex-1 bg-transparent py-2 outline-none"
        />
        {planning && (
          <span role="status" className="truncate max-w-[50%]">
            Reading “{propose.variables?.body.instruction}”… · Esc cancels
          </span>
        )}
        {!planning && (
          <span className="hidden xl:inline text-[11px] text-muted-foreground" data-testid="command-rail-hint">
            @ object · / action · ↑ ↓ choose
          </span>
        )}
        <Button type="submit" size="sm" variant="ghost" disabled={!text.trim() || planning || apply.isPending}>
          Send <kbd className="ml-1 text-muted-foreground">⏎</kbd>
        </Button>
      </form>
      <WorkspaceEditDialog key={scene.id} scene={scene} />
      </div>
    </div>
  );
});
