/**
 * Command rail (#11): one input line at the bottom of the viewport that
 * expands upward into a proposal card. Not a chat: no avatars or bubbles.
 * "@" picks a scene object, "/" lists the command palette's actions from the
 * shortcut registry. Checked rows draw a ghost of their change in the viewport.
 * The simple Studio has it as a bar under the scene (variant "bar").
 * The server's rules read simple changes; what they cannot settle comes back as
 * a question or as examples, and the typed text stays.
 * In the Studio it asks and applies in a session (session-desk.ts), which keeps the
 * text, the question and the proposal. Without one it uses the scene's own routes,
 * which can also apply a part of a proposal and paid work (#1474).
 */
import { createContext, forwardRef, useContext, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MutableRefObject } from "react";
import * as THREE from "three";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { errorStatus, outcomeUnknown, refusalDetails, serverReason } from "@/lib/request-reason";
import { applicable, LONGEST_QUESTION, type SessionDesk } from "@/lib/session-desk";
import { sessionReason } from "@/lib/sessions";
import { nothingFocused } from "@/lib/return-focus";
import { changedPrices, runOutcome, type NotStarted, type ShownPrice } from "@/lib/run-outcome";
import { registerShortcut, useShortcuts } from "@/lib/shortcuts";
import { formatLength } from "@/lib/units";
import { cn } from "@/lib/utils";
import { uuid } from "@/lib/uuid";
import { useCapability } from "@/hooks/use-assistance-availability";
import { useConnection } from "@/components/app-chrome";
import { Button } from "@/components/ui/button";
import { CostLine } from "@/components/ui/cost-line";
import { carryMounted } from "@shared/lens/stage/mounting";
import { applyOps, objectBox, type Scene, type SceneObject, type SceneOp } from "@shared/scene";
import { useWhatChanged, WhatChanged, whatItMeans } from "@/components/sessions/stale-proposal";
import { AskVoice, type AskVoiceHandle } from "./ask-voice";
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
  | (Base & { kind: "operation"; op: SceneOp | null; ops?: SceneOp[]; changes: RailChange[]; credits: number; free: boolean; provider?: string })
  | (Base & { kind: "blocked"; reason: string; violation: { code: string } | null })
  /** `question`: the server's own words for it. */
  | { kind: "choice"; phrase: string; question?: string; candidates: { id: string; name: string }[] };
export interface Proposal {
  revision: number;
  rows: RailRow[];
  discarded: number;
  /** Without rows: the server's question, or what it can read. */
  message?: string | null;
  /** Requests on this scene's own objects that can be read now. */
  examples?: string[];
}
/** The request that produced a proposal; Apply sends this instruction, not newer text. */
export interface ProposeBody {
  instruction: string;
  /** Objects picked in the text, and every answer so far to "which one?". */
  mentions: string[];
  /** What is selected in the Studio: what "it" means. */
  selection?: string[];
}
export interface Applied {
  /** batchRevision is null when only paid work was started: the scene itself did not change. */
  command: { id: string; batchRevision?: number | null; creditsCharged?: number };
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
/** With the objects as they were then: an edit since can have removed one, and it still has a name. */
export type Asked = Proposal & { request: ProposeBody; objects: SceneObject[];
  /** The session's id for it, which Apply and Reject name. It is applied as a whole. */
  saved?: string;
  /** The revision the session's proposal was made for, what the last check said, and the objects as they were then, when this page had them. */
  since?: number;
  verdict?: "same" | "new" | "lost" | "ask-again";
  then?: SceneObject[];
  /** Under an answer: the session's proposal that still waits. */
  behind?: Asked;
  /** An answer about a change that was decided already: the scene may have changed. */
  settled?: boolean;
  /** An answer: whether the change proposed before still waits. Missing when nobody could say. */
  waits?: boolean;
  /** What an Apply did not start, offered again. */
  rest?: true;
};
/** What the rail holds, kept by the page while another layout is shown. */
export interface RailMemory {
  sceneId: string;
  text: string;
  mentions: { id: string; name: string }[];
  proposal: Asked | null;
  checked: Set<number>;
  attempt?: { key: string; operationId: string };
  /** The last request without an answer, sent again under the same id: the session may have the answer. */
  sentAs?: { key: string; operationId: string };
  /** A request is on its way, perhaps sent by the rail of the layout before. */
  asking: { body: ProposeBody; operationId: string } | null;
  /** An Apply is on its way, perhaps sent by the rail of the layout before. */
  applying: boolean;
  /** An Apply was sent and no answer to it was seen: it may have been applied. */
  unanswered: boolean;
  /** The server said the scene had moved on, before this page saw it move. */
  outdated: boolean;
  error: string | null;
  failed: ProposeBody | null;
  /** The last request sent, until it is settled: its answers also count for a corrected sentence. */
  asked: ProposeBody | null;
  /** Shows what is kept here in the rail on screen, after an answer to the rail before it. */
  show: (kept: RailMemory) => void;
}
/** The scene as it would be with a proposal applied, to walk in. It is never saved. */
export interface ProposedScene {
  scene: Scene;
  /** The proposal it was made from: another one, or the same one on another revision, has another key. */
  key: string;
  /** What of the proposal is not in it. */
  missing: string;
}
/** From the layout that has the walk. Without one a proposal cannot be walked. */
export const ProposalVisit = createContext<{
  /** Told of every change, also during the walk; null when nothing can be shown. */
  onProposed: (proposed: ProposedScene | null) => void;
  /** A request was sent: what was said about an earlier walk is over. */
  onRequest: () => void;
  /** Null without the 3D view. The button that was pressed has the focus again afterwards. */
  start: ((proposed: ProposedScene, button: HTMLElement) => void) | null;
} | null>(null);
/** What came of the last request, said in the bar's status line. */
export interface RailOutcome {
  text: string;
  /** It happened in another window: nothing here would explain it. */
  elsewhere?: boolean;
  /** The take that was saved with it. */
  takeId?: string | null;
  actions?: { label: string; run: () => void }[];
}

const value = (c: RailChange, v: RailChange["before"]) =>
  v === null ? "none" : typeof v === "number" ? (c.unit === "°" ? `${v.toFixed(0)}°` : formatLength(v)) : v;
export function changeText(c: RailChange) {
  if (c.field === "added") return `added ${c.after}`;
  if (c.field === "removed") return "removed";
  return `${c.field} ${value(c, c.before)} → ${value(c, c.after)}`;
}

/** Ghost boxes for checked rows: the new box, or an outline of the object. `past`: objects as they were, in white. */
export function railExtras(scene: Scene, rows: RailRow[], past: SceneObject[] = []): ViewportExtras | undefined {
  const ghosts = rows.filter((r): r is Extract<RailRow, { kind: "operation" }> => r.kind === "operation");
  if (!ghosts.length && !past.length) return undefined;
  return ({ world }) => {
    const added: THREE.Object3D[] = [];
    const outline = (target: SceneObject, colour: number, ghost: string) => {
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
      box.userData.ghost = ghost;
      world.add(box);
      added.push(box);
    };
    past.forEach((object) => outline(object, 0xffffff, `was ${object.id}`));
    for (const row of ghosts) {
      const object = scene.objects.find((o) => o.id === row.objectId);
      const op = row.op;
      let target = object ? { ...object } : null;
      for (const each of row.ops ?? [op]) {
        if (each?.type === "move" && target) target = { ...target, position: each.position };
        if (each?.type === "resize" && target) target = { ...target, size: each.size };
        if (each?.type === "rotate" && target) target = { ...target, rotation: each.rotation };
      }
      if (op?.type === "add") target = { ...op.object, provenance: "exact" };
      if (!target) continue;
      const colour = op?.type === "remove" ? 0xe5484d : op === null || op.type === "set material" ? 0xf5d90a : 0x88e9bd;
      outline(target, colour, row.objectId);
    }
    return () => added.forEach((m) => world.remove(m));
  };
}

/** The checked rows applied to a copy of the scene, as Apply would: equipment after everything it may stand on or hang from. */
function proposedScene(scene: Scene, proposal: Asked, checked: Set<number>): ProposedScene | null {
  const all = proposal.rows.filter((r): r is Extract<RailRow, { kind: "operation" }> => r.kind === "operation");
  const rows = all.filter((r) => checked.has(r.index)), places = (r: RailRow) => r.kind === "operation" && r.tool === "place equipment";
  const ops = [...rows.filter((r) => !places(r)), ...rows.filter(places)].flatMap((r) => r.ops ?? (r.op ? [r.op] : []));
  if (!ops.length) return null;
  const missing = [rows.length < all.length && "Only the checked changes are in it.", rows.some((r) => !r.ops && !r.op) && "Models that are still to be made are not in it."].filter(Boolean).join(" ");
  try {
    return { scene: applyOps(scene, carryMounted(scene, ops)), key: JSON.stringify([proposal.saved, proposal.revision, ops]), missing };
  } catch {
    // Changes that cannot be made together cannot be shown either. Apply says why.
    return null;
  }
}

/** An object's name, and for objects that share it also where they differ, or nobody could tell which button is which. */
function toldApart(scene: Scene, one: { id: string; name: string }, among: { id: string }[]) {
  const twins = scene.objects.filter((o) => o.name === one.name && among.some((a) => a.id === o.id));
  const at = twins.find((o) => o.id === one.id)?.position;
  const differ = at ? (["x", "y", "z"] as const).filter((axis) => new Set(twins.map((o) => formatLength(o.position[axis]))).size > 1) : [];
  return [one.name, differ.map((axis) => `${axis === "y" ? "height" : axis} ${formatLength(at![axis])}`).join(", ")].filter(Boolean).join(" · ");
}

const notWords = new RegExp("[^\\p{L}\\p{N}]+", "gu");
/** Whether a sentence has this name in it, compared as the server's rules do: by whole words. */
const names = (sentence: string, name: string) => {
  const [all, one] = [sentence, name].map((t) => ` ${t.toLowerCase().replace(notWords, " ").trim()} `);
  return all.includes(one);
};

/** Text after the last "@" when the caret is still inside that mention. */
const mentionQuery = (text: string) => /(?:^|\s)@([^\s@]*)$/.exec(text)?.[1] ?? null;

export interface CommandRailHandle {
  focus: () => void;
  /** False while the layout hides the rail, as during a walk. */
  reachable: () => boolean;
}
interface Props {
  scene: Scene;
  /** The checked rows' ghosts, for the viewport. */
  onGhosts: (extras: ViewportExtras | undefined) => void;
  onApplied: (applied: Applied) => void;
  /** overlay: over the bottom of the Advanced viewport. bar: in the page flow, under the scene. */
  variant?: "overlay" | "bar";
  memory?: MutableRefObject<RailMemory | null>;
  /** The conversation it asks in. */
  session?: SessionDesk;
  /** What is selected in the Studio, sent with a request so that "it" can be read. */
  selected?: string[];
  /** Bar: a hand edit is not saved yet, so what the preview was checked against is about to change. */
  waiting?: boolean;
  outcome?: RailOutcome | null;
  onOutcome?: (outcome: RailOutcome | null) => void;
  /** Bar: in a phone's sheet, which has the title, scrolls, and is as wide as a hand. */
  sheet?: boolean;
  /** Bar: a proposal is open, or an answer with nothing to apply, or the scene changed under one; a closed sheet shows none of it. */
  onProposal?: (open: boolean | "answer" | "changed") => void;
  /** Bar: why the last request or Apply failed, which a closed sheet does not show either. Null again with the next one. */
  onFailed?: (reason: string | null) => void;
}

const NEVER = () => () => {};
/** The proposal that still waits under an answer. */
const answeredOver = (shown: Asked | null) => (shown && !shown.saved && !shown.rows.some((r) => r.kind === "operation") && shown.behind) || null;

/** Two texts that nobody has chosen between: the person does, and sees both. */
function TwoTexts({ session, there, here, sheet }: { session: SessionDesk; there: string; here: string; sheet: boolean }) {
  return (
    <section role="alert" aria-label="Two texts" data-testid="draft-conflict" className={cn("mb-1 space-y-1 overflow-y-auto border border-amber-700 bg-background p-2 dark:border-amber-400", !sheet && "max-h-[30dvh]")}>
      <p>Something else was typed in this session in another window or on another device. Choose the text to keep.</p>
      {([["here", "Typed here", here], ["there", "Typed there", there]] as const).map(([which, name, text]) => (
        <div key={which} className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 flex-[1_1_12rem] whitespace-pre-wrap [overflow-wrap:anywhere]"><span className="text-muted-foreground">{name}: </span>{text}</p>
          <Button size="sm" type="button" variant="outline" onClick={() => session.choose(which)}>{which === "here" ? "Keep this one" : "Use this one"}</Button>
        </div>
      ))}
    </section>
  );
}

/** The Studio page stays open from one scene to the next. The rail does not: a
 * request, a proposal and its Retry belong to the scene and the session they were made for. */
export const CommandRail = forwardRef<CommandRailHandle, Props>(function CommandRail(props, ref) {
  return <SceneRail key={`${props.scene.id} ${props.session?.key}`} ref={ref} {...props} />;
});

const SceneRail = forwardRef<CommandRailHandle, Props>(function SceneRail(
  { scene, onGhosts, onApplied, variant = "overlay", memory, session, selected: picked = [], waiting = false, outcome = null, onOutcome, sheet = false, onProposal, onFailed },
  ref,
) {
  const bar = variant === "bar", ids = useId();
  const input = useRef<HTMLInputElement>(null),
    root = useRef<HTMLElement>(null),
    status = useRef<HTMLParagraphElement>(null);
  const reachable = () => !!input.current && !input.current.closest("[hidden]");
  useImperativeHandle(ref, () => ({ focus: () => input.current?.focus(), reachable }), []);
  const [kept] = useState(() => (memory?.current?.sceneId === scene.id ? memory.current : null));
  const [text, setText] = useState(kept?.text ?? ""),
    [mentions, setMentions] = useState<{ id: string; name: string }[]>(kept?.mentions ?? []),
    [proposal, setProposal] = useState<Asked | null>(kept?.proposal ?? null),
    [checked, setChecked] = useState<Set<number>>(kept?.checked ?? new Set()),
    [applying, setApplying] = useState(kept?.applying ?? false),
    [unanswered, setUnanswered] = useState(kept?.unanswered ?? false),
    [outdated, setOutdated] = useState(kept?.outdated ?? false),
    [error, setError] = useState(kept?.error ?? null),
    [failed, setFailed] = useState(kept?.failed ?? null),
    [asked, setAsked] = useState(kept?.asked ?? null),
    [asking, setAsking] = useState(kept?.asking ?? null),
    [rejecting, setRejecting] = useState(false),
    // Hides the outlines, and nothing else.
    [original, setOriginal] = useState(false),
    // "Decide later" folds the proposal away; it waits in the session, and is there again on the next visit.
    [foldedId, setFoldedId] = useState<string | null>(null),
    [active, setActive] = useState(0),
    [pickerClosed, setPickerClosed] = useState(false),
    [focused, setFocused] = useState(false),
    [heard, setHeard] = useState("");
  const voice = useRef<AskVoiceHandle>(null);
  const client = useQueryClient();
  const actions = useShortcuts();
  // Said before anyone types (#1143). Only a hint: the server still decides on Send.
  const written = useCapability("analysis.commands");
  const unavailable = written && written.state !== "available" ? written.message : null;
  const reads = written?.state === "available" ? "Simple changes can be read here: the width, depth, position, turn or material of one object you name or select." : null;
  const noteId = unavailable ? "command-rail-unavailable" : "command-rail-reads", note = unavailable ?? reads;
  // Only what the browser knows for sure: a lost live update alone still lets a request through.
  const offline = !useConnection().online && bar;
  const talk = useSyncExternalStore(session?.subscribe ?? NEVER, () => session?.state ?? null);
  // Each propose gets an id; a response for an older one (cancelled with
  // Esc, or overtaken) is ignored.
  const latest = useRef(kept?.asking?.operationId);
  const sentAs = useRef(kept?.sentAs);
  const attempt = useRef<RailMemory["attempt"]>(kept?.attempt);
  // Requests outlive the rail: an answer for a scene left behind changes nothing here, and one for
  // a layout left behind goes to what the page keeps.
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => { left.current = true; };
  }, []);
  const show = (now: RailMemory) => {
    attempt.current = now.attempt;
    sentAs.current = now.sentAs;
    latest.current = now.asking?.operationId;
    setText(now.text);
    setMentions(now.mentions);
    setProposal(now.proposal);
    setChecked(now.checked);
    setApplying(now.applying);
    setUnanswered(now.unanswered);
    setOutdated(now.outdated);
    setError(now.error);
    setFailed(now.failed);
    setAsked(now.asked);
    setAsking(now.asking);
  };
  // What this rail holds now, for an answer that comes later.
  const now = useRef<RailMemory>(null!);
  now.current = { sceneId: scene.id, text, mentions, proposal, checked, attempt: attempt.current, sentAs: sentAs.current, asking, applying, unanswered, outdated, error, failed, asked, show };
  /** The answer to what was sent from a layout that is gone. False when the page shows another scene. */
  const answerKept = (sent: (held: RailMemory) => { operationId: string } | null | undefined, operationId: string, change: (held: RailMemory) => Partial<RailMemory>) => {
    const held = memory?.current;
    if (held?.sceneId !== scene.id) return false;
    // After a visit to another scene the rail starts afresh: what it holds now is not what was sent.
    if (sent(held)?.operationId === operationId) {
      memory!.current = { ...held, ...change(held) };
      held.show(memory!.current);
    }
    return true;
  };

  const reset = () => {
    latest.current = undefined;
    setAsking(null);
    // Closing an answer shows what still waits under it.
    const under = answeredOver(proposal);
    setProposal(under);
    setChecked(applicable(under?.rows ?? []));
    setError(null);
    setFailed(null);
    setAsked(null);
    setUnanswered(!!under && unanswered);
    setOutdated(false);
  };

  // Focus goes to what is said when the button that was pressed is gone.
  const sayResult = () => {
    if (bar && (nothingFocused() || root.current?.contains(document.activeElement))) status.current?.focus();
  };
  const propose = useMutation({
    mutationFn: async ({ body, operationId }: { body: ProposeBody; operationId: string }): Promise<Asked> =>
      session ? session.ask(body, operationId)
        : { ...(await (await apiRequest("POST", `/api/scenes/${scene.id}/commands/propose`, body)).json()) as Proposal, request: body, objects: scene.objects },
    onSuccess: (p, { operationId }) => {
      const answer = (now: Pick<RailMemory, "proposal" | "asked" | "unanswered">) => {
        // What waits in the session is not gone when a later question gets an answer without a proposal.
        const behind = session && !p.saved && p.waits !== false ? answeredOver(now.proposal) ?? (now.proposal?.saved ? now.proposal : undefined) : undefined;
        return {
          proposal: behind ? { ...p, behind } : p,
          // An Apply of it that was never answered stays in doubt until the session says that it still waits.
          unanswered: !!behind && !p.waits && now.unanswered,
          checked: applicable(p.rows), asking: null, sentAs: undefined, outdated: false, error: null, failed: null,
          // Still open while the server asks: which object, or for other words.
          asked: p.rows.some((r) => r.kind !== "choice") ? null : now.asked,
        };
      };
      if (left.current) return void answerKept((now) => now.asking, operationId, answer);
      // It is in the session all the same, and what it proposes waits there.
      if (operationId !== latest.current) return void session?.sync();
      const now = answer({ proposal, asked, unanswered });
      latest.current = sentAs.current = undefined;
      setAsking(null);
      setProposal(now.proposal);
      setError(null);
      setFailed(null);
      setAsked(now.asked);
      setUnanswered(now.unanswered);
      setOutdated(false);
      setChecked(now.checked);
    },
    onError: (e: Error, { body, operationId }) => {
      const said = { error: reason(e), failed: body };
      if (left.current) return void answerKept((now) => now.asking, operationId, () => ({ ...said, asking: null }));
      if (operationId !== latest.current) return;
      setAsking(null);
      setError(said.error);
      setFailed(body);
    },
  });
  const planning = !!asking;
  const reason = (e: Error) => session ? sessionReason(e) : serverReason(e.message);
  const cleared = { proposal: null, checked: new Set<number>(), attempt: undefined, applying: false, unanswered: false, outdated: false, error: null, failed: null, asked: null };
  const apply = useMutation({
    mutationFn: async ({ body, card }: { body: ApplyBody; card: Asked; sent: Extract<RailRow, { kind: "operation" }>[] }) =>
      session && card.saved ? session.apply(card.saved, body.guard.baseRevision)
        : (await (await apiRequest("POST", `/api/scenes/${scene.id}/commands/apply`, body)).json()) as Applied,
    onSuccess: (applied, { body, sent, card }) => {
      const notStarted = applied.notStarted ?? [];
      // Only what surely did not start can be applied again, as a new command.
      const rest = notStarted.filter((n) => !n.unknown).map((n) => sent[n.index]);
      const ended = (now: RailMemory): Partial<RailMemory> => ({
        ...cleared,
        ...(notStarted.length ? {
          proposal: rest.length ? { ...card, rows: rest, discarded: 0, revision: applied.restRevision ?? card.revision, rest: true as const } : null,
          checked: new Set(rest.map((r) => r.index)),
          error: runOutcome({ started: sent.filter((_, i) => !notStarted.some((n) => n.index === i)).map((r) => r.objectName), notStarted }),
        } : {}),
        // Anything typed that is not the applied request is the next one: keep it. So is the text of a part that did not start.
        ...(now.text.trim() === body.instruction && !notStarted.length ? { text: "", mentions: [] } : {}),
      });
      if (left.current) {
        if (answerKept((held) => held.attempt, body.guard.operationId, ended)) onApplied(applied);
      } else {
        onApplied(applied);
        const next = ended(now.current);
        if (next.text === "" || (notStarted.length && document.activeElement !== input.current)) sayResult();
        show({ ...now.current, ...next });
      }
      void client.invalidateQueries({
        predicate: (q) => typeof q.queryKey[0] === "string" && q.queryKey[0].startsWith(`/api/scenes`),
      });
    },
    onError: (e: Error, { body, sent, card }) => {
      const reply = errorStatus(e), why = refusalDetails(e)?.reason;
      // Without a real answer the batch may have been saved: only the same operation id can tell, and
      // only once the server has looked for it. A sign-in or a rate limit comes before that.
      // An earlier delivery that is still being started is no result either.
      const unknown = (was: boolean) => outcomeUnknown(e) || reply === 408 || why === "in_progress" || why === "unconfirmed" ||
        (was && ![400, 402, 409, 422].includes(reply!));
      // Only a stale preview names the revision the scene is at now. Any other
      // 409 is a refusal with its own reason, such as resizing a CAD part.
      const moved = /^409:.*"revision":\d/.test(e.message);
      if (moved) void client.invalidateQueries({ queryKey: ["/api/scenes", scene.id], exact: true });
      // In a session the proposal is checked again at once, which would leave nothing to explain why.
      if (moved && session) onOutcome?.({ elsewhere: true, text: "The scene changed just before, so nothing was applied." });
      const ended = (now: RailMemory): Partial<RailMemory> => {
        const lost = unknown(now.unanswered), prices = lost ? null : changedPrices(e), paid = sent.filter((r) => !r.free);
        return {
          applying: false,
          outdated: moved,
          unanswered: lost,
          error: moved ? null : lost && why !== "in_progress" && body.prices
            ? `${serverReason(e.message)} Apply again to see what started. Nothing is started or paid twice.` : reason(e),
          // The card goes back to what was sent, so that applying again is that request.
          // A session that is gone took its proposal along.
          ...(lost && (now.proposal || !session) ? { proposal: card, checked: new Set(sent.map((r) => r.index)) } : {}),
          // The new price stands in the card, and applying again confirms it.
          ...(prices && now.proposal ? { proposal: { ...card, rows: card.rows.map((r) =>
            (r.kind === "operation" && paid.includes(r) ? { ...r, ...prices[paid.indexOf(r)] } : r)) } } : {}),
        };
      };
      if (left.current) return void answerKept((held) => held.attempt, body.guard.operationId, ended);
      show({ ...now.current, ...ended(now.current) });
      if (bar && document.activeElement !== input.current) sayResult();
    },
  });

  const send = (body: ProposeBody) => {
    // One request at a time: a second submit while planning or applying is ignored.
    if (planning || applying || rejecting || offline) return;
    // Another request would lose the only way to tell what became of the last one. A session keeps it.
    if (unanswered && !session) return setError(`The last Apply has no answer yet. Apply again to see its result, or ${bar ? "close" : "discard"} it first.`);
    // Before a session is made for it.
    if (session && body.instruction.length > LONGEST_QUESTION) {
      setFailed(null);
      return setError(`A request can have ${LONGEST_QUESTION.toLocaleString("en")} characters, and this one has ${body.instruction.length.toLocaleString("en")}. Nothing was sent, and your text is kept.`);
    }
    setError(null);
    onOutcome?.(null);
    visitor?.onRequest();
    // An answer to an earlier request with nothing to choose or apply says nothing about this one, however it ends.
    setProposal((now) => (now?.rows.length || now?.saved ? now : answeredOver(now)));
    setAsked(body);
    const key = JSON.stringify(body);
    if (sentAs.current?.key !== key) sentAs.current = { key, operationId: uuid() };
    const { operationId } = sentAs.current;
    latest.current = operationId;
    setAsking({ body, operationId });
    propose.mutate({ body, operationId });
  };
  const run = () => {
    const instructionText = text.trim();
    if (!instructionText) return;
    const inText = mentions.filter((m) => instructionText.includes(`@${m.name}`));
    // The server takes at most 50, and "it" is never that many.
    const selection = picked.slice(0, 50);
    send({
      instruction: instructionText,
      mentions: Array.from(new Set([...stillMeant(instructionText, inText, selection), ...inText.map((m) => m.id)])),
      ...(selection.length && { selection }),
    });
  };
  /** The answers to "which one?" that a corrected sentence keeps, so that adding a unit does not ask them all again. */
  const stillMeant = (instruction: string, inText: { id: string; name: string }[], selection: string[]) => {
    // Another selection since then may be another answer.
    if (!asked || String(asked.selection ?? []) !== String(selection)) return [];
    const newer = inText.filter((m) => !asked.mentions.includes(m.id));
    return asked.mentions.filter((id) => {
      const name = scene.objects.find((o) => o.id === id)?.name;
      // A name that was in the sentence has to be there still. One that never was answered "it".
      return name !== undefined && !newer.some((m) => m.name === name) && (names(instruction, name) || !names(asked.instruction, name));
    });
  };
  /** The same request with one more answer. The earlier ones go along, or a sentence with two unclear names would never end. */
  const choose = (id: string) => proposal && send({ ...proposal.request, mentions: [...proposal.request.mentions, id] });
  /** Only fills the field: nothing is sent until the person sends it. */
  const fill = (example: string) => {
    reset();
    setText(example);
    input.current?.focus();
  };
  const cancel = () => {
    latest.current = undefined;
    setAsking(null);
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
    // One picked before and since taken out of the text is not meant any more, also when this one has the same name.
    const before = text.replace(/@([^\s@]*)$/, "");
    setMentions((m) => [...m.filter((x) => x.id !== o.id && before.includes(`@${x.name}`)), { id: o.id, name: o.name }]);
    setActive(0);
    input.current?.focus();
  };
  const runAction = (a: (typeof actions)[number]) => {
    setText("");
    setActive(0);
    a.run();
  };
  const rows = proposal?.rows ?? [], conflict = talk?.conflict;
  const operations = rows.filter((r): r is Extract<RailRow, { kind: "operation" }> => r.kind === "operation");
  const selected = operations.filter((r) => checked.has(r.index));
  const choice = rows.find((r): r is Extract<RailRow, { kind: "choice" }> => r.kind === "choice");
  // The server's words when there is nothing to choose or apply.
  const answer = (!rows.length && proposal?.message) || null;
  const doubted = unanswered && !!answeredOver(proposal);
  const under = answeredOver(proposal) ? ` The change proposed before ${doubted ? "may already be applied" : "still waits"}: Close shows it.` : "";
  const answered = `${answer}${proposal?.settled || doubted ? "" : " Nothing has changed."}${under}`;
  // A cost is only said beside work that has one.
  const priced = operations.some((r) => !r.free);
  const total = selected.reduce((s, r) => s + r.credits, 0);
  // Said before anyone presses Apply. Not while an Apply is running or unanswered: its own revision can arrive here first.
  const settledHere = !!proposal && !applying && !unanswered;
  const stale = (bar || !!proposal?.saved) && settledHere && (outdated || scene.revision > proposal.revision);
  // A proposal of the session is checked again by itself: the scene moved on under it, here or before it was opened.
  const changed = !!session && !!proposal?.saved && settledHere && (stale || proposal.revision > (proposal.since ?? proposal.revision));
  const folded = !!proposal?.saved && proposal.saved === foldedId && settledHere;
  // The other way round: checked on a revision that this page does not show yet.
  const unseen = !!proposal?.saved && scene.revision < proposal.revision;
  const since = proposal?.since ?? proposal?.revision ?? 0;
  // Nothing to apply has nothing to compare either, unless the session's own proposal came to that.
  const past = useWhatChanged(scene, { since, then: proposal?.then, known: proposal?.objects ?? [] }, !folded && (changed || (stale && operations.length > 0)), changed ? session : undefined);
  const recheck = stale && !!session && !!proposal?.saved && !waiting && !offline && !planning && !rejecting;
  useEffect(() => { if (recheck) void session!.recheck(); }, [recheck, proposal, scene.revision]);
  // The buttons go off while the proposal is checked again, and with them the focus they had.
  const within = useRef(false);
  useEffect(() => { if (within.current && nothingFocused()) status.current?.focus(); }, [proposal, stale]);
  // To walk in: only what would be applied to the scene as it is here now.
  const visitor = useContext(ProposalVisit), shownOk = !!proposal && !stale && !unseen && !folded && !unanswered;
  const proposed = useMemo(() => visitor && shownOk ? proposedScene(scene, proposal, checked) : null, [visitor, shownOk, scene, proposal, checked]);
  const onProposed = visitor?.onProposed;
  useEffect(() => { onProposed?.(waiting ? null : proposed); }, [onProposed, proposed, waiting]);
  useEffect(() => () => onProposed?.(null), [onProposed]);
  const canApply = !!proposal && !!selected.length && !applying && !rejecting && !(!!choice && !operations.length) && !stale && !unseen && !folded && !(bar && waiting) && !offline;
  // What was sent may be applied: another selection would be another request, and could not tell.
  const fixed = applying || unanswered || !!proposal?.saved;
  const applySelected = () => {
    if (!proposal || !canApply) return;
    const body = { instruction: proposal.request.instruction, calls: selected.map((r) => r.call) };
    const key = JSON.stringify([proposal.revision, body]);
    if (attempt.current?.key !== key) attempt.current = { key, operationId: proposal.saved ?? uuid() };
    const prices = selected.filter((r) => !r.free).map((r) => ({ credits: r.credits, provider: r.provider ?? "unknown" }));
    setApplying(true);
    // How the change came to wait here says nothing about what comes of it.
    onOutcome?.(null);
    apply.mutate({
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
  const draw = useRef(onGhosts);
  draw.current = onGhosts;
  useEffect(() => {
    draw.current(proposal && !stale && !original && !folded ? railExtras(scene, operations.filter((r) => checked.has(r.index)), past.was) : undefined);
  }, [proposal, checked, stale, original, folded, past.was]);
  const open = proposal ? (changed && !folded ? "changed" : operations.length > 0 || "answer") : conflict ? "answer" : false;
  useEffect(() => onProposal?.(open), [onProposal, open]);
  const failure = planning || applying ? null : error ?? (outdated && proposal ? "The scene changed since this preview. Nothing was applied." : null);
  useEffect(() => { onFailed?.(failure); }, [onFailed, failure]);
  // Every new preview starts with its outlines drawn.
  useEffect(() => { setOriginal(false); }, [proposal]);
  // The page outlives the rail: outlines left behind would have nothing to explain them.
  useEffect(() => () => draw.current(undefined), []);
  // Kept as it changes, not on the way out: the next layout's rail is drawn before this one is cleaned up.
  useEffect(() => {
    if (memory) memory.current = { ...now.current, attempt: attempt.current, sentAs: sentAs.current };
    session?.typed();
  }, [memory, session, scene.id, text, mentions, proposal, checked, asking, applying, unanswered, outdated, error, failed, asked]);
  // A palette entry while a card is open. ⌘/Ctrl+Enter is taken globally by
  // the New scene sheet, so the rail handles it on its own keydown (below).
  useEffect(() => {
    if (!proposal) return;
    return registerShortcut({
      id: "command-rail-apply",
      label: `Command rail: apply selected (${selected.length})`,
      key: "",
      run: () => applyRef.current(),
      enabled: () => canApply && reachable(),
    });
  }, [!!proposal, selected.length, canApply]);

  const rowList = (
    <ul className="divide-y">
      {rows.map((row, i) =>
        row.kind === "choice" ? (
          <li key={`choice-${i}`} className="p-2 space-y-1">
            <p>{row.question ?? `“${row.phrase}” matches more than one object. Choose one:`}</p>
            <div className="flex gap-2 flex-wrap">
              {/* One already chosen does not settle what is still unclear. */}
              {row.candidates.filter((c) => !proposal?.request.mentions.includes(c.id)).map((c) => (
                <Button key={c.id} size="sm" variant="outline" className="min-w-0 whitespace-normal break-words py-1 text-left" disabled={planning || applying || offline} onClick={() => { choose(c.id); sayResult(); }}>
                  {toldApart(scene, c, row.candidates)}
                </Button>
              ))}
            </div>
          </li>
        ) : (
          <li
            key={row.index}
            className="flex items-center gap-2 p-2"
            data-row-kind={row.kind}
          >
            <input
              type="checkbox"
              aria-label={`${row.tool} ${row.objectName}`}
              disabled={row.kind === "blocked"}
              // Not disabled while it waits for an answer: that would drop the focus.
              aria-disabled={fixed || undefined}
              className={row.kind === "blocked" || fixed ? "opacity-60" : undefined}
              checked={row.kind === "operation" && checked.has(row.index)}
              onChange={(e) => {
                if (fixed) return;
                const next = new Set(checked);
                if (e.target.checked) next.add(row.index);
                else next.delete(row.index);
                setChecked(next);
              }}
            />
            <span className="flex-1">
              {/* Only the name is dimmed: the reason has to be readable. */}
              <span className={row.kind === "blocked" ? "text-muted-foreground" : undefined}><span className="font-semibold">{row.tool}</span> {row.objectName}</span>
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
  );
  const exampleList = answer && !!proposal?.examples?.length && (
    <div role="group" aria-label="Examples" className="flex flex-wrap items-center gap-2">
      <span className="text-muted-foreground">For example:</span>
      {proposal.examples.map((example) => (
        <Button key={example} size="sm" variant="outline" className="min-w-0 whitespace-normal break-words py-1 text-left" onClick={() => fill(example)}>{example}</Button>
      ))}
    </div>
  );
  const optionList = (
    <ul
      role="listbox"
      id="command-rail-options"
      // Guided's own object list is called "Scene objects".
      aria-label={picker.length ? (bar ? "Objects to mention" : "Scene objects") : "Actions"}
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
            {toldApart(scene, o, picker)} <span className="text-muted-foreground">{o.kind}</span>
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
  );
  const field = (
    <input
      ref={input}
      id={bar ? `${ids}-ask` : undefined}
      aria-label="Command"
      aria-describedby={[bar && `${ids}-label`, note && noteId].filter(Boolean).join(" ") || undefined}
      role="combobox"
      aria-expanded={options > 0}
      aria-controls={options > 0 ? "command-rail-options" : undefined}
      aria-autocomplete="list"
      aria-activedescendant={options > 0 ? `command-rail-option-${activeIndex}` : undefined}
      value={text}
      onFocus={() => setFocused(true)}
      onBlur={() => { setFocused(false); void session?.save(); }}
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
        // The bar takes Escape from anywhere inside it (escapeBar).
        if (e.key === "Escape" && !bar) {
          // Close an open picker first, then cancel planning, then clear the card.
          if (options > 0) setPickerClosed(true);
          else if (planning) cancel();
          else if (session || !unanswered) {
            discard();
            input.current?.blur();
          }
        }
      }}
      placeholder={unavailable ? "Commands unavailable · / action" : "lower the ring truss by 1.5 m · @ object · / action"}
      // Under 16 px an iPhone zooms the page in on the field.
      className={cn("min-w-24 flex-1 bg-transparent py-2 outline-none", sheet && "min-h-11 text-base")}
    />
  );
  const submit = () => {
    if (!text.startsWith("/")) run();
    else if (slash[activeIndex]) runAction(slash[activeIndex]);
  };
  // One free change needs no list: the status line has all of it. An unchecked row keeps its checkbox.
  const single = bar && rows.length === 1 && selected.length === 1 && selected[0].free && !proposal?.discarded && !failed;
  const later = "Apply is off until your last edit is saved.";
  const lost = `No result came back, so this may already be applied. ${bar && waiting ? later : "Press Apply again to find out: it is never applied twice."}`;
  const NOT_YET = "The scene changed since this preview. Nothing was applied.";
  const means = changed && !stale ? whatItMeans(proposal, operations.length === 1 ? `${operations[0].objectName}: ${operations[0].changes.map(changeText).join(", ")}` : `${operations.length} changes.`, past.known) : null;
  const preview = planning ? `Working on “${asking.body.instruction}”. You can keep editing.`
    : applying ? "Applying…"
    : !proposal ? ""
    : unanswered && !doubted ? lost
    : folded ? "The proposal waits in this session, and is checked again when you come back."
    : unseen ? "Reading the scene as it is now. Apply is off until it is here."
    : changed ? [means ? `Checked on revision ${proposal.revision}: ${means.said}.` : NOT_YET, waiting && later].filter(Boolean).join(" ")
    : answer ? answered
    : stale && operations.length ? NOT_YET
    : !operations.length ? (choice ? `Which one?${doubted ? under : " Nothing has changed yet."}` : "Nothing here can be applied. Nothing has changed.")
    : [proposal.rest ? "This part did not start." : "Preview. Nothing has changed yet.", waiting && later, single && `${selected[0].objectName}: ${selected[0].changes.map(changeText).join(", ")}`].filter(Boolean).join(" ");
  // An Undo can end while another preview is open: that is said too.
  const cut = offline && (sheet || !!text.trim() || !!proposal) && "No connection. Asking and Apply wait for it; what you typed is kept, and you can still edit by hand.";
  const held = !cut && talk?.unsaved && `What you typed is not saved in the session yet: it is kept on this page. ${talk.unsaved}`;
  const said = planning || applying ? [preview, heard].filter(Boolean).join(" ") : [outcome?.text, cut, held, heard, preview].filter(Boolean).join(" ");
  const reject = () => {
    if (session && proposal?.saved) {
      // Decided in the session, or it would be back with the next reading. One lost Apply is settled by it too.
      if (rejecting || applying || offline) return;
      setRejecting(true);
      return void session.reject(proposal.saved, changed ? "Rejected. Nothing was applied." : "Rejected. Nothing changed.").then(() => { setRejecting(false); sayResult(); });
    }
    reset();
    // What still waited under an answer says enough itself.
    onOutcome?.(under ? null : { text: unanswered ? "Closed. That request may already be applied: check the scene or Takes."
      : !operations.length ? "Closed. Nothing was applied." : stale ? "Rejected. Nothing was applied." : "Rejected. Nothing changed." });
    sayResult();
  };
  const discard = () => proposal?.saved ? reject() : reset();
  const stop = () => {
    cancel();
    if (!proposal) onOutcome?.({ text: session ? "Stopped waiting. Your text is kept, and the answer will be in this session." : "Stopped. Your text is kept." });
    if (document.activeElement !== input.current) sayResult();
  };
  const askAgain = (body: ProposeBody) => {
    send(body);
    sayResult();
  };
  /** The picker, then Voice, then a running request, then the card. With none of them, Escape is the Studio's. */
  const escapeBar = (e: KeyboardEvent) => {
    if (options > 0) setPickerClosed(true);
    else if (voice.current?.stop()) { /* The words stay in the field. */ }
    else if (planning) stop();
    else if (applying) { /* It cannot be taken back, so the card stays. */ }
    else if (proposal && !folded) reject();
    else if (error && !proposal) reset();
    else return input.current?.blur();
    e.stopPropagation();
    e.preventDefault();
  };
  // Beside what changed there is less room: a longer row would push that text over the scene.
  const tight = changed && !sheet;
  const decide = proposal && (
    <span className="ml-auto flex flex-wrap items-center justify-end gap-2">
      {selected.length > 0 && !stale && !unseen && <Button size="sm" variant="ghost" aria-label={original ? "Show the change" : "Show original"} onClick={() => setOriginal(!original)}>{original ? (tight ? "The change" : "Show the change") : tight ? "Original" : "Show original"}</Button>}
      {proposed && visitor?.start && <Button size="sm" variant="ghost" disabled={waiting || applying || rejecting} aria-label="Show it as a visitor" onClick={(e) => visitor.start!(proposed, e.currentTarget)}>{tight ? "Visitor" : "Show it as a visitor"}</Button>}
      {changed && stale && talk?.unchecked && <Button size="sm" variant="outline" disabled={offline} onClick={() => void session?.recheck()}>Check again</Button>}
      {(changed ? !stale && !!means && (proposal.verdict === "lost" || proposal.verdict === "ask-again") : stale || (proposal.saved && !operations.length)) && <Button size="sm" variant="outline" disabled={planning || rejecting || offline} onClick={() => askAgain(proposal.request)}>Ask again</Button>}
      <Button size="sm" variant="outline" disabled={applying || rejecting || (!!proposal.saved && offline)} onClick={reject}>{!proposal.saved && (unanswered || !operations.length) ? "Close" : "Reject"}</Button>
      {changed && operations.length > 0 && <Button size="sm" variant="outline" onClick={() => { setFoldedId(proposal.saved!); sayResult(); }}>Decide later</Button>}
      {operations.length > 0 && (
        <Button size="sm" disabled={!canApply} onClick={applySelected} aria-keyshortcuts="Control+Enter Meta+Enter">
          {means ? `Apply to revision ${proposal.revision}` : single || changed ? "Apply" : `Apply selected · ${selected.length}`} {!sheet && <kbd className="opacity-70">⌘⏎</kbd>}
        </Button>
      )}
    </span>
  );
  /** Both halves: what changed, and what the proposal means now. */
  const halves = changed && !folded && (
    <div data-testid="stale-proposal" className={cn("flex flex-wrap gap-x-6 gap-y-1", bar && !sheet && "max-h-[30dvh] overflow-y-auto xl:col-start-1 xl:row-span-2 xl:row-start-1")}>
      <WhatChanged scene={scene} since={since} past={past} sheet={sheet} beside />
      <section aria-labelledby={`${ids}-means`} className="min-w-0 flex-1 basis-72">
        <h3 id={`${ids}-means`} className={means && operations.length ? "text-primary" : "text-amber-700 dark:text-amber-400"}>{means?.title ?? (talk?.unchecked ? "Your proposal could not be checked" : "Checking your proposal")}</h3>
        <p className="[overflow-wrap:anywhere]">{means?.words ?? (offline ? "It is checked when the connection is back." : waiting ? "It is checked when your last edit is saved." : talk?.unchecked ?? "Its words are read again on the scene as it is now.")}</p>
        {!stale && !original && past.was.length > 0 && <p className="text-muted-foreground">White outline: the old {past.was.length > 1 ? `places of ${past.was.length} objects` : `place of ${past.was[0].name}`}.</p>}
      </section>
    </div>
  );
  const unfold = <Button size="sm" variant="outline" onClick={() => { setFoldedId(null); sayResult(); }}>Show it again</Button>;
  if (bar) return (
    <section
      ref={root}
      aria-label="Ask for a change"
      data-testid="ask-bar"
      // Low on purpose: with the size panel open 60% of the window stays clear scene (studio-guided.spec.ts).
      className={cn("bg-card px-3 py-1 font-mono text-xs [&_button]:min-h-9 touch:[&_button]:min-h-11", !sheet && "border-t", stale && "border-amber-700 dark:border-amber-400")}
      onFocus={() => { within.current = true; }}
      onBlur={(e) => { within.current = !e.target.isConnected || (e.target as HTMLButtonElement).disabled; }}
      onKeyDown={(e) => {
        // The preview dialog is outside this element, and keeps its own keys.
        if (!e.currentTarget.contains(e.target as Node)) return;
        if (e.key === "Escape") return escapeBar(e);
        if (proposal && (e.metaKey || e.ctrlKey) && e.key === "Enter") {
          e.preventDefault();
          applySelected();
        }
      }}
    >
      {session && conflict && <TwoTexts session={session} there={conflict.text} here={text} sheet={sheet} />}
      {proposal && !single && !folded && (rows.length > 0 || !proposal.message) && (
        <section aria-label="Proposed operations" className={cn("mb-1 flex flex-col border bg-background", !sheet && "max-h-[21dvh] min-h-24")}>
          {/* Focusable, so that the keyboard can scroll it when every row is blocked. */}
          <div tabIndex={0} role="group" aria-label="Proposed rows" className="min-h-0 flex-1 overflow-y-auto">
            {failed && <p className="px-2 pt-2 text-muted-foreground">Previous proposal · kept for “{proposal.request.instruction}”</p>}
            {rowList}
            {proposal.discarded > 0 && (
              <p className="px-2 text-muted-foreground">{proposal.discarded} call(s) did not match a tool and were dropped.</p>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t px-2 py-0.5">
            {operations.length > 0 && <span className="text-muted-foreground">{selected.length} of {operations.length} selected</span>}
            {priced && <CostLine amount={total} unit="credits" state="known" />}
            {decide}
          </div>
        </section>
      )}
      {error && (
        <div role="alert" className="mb-1 flex flex-wrap items-center gap-2 border border-destructive bg-background px-2 text-destructive">
          <span className="flex-1">
            {error}
            {failed ? ` · Nothing changed. Your text is kept${proposal ? " and the previous proposal is still above" : ""}.` : ""}
          </span>
          {failed && <Button size="sm" variant="outline" disabled={planning || offline} onClick={() => askAgain(failed)}>Ask again</Button>}
          {!proposal && <Button size="sm" variant="ghost" onClick={() => { reset(); input.current?.focus(); }}>Close</Button>}
        </div>
      )}
      {/* On a wide screen both halves are beside the status and the buttons, or they would take the scene's height. */}
      <div className={said ? cn("mb-1 flex flex-wrap items-center gap-2", halves && !sheet && "xl:grid xl:grid-cols-[minmax(0,1fr)_auto] xl:items-start xl:gap-x-6 xl:gap-y-0") : undefined}>
        {/* Always there: a live region added with its text is often not read. */}
        <div className={said ? cn("min-w-0 flex-[1_1_16rem]", halves && !sheet && "xl:contents") : undefined}>
          <p ref={status} role="status" tabIndex={-1} data-testid="ask-status" className={said ? cn("break-words", halves && !sheet && "xl:col-start-2 xl:row-start-1 xl:max-w-[34rem] xl:text-right") : "sr-only"}>{said}</p>
          {halves || (stale && operations.length > 0 && <WhatChanged scene={scene} since={since} past={past} sheet={sheet} />)}
        </div>
        {planning ? <Button size="sm" variant="outline" onClick={stop}>Stop</Button>
          : folded ? unfold
          : single || answer ? decide
          : !proposal && outcome && (<>
            {outcome.actions?.map((action) => <Button key={action.label} size="sm" variant="outline" onClick={action.run}>{action.label}</Button>)}
            <Button size="sm" variant="ghost" onClick={() => { onOutcome?.(null); input.current?.focus(); }}>Close</Button>
          </>)}
      </div>
      {exampleList && <div className="mb-2">{exampleList}</div>}
      {/* At large text the words take a line of their own, so that nothing lies over Ask. */}
      <div className={cn("relative flex items-center gap-2 large-text:items-end", sheet && "flex-wrap justify-end")}>
        {/* Over the scene, not in the flow: each letter typed would resize the canvas. A sheet scrolls, and would cut it off. */}
        <div className={sheet ? "order-1 basis-full" : "absolute inset-x-0 bottom-full z-30 max-h-[40dvh] overflow-y-auto"}>
          {options > 0 && optionList}
          {note && (
            <p id={noteId} data-testid={noteId}
              className={(focused || sheet) && !text && !proposal ? "border bg-background px-2 py-1" : "sr-only"}>
              {note} Type / for actions.
            </p>
          )}
        </div>
        <form
          className={cn("flex min-w-0 flex-1 items-center gap-2 large-text:flex-wrap large-text:gap-y-0", sheet && "basis-full")}
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <label id={`${ids}-label`} htmlFor={`${ids}-ask`} className={sheet ? "sr-only" : "shrink-0 text-muted-foreground"}>Ask for a change</label>
          <span className="flex min-w-0 flex-1 items-center gap-2 large-text:basis-[320px] large-text:flex-wrap large-text:justify-end">
            <span className="flex min-w-24 flex-1 border bg-background px-2">{field}</span>
            <AskVoice ref={voice} text={text} onText={(next) => { setText(next); setActive(0); }} offline={offline} asking={planning} onProblem={() => input.current?.focus()} onStatus={setHeard} />
            <Button type="submit" size="sm" variant="outline" disabled={!text.trim() || planning || applying || (offline && !text.startsWith("/"))}>Ask</Button>
          </span>
        </form>
        <WorkspaceEditDialog key={scene.id} scene={scene} />
      </div>
    </section>
  );

  // Here the card stays when the scene moves on, and Retry asks for a fresh preview.
  const moved = outdated && !!proposal && !planning && !changed;
  const complaint = error ?? (moved ? "The scene changed since this preview. Nothing was applied" : null);
  const again = failed ?? (moved ? proposal.request : null);
  const told = [outcome?.elsewhere && outcome.text, held].filter(Boolean).join(" ");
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
      {session && conflict && <TwoTexts session={session} there={conflict.text} here={text} sheet={false} />}
      {told && <p role="status" className="border bg-background/95 px-2 py-1">{told}</p>}
      {folded && <div className="flex flex-wrap items-center gap-2 border bg-background p-2 shadow-sm"><p role="status" className="min-w-0 flex-[1_1_16rem]">{preview}</p>{unfold}</div>}
      {halves && (
        <section aria-label="Proposed operations" className="space-y-2 border bg-background p-2 shadow-sm">
          <p role="status">{preview}</p>
          {halves}
          {rows.length > 1 && rowList}
          {decide}
        </section>
      )}
      {answer && !changed && !folded && (
        <section aria-label="Answer" className="space-y-2 border bg-background p-2 shadow-sm">
          <div className="flex flex-wrap items-center gap-2">
            <p role="status" className="min-w-0 flex-[1_1_16rem]">{answered}</p>
            <Button size="sm" variant="ghost" disabled={rejecting} onClick={() => { discard(); input.current?.focus(); }}>{proposal?.saved ? "Reject" : "Close"}</Button>
          </div>
          {exampleList}
        </section>
      )}
      {proposal && !changed && !folded && (rows.length > 0 || !proposal.message) && (
        <section aria-label="Proposed operations" className="border bg-background/95 shadow-sm">
          {again && (
            <p className="px-2 pt-2 text-muted-foreground">Previous proposal · kept for “{proposal.request.instruction}”</p>
          )}
          {rowList}
          {proposal.discarded > 0 && (
            <p className="px-2 text-muted-foreground">{proposal.discarded} call(s) did not match a tool and were dropped.</p>
          )}
          {operations.length > 0 && (
            <p className="px-2 pt-2 text-muted-foreground">
              {selected.length} of {operations.length} selected{priced && " · free rows are local edits; credits are charged only for regeneration"}
            </p>
          )}
          {applying || unanswered ? <p role="status" className="px-2" data-testid="apply-state">{applying ? "Applying…" : lost}</p> : selected.length > 0 && (
            <p className="px-2 text-muted-foreground" data-testid="ghost-legend">
              Dashed outlines in the viewport are proposed, not applied.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2 p-2 border-t">
            {priced && <CostLine amount={total} unit="credits" state="known" />}
            <Button size="sm" className="ml-auto" disabled={!canApply} onClick={applySelected} aria-keyshortcuts="Control+Enter Meta+Enter">
              <span>Apply selected</span> · {selected.length}
              <kbd className="ml-1 opacity-70">⌘⏎</kbd>
            </Button>
            <Button size="sm" variant="ghost" disabled={rejecting || (applying && !!proposal.saved)} onClick={() => {
              discard();
              if (unanswered && !proposal.saved) setError("The last Apply may have been carried out. Look at the scene and its jobs before you ask for it again.");
            }}>
              Discard
            </Button>
          </div>
        </section>
      )}
      {complaint && (
        <div role="alert" className="flex flex-wrap items-center gap-2 bg-background/95 border border-destructive p-2 text-destructive">
          <span className="flex-1">
            {complaint}
            {again ? ` · your text is kept${proposal ? " and the previous proposal is still above" : ""}.` : ""}
          </span>
          {again && (
            <Button size="sm" variant="outline" disabled={planning} onClick={() => send(again)}>
              Retry
            </Button>
          )}
        </div>
      )}
      {options > 0 && optionList}
      {note && (
        // Seen while an empty field has focus. A line that stayed would cover the cost and Dress
        // on a phone, and one that left as Apply takes the focus would move Apply from under the pointer.
        <p
          id={noteId}
          data-testid={noteId}
          className={focused && !text && !proposal ? "border bg-background/95 px-2 py-1" : "sr-only"}
        >
          {note} Type / for actions.
        </p>
      )}
      <div className="flex items-center gap-1 large-text:flex-wrap">
      <form
        className="flex min-w-0 flex-1 large-text:basis-72 items-center gap-2 border bg-background/95 px-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <span aria-hidden className="text-muted-foreground">›</span>
        {field}
        {planning && (
          <span role="status" className="truncate max-w-[50%]">
            Reading “{asking.body.instruction}”… · Esc cancels
          </span>
        )}
        {!planning && (
          <span className="hidden xl:inline text-[11px] text-muted-foreground" data-testid="command-rail-hint">
            @ object · / action · ↑ ↓ choose
          </span>
        )}
        <Button type="submit" size="sm" variant="ghost" disabled={!text.trim() || planning || applying}>
          Send <kbd className="ml-1 text-muted-foreground">⏎</kbd>
        </Button>
      </form>
      <WorkspaceEditDialog key={scene.id} scene={scene} />
      </div>
    </div>
  );
});
