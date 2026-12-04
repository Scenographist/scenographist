/**
 * Command rail (#11): one input line at the bottom of the viewport that
 * expands upward into a proposal card. Not a chat: no avatars or bubbles.
 * "@" picks a scene object, "/" lists the command palette's actions from the
 * shortcut registry. Checked rows draw a ghost of their change in the viewport.
 */
import { forwardRef, useImperativeHandle, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useShortcuts } from "@/lib/shortcuts";
import { formatLength } from "@/lib/units";
import { Button } from "@/components/ui/button";
import { CostLine } from "@/components/ui/cost-line";
import { objectBox, type Scene, type SceneOp } from "@shared/scene";
import type { ViewportExtras } from "./viewport";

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
  | (Base & { kind: "operation"; op: SceneOp | null; changes: RailChange[]; credits: number; free: boolean })
  | (Base & { kind: "blocked"; reason: string; violation: { code: string } | null })
  | { kind: "choice"; phrase: string; candidates: { id: string; name: string }[] };
export interface Proposal {
  revision: number;
  rows: RailRow[];
  discarded: number;
}
export interface Applied {
  command: { id: string };
  summary: string;
  takeId: string;
  takeName: string;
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

export const CommandRail = forwardRef<CommandRailHandle, Props>(function CommandRail(
  { scene, onGhosts, onApplied },
  ref,
) {
  const input = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => ({ focus: () => input.current?.focus() }), []);
  const [text, setText] = useState(""),
    [mentions, setMentions] = useState<{ id: string; name: string }[]>([]),
    [proposal, setProposal] = useState<Proposal | null>(null),
    [instruction, setInstruction] = useState(""),
    [checked, setChecked] = useState<Set<number>>(new Set()),
    [error, setError] = useState<string | null>(null);
  const client = useQueryClient();
  const actions = useShortcuts();

  const ghosts = (p: Proposal | null, set: Set<number>) =>
    onGhosts(p ? railExtras(scene, p.rows.filter((r) => r.kind === "operation" && set.has(r.index))) : undefined);
  const reset = () => {
    setProposal(null);
    setChecked(new Set());
    setError(null);
    onGhosts(undefined);
  };

  const propose = useMutation({
    mutationFn: async (body: { instruction: string; mentions: string[] }) =>
      (await (await apiRequest("POST", `/api/scenes/${scene.id}/commands/propose`, body)).json()) as Proposal,
    onSuccess: (p) => {
      setProposal(p);
      setError(null);
      const free = new Set(p.rows.flatMap((r) => (r.kind === "operation" ? [r.index] : [])));
      setChecked(free);
      ghosts(p, free);
    },
    onError: (e: Error) => setError(e.message),
  });
  const apply = useMutation({
    mutationFn: async (calls: RailCall[]) =>
      (await (
        await apiRequest("POST", `/api/scenes/${scene.id}/commands/apply`, { instruction, calls })
      ).json()) as Applied,
    onSuccess: (applied) => {
      onApplied(applied);
      reset();
      setText("");
      setMentions([]);
      void client.invalidateQueries({
        predicate: (q) => typeof q.queryKey[0] === "string" && q.queryKey[0].startsWith(`/api/scenes`),
      });
    },
    onError: (e: Error) => setError(e.message),
  });

  const run = (extra: string[] = []) => {
    const instructionText = text.trim();
    if (!instructionText) return;
    setInstruction(instructionText);
    propose.mutate({
      instruction: instructionText,
      mentions: Array.from(new Set([...mentions.filter((m) => instructionText.includes(`@${m.name}`)).map((m) => m.id), ...extra])),
    });
  };

  const at = mentionQuery(text);
  const picker =
    at !== null
      ? scene.objects.filter((o) => o.name.toLowerCase().includes(at.toLowerCase())).slice(0, 8)
      : [];
  const slash = text.startsWith("/")
    ? actions.filter((a) => a.label.toLowerCase().includes(text.slice(1).toLowerCase())).slice(0, 8)
    : [];
  const rows = proposal?.rows ?? [];
  const operations = rows.filter((r): r is Extract<RailRow, { kind: "operation" }> => r.kind === "operation");
  const selected = operations.filter((r) => checked.has(r.index));
  const choice = rows.find((r): r is Extract<RailRow, { kind: "choice" }> => r.kind === "choice");
  const total = selected.reduce((s, r) => s + r.credits, 0);

  return (
    <div className="absolute inset-x-3 bottom-3 z-10 flex flex-col gap-1 font-mono text-xs" data-testid="command-rail">
      {proposal && (
        <section aria-label="Proposed operations" className="border bg-background/95 shadow-sm">
          <ul className="divide-y">
            {rows.map((row, i) =>
              row.kind === "choice" ? (
                <li key={`choice-${i}`} className="p-2 space-y-1">
                  <p>“{row.phrase}” matches more than one object. Choose one:</p>
                  <div className="flex gap-2 flex-wrap">
                    {row.candidates.map((c) => (
                      <Button key={c.id} size="sm" variant="outline" onClick={() => run([c.id])}>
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
                    disabled={row.kind === "blocked"}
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
                      {row.free ? "free" : `${row.credits} credits`}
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
          <div className="flex items-center gap-2 p-2 border-t">
            <CostLine amount={total} unit="credits" state="known" />
            <Button
              size="sm"
              className="ml-auto"
              disabled={!selected.length || apply.isPending || (!!choice && !operations.length)}
              onClick={() => apply.mutate(selected.map((r) => r.call))}
            >
              Apply selected
            </Button>
            <Button size="sm" variant="ghost" onClick={reset}>
              Discard
            </Button>
          </div>
        </section>
      )}
      {error && (
        <p role="alert" className="bg-background/95 border border-destructive p-2 text-destructive">
          {error}
        </p>
      )}
      {(picker.length > 0 || slash.length > 0) && (
        <ul role="listbox" aria-label={picker.length ? "Scene objects" : "Actions"} className="border bg-background/95">
          {picker.map((o) => (
            <li key={o.id}>
              <button
                role="option"
                aria-selected={false}
                className="w-full text-left p-2 hover:bg-muted"
                onClick={() => {
                  setText(text.replace(/@([^\s@]*)$/, `@${o.name} `));
                  setMentions((m) => [...m.filter((x) => x.id !== o.id), { id: o.id, name: o.name }]);
                  input.current?.focus();
                }}
              >
                {o.name} <span className="text-muted-foreground">{o.kind}</span>
              </button>
            </li>
          ))}
          {slash.map((a) => (
            <li key={a.id}>
              <button
                role="option"
                aria-selected={false}
                className="w-full text-left p-2 hover:bg-muted flex"
                onClick={() => {
                  setText("");
                  a.run();
                }}
              >
                {a.label}
                {a.key && <kbd className="ml-auto text-muted-foreground">{a.key}</kbd>}
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="flex items-center gap-2 border bg-background/95 px-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.startsWith("/")) run();
        }}
      >
        <span aria-hidden className="text-muted-foreground">›</span>
        <input
          ref={input}
          aria-label="Command"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              reset();
              input.current?.blur();
            }
          }}
          placeholder="lower the ring truss by 1.5 m · @ object · / action"
          className="flex-1 bg-transparent py-2 outline-none"
        />
        {propose.isPending && <span role="status">Planning…</span>}
      </form>
    </div>
  );
});
