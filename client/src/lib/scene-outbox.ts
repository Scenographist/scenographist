import type { QueryClient } from "@tanstack/react-query";
import { applyOps, operationSchema, type Scene, type SceneLog, type SceneOp } from "@shared/scene";
import { ASSUMED_SIZES_KEY } from "@shared/assumed-sizes";
import { carryMounted } from "@shared/lens/stage/mounting";
import { apiRequest } from "./queryClient";
import { errorStatus, serverReason } from "./request-reason";
import { boundHistory, historyOps, objectSnapshot, type SceneHistory } from "./scene-history";

/**
 * Studio edits on their way to the server. An edit shows at once and is sent
 * in order, one at a time. If the reply is lost it stays on screen, held:
 *
 * - The server accepts a batch only at its exact base revision, so sending the
 *   same batch at the same base again can never apply it twice. If the scene
 *   has moved on, the operation log says whether that revision was this edit.
 * - A held edit is sent again only after checking that the browser is signed
 *   in to the account that made it.
 * - If somebody else's revision came first, theirs is shown and the edit
 *   waits as a conflict until the person chooses.
 *
 * It lives beside the query cache, not in a component, so leaving Studio for
 * another page keeps held edits, and the status bar on every page says how they
 * ended. A reload would lose them: beforeunload warns.
 */
export type HoldReason = "offline" | "signin" | "account" | "server";
export interface RefusedEdit {
  ops: SceneOp[];
  /** The server's reason, without the status prefix. */
  message: string;
  time: string;
  /** How many edits went with it, when more than one was waiting. */
  edits?: number;
}
export interface EditConflict {
  /** One entry per edit, in the order they were made. */
  batches: SceneOp[][];
  /** Why the last "Save my changes" could not be done. */
  problem?: string;
}
export interface OutboxState {
  history: SceneHistory | null;
  refused: RefusedEdit | null;
  conflict: EditConflict | null;
  /** Edits not confirmed by the server. */
  count: number;
  /** Why they are not being saved right now; null while saving normally. */
  held: HoldReason | null;
  /** The server or connection sentence for the hold; empty when none was given. */
  holdMessage: string | null;
  saving: boolean;
}
interface Item {
  /** What is sent: the edit and what follows from it on the scene it was made on. */
  ops: SceneOp[];
  /** The edit as asked for, worked out again if it has to go onto a newer scene. */
  asked: SceneOp[];
  owner: string | null;
  /** Told which revision the edit became. */
  saved?: Saved;
  /** History before this edit, put back if it is refused. */
  history: SceneHistory | null;
}
/** An edit that was not saved, for the status bar on another page. */
export interface Unseen {
  id: string;
  title: string;
  kind: "conflict" | "refused";
  count: number;
  /** The server's reason for a refusal. */
  reason: string;
  dismiss: () => void;
}
type Saved = (revision: number) => void;
type Report = (message: string, failed?: boolean) => void;

const AUTH = ["/api/auth/user"];
const RETRY_MS = [2000, 4000, 8000, 15000, 30000];
const canonical = (ops: SceneOp[]) => JSON.stringify(ops.map((op) => operationSchema.parse(op)));
/** Whether the log's entry for this revision is this very batch. */
function logged(log: unknown, revision: number, ops: SceneOp[]) {
  const entry = Array.isArray(log) ? (log as SceneLog[]).find((row) => row.revision === revision) : undefined;
  try { return !!entry && canonical(entry.ops) === canonical(ops); } catch { return false; }
}

/** Null for a real refusal; otherwise why the edit has to wait. */
export function holdReason(error: unknown): HoldReason | null {
  const status = errorStatus(error);
  if (status === undefined) return "offline";
  if (status === 401) return "signin";
  return status >= 500 || status === 408 || status === 429 ? "server" : null;
}

export class SceneOutbox {
  private items: Item[] = [];
  /** Undo and redo steps among them. */
  private steps = new WeakSet<Item>();
  /** The last scene the server confirmed; set while items wait. */
  private confirmed: Scene | null = null;
  private held: HoldReason | null = null;
  private holdMessage: string | null = null;
  /** Check account and revision before sending, as after any interruption. */
  private verify = false;
  private conflict: (EditConflict & { owner: string | null; saved: (Saved | undefined)[] }) | null = null;
  private refused: RefusedEdit | null = null;
  private history: SceneHistory | null = null;
  private running: Promise<void> | null = null;
  private admitting: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private attempts = 0;
  private abandoned = false;
  private listening = false;
  private listeners = new Set<() => void>();
  private reporters = new Set<Report>();
  private title = "";
  private state: OutboxState = { history: null, refused: null, conflict: null, count: 0, held: null, holdMessage: null, saving: false };

  constructor(private client: QueryClient, readonly id: string, private changed: () => void) {}

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => void this.listeners.delete(listener); };
  snapshot = () => this.state;
  private emit() {
    this.state = { history: this.history, refused: this.refused, conflict: this.conflict, count: this.items.length, held: this.held, holdMessage: this.holdMessage, saving: this.items.length > 0 && !this.held };
    for (const listener of Array.from(this.listeners)) listener();
    this.surface();
  }
  /** What a reload would lose, and what the status bar has to say. */
  private surface() {
    this.listen(this.items.length > 0 || !!this.conflict || (!!this.refused && !this.reporters.size));
    this.changed();
  }
  /** Edits that ended unsaved while their scene was not open to show it. */
  unseen(): Unseen | null {
    if (this.reporters.size) return null;
    const about = { id: this.id, title: this.title };
    if (this.conflict) return { ...about, kind: "conflict", count: this.conflict.batches.length, reason: "", dismiss: this.dismissConflict };
    if (this.refused) return { ...about, kind: "refused", count: this.refused.edits ?? 1, reason: this.refused.message, dismiss: this.dismissRefused };
    return null;
  }
  /** Studio shows this scene: its own banners carry conflicts and refusals. */
  watch(reporter: Report) {
    this.reporters.add(reporter);
    this.surface();
    return () => {
      this.reporters.delete(reporter);
      this.leave();
      this.surface();
    };
  }
  private get key() { return ["/api/scenes", this.id]; }
  private get shown() { return this.client.getQueryData<Scene>(this.key); }
  private get account() { return this.client.getQueryData<{ id?: string } | null>(AUTH)?.id ?? null; }
  private report(message: string, failed = false) { for (const reporter of Array.from(this.reporters)) reporter(message, failed); }

  /** What a snapshot read should put in the cache: unsaved edits stay on screen. */
  read(incoming: Scene): Scene {
    const current = this.shown;
    if (this.items.length && this.confirmed) {
      if (this.held && incoming.revision > this.confirmed.revision) void this.retry();
      return current ?? this.withPending(this.confirmed);
    }
    return current && current.revision > incoming.revision ? current : incoming;
  }
  get busy() { return this.items.length > 0; }

  /** History belongs to one revision; anyone else's newer revision ends it. */
  prune() {
    if (this.items.length || !this.history || this.shown?.revision === this.history.revision) return;
    this.history = null;
    this.emit();
  }
  /** Undo steps and a refusal already shown end with the visit; unsaved edits stay. */
  private leave() {
    const history = this.items.length ? this.history : null;
    if (history === this.history && !this.refused) return;
    this.history = history;
    this.refused = null;
    this.emit();
  }
  dismissRefused = () => { this.refused = null; this.emit(); };

  edit(ops: SceneOp[], saved?: Saved) { return this.admit(() => ops, "edit", carryMounted, saved); }
  /** Send a batch worked out from one exact revision, or refuse it if the scene has moved on or has unsaved edits. */
  editAt(revision: number, ops: SceneOp[]) {
    return this.admit((scene) => {
      if (scene.revision !== revision || this.items.length) throw new Error("The scene changed before this could be saved. Nothing was applied");
      return ops;
    }, "edit", carryMounted);
  }
  travel(direction: "undo" | "redo") {
    return this.admit((scene) => {
      const target = (direction === "undo" ? this.history?.past : this.history?.future)?.at(-1);
      return target && this.history?.revision === scene.revision ? historyOps(scene.objects, target) : [];
    }, direction);
  }

  private async admit(make: (scene: Scene) => SceneOp[], direction: "edit" | "undo" | "redo", complete = (_: Scene, ops: SceneOp[]) => ops, saved?: Saved) {
    // A redo is worked out from the scene its undo leaves, whether or not that
    // undo has been saved yet.
    await this.inOrder(async () => {
      if (!this.shown || this.held === "account") return;
      await this.client.cancelQueries({ queryKey: this.key });
      const scene = this.shown;
      if (!scene) return;
      let ops: SceneOp[] = [];
      try {
        ops = make(scene);
        if (!ops.length) return;
        const asked = ops;
        ops = complete(scene, asked);
        const next = applyOps(scene, ops);
        const unchanged = JSON.stringify(next.objects) === JSON.stringify(scene.objects);
        // Enter then blur commits one field twice; the edit already waiting has it.
        if (this.items.length && unchanged && JSON.stringify(next.settings) === JSON.stringify(scene.settings)) return;
        if (!this.items.length) this.confirmed = scene;
        this.title = scene.title;
        this.items.push({ ops, asked, owner: this.account, saved, history: this.history });
        this.record(scene, ops, direction, unchanged);
        this.client.setQueryData(this.key, next);
        if (direction !== "edit") this.steps.add(this.items[this.items.length - 1]);
      } catch (error) {
        const message = serverReason(error instanceof Error ? error.message : "Edit refused");
        this.refused = { ops, message, time: new Date().toISOString() };
        this.report(message, true);
      }
      this.emit();
    });
    if (this.items.length && !this.held) await this.drain();
  }
  /** Changes to the queue happen strictly in the order asked for. */
  private inOrder(change: () => Promise<void>) {
    const done = this.admitting.then(change);
    this.admitting = done.catch(() => {});
    return done;
  }
  private record(scene: Scene, ops: SceneOp[], direction: "edit" | "undo" | "redo", unchanged: boolean) {
    // Accepting a size leaves every object as it was, so the steps before it still fit.
    if (ops.some((op) => op.type === "set scene setting" && op.key !== ASSUMED_SIZES_KEY)) { this.history = null; return; }
    const valid = this.history?.revision === scene.revision ? this.history : null;
    const past = [...(valid?.past ?? [])], future = [...(valid?.future ?? [])];
    if (direction === "undo") { past.pop(); future.push(objectSnapshot(scene.objects)); }
    else if (direction === "redo") { future.pop(); past.push(objectSnapshot(scene.objects)); }
    else if (!unchanged) { past.push(objectSnapshot(scene.objects)); future.length = 0; }
    this.history = boundHistory({ sceneId: this.id, revision: scene.revision, past, future });
  }

  /** Try held edits again now. */
  retry = async () => {
    if (!this.held || !this.items.length) return;
    await this.drain();
  };
  /** Give up on edits that are not saved, and show the server's scene. */
  discard = async () => {
    // A try already under way finishes first: it may just have been saved.
    this.abandoned = true;
    if (this.running) return this.running;
    this.drop();
    await this.client.invalidateQueries({ queryKey: this.key });
  };
  private drop() {
    this.abandoned = false;
    if (!this.items.length) return;
    this.history = this.items[0].history;
    if (this.confirmed) this.show(this.confirmed);
    this.items = [];
    this.confirmed = null;
    this.release();
  }
  /** Put the edits that met a newer revision on top of the scene now shown. */
  resolveConflict = async () => {
    await this.inOrder(async () => {
      await this.client.cancelQueries({ queryKey: this.key });
      const conflict = this.conflict, scene = this.shown;
      if (!conflict || !scene || this.items.length) return;
      try {
        // Whatever the other revision hung on a bar follows it too.
        let next = scene;
        const items = conflict.batches.map((asked, i): Item => {
          const ops = carryMounted(next, asked);
          next = applyOps(next, ops);
          return { ops, asked, owner: conflict.owner, saved: conflict.saved[i], history: null };
        });
        this.confirmed = scene;
        this.items = items;
        this.conflict = null;
        this.history = null;
        this.verify = true;
        this.client.setQueryData(this.key, next);
      } catch (error) {
        this.conflict = { ...conflict, problem: serverReason(error instanceof Error ? error.message : "") };
      }
      this.emit();
    });
    if (this.items.length && !this.held) await this.drain();
  };
  dismissConflict = () => { this.conflict = null; this.emit(); };

  private drain(): Promise<void> {
    if (this.running) return this.running;
    const run = (async () => {
      // Let `running` be set before the first send, which may be immediate.
      await Promise.resolve();
      while (this.items.length && !this.abandoned && (await this.step()));
      this.running = null;
      if (this.abandoned) this.drop();
      this.emit();
      if (!this.items.length) await this.client.invalidateQueries({ queryKey: this.key });
    })();
    this.running = run;
    this.emit();
    return run;
  }
  /** Handle the oldest edit. False when it has to wait. */
  private async step(): Promise<boolean> {
    const item = this.items[0], checking = this.verify;
    if (checking) {
      const blocked = await this.checkAccount(item);
      if (blocked) return this.hold(blocked);
      const outcome = await this.reconcile(item);
      if (outcome !== "send") return outcome === "settled";
    }
    try {
      const response = await apiRequest("POST", `/api/scenes/${this.id}/ops`, { baseRevision: this.confirmed!.revision, ops: item.ops });
      this.accept(await response.json() as Scene);
      return true;
    } catch (error) {
      const reason = holdReason(error);
      const message = serverReason(error instanceof Error ? error.message : "Edit refused");
      if (reason) {
        if (!checking) this.report(message, true);
        this.hold(reason, message);
        // The server may have saved it before the reply was lost: look at once.
        return reason !== "signin" && !checking && (await this.reconcile(item)) === "settled";
      }
      // The revision moved between the check and the send: that may be this
      // very edit, sent earlier and slow to arrive. Without a check somebody
      // else's came first, and the edit waits for a choice (#552). An undo
      // does not: its values are from before theirs.
      if (errorStatus(error) === 409 && (checking || !this.items.some((waiting) => this.steps.has(waiting)))) {
        const outcome = await this.reconcile(item);
        // The same edit, but theirs: not for this person to undo.
        if (!checking && outcome === "settled") this.history = null;
        if (outcome !== "send") return outcome === "settled";
      }
      this.refuse(message);
      return true;
    }
  }
  private async checkAccount(item: Item): Promise<HoldReason | null> {
    try {
      const user = await (await apiRequest("GET", AUTH[0])).json() as { id?: string };
      // The status bar's own account check may still hold the expiry.
      if (this.client.getQueryState(AUTH)?.error) void this.client.invalidateQueries({ queryKey: AUTH });
      return item.owner && user.id === item.owner ? null : "account";
    } catch (error) {
      return holdReason(error) ?? "server";
    }
  }
  /** Compare the server's revision with the one this edit was made on. */
  private async reconcile(item: Item): Promise<"send" | "settled" | "wait"> {
    const base = this.confirmed!.revision;
    try {
      const latest = await (await apiRequest("GET", `/api/scenes/${this.id}`)).json() as Scene;
      if (latest.revision <= base) return "send";
      const log: unknown = await (await apiRequest("GET", `/api/scenes/${this.id}/ops?since=${base}`)).json();
      const ours = logged(log, base + 1, item.ops);
      if (ours && (latest.revision === base + 1 || this.items.length === 1)) this.accept(latest);
      else {
        if (ours) this.items.shift()!.saved?.(base + 1);
        this.meet(latest);
      }
      return "settled";
    } catch (error) {
      const reason = holdReason(error);
      if (reason) { this.hold(reason, serverReason(error instanceof Error ? error.message : "")); return "wait"; }
      this.refuse(serverReason(error instanceof Error ? error.message : ""));
      return "settled";
    }
  }

  private withPending(scene: Scene) { return this.items.reduce((next, item) => applyOps(next, item.ops), scene); }
  /** Never replace a newer scene that arrived meanwhile. */
  private show(scene: Scene) {
    const current = this.shown;
    this.client.setQueryData(this.key, current && current.revision > scene.revision ? current : scene);
  }
  private accept(scene: Scene) {
    const item = this.items.shift()!;
    item.saved?.(this.confirmed!.revision + 1);
    // Undo steps are whole objects from before this edit. If somebody else's
    // revision is in here too, stepping back would undo theirs as well.
    if (scene.revision !== this.confirmed!.revision + 1) {
      this.history = null;
      for (const waiting of this.items) waiting.history = null;
    }
    this.confirmed = this.items.length ? scene : null;
    try { this.show(this.withPending(scene)); } catch { this.show(scene); }
    if (this.history) this.history = { ...this.history, revision: scene.revision };
    for (const waiting of this.items) if (waiting.history) waiting.history = { ...waiting.history, revision: scene.revision };
    this.refused = null;
    this.release(this.items.length > 0 && this.verify);
    this.report(item.ops.map((op) => op.type).join(", "));
  }
  /** Later edits were made on top of the refused one, so they go with it. */
  private refuse(message: string) {
    const edits = this.items.length, ops = this.items.flatMap((item) => item.ops), history = this.items[0].history, scene = this.confirmed!;
    this.items = [];
    this.confirmed = null;
    this.history = history;
    this.show(scene);
    this.refused = { ops, message, time: new Date().toISOString(), edits };
    this.release();
    this.report(message, true);
  }
  private meet(latest: Scene) {
    this.conflict = { batches: [...(this.conflict?.batches ?? []), ...this.items.map((item) => item.asked)], owner: this.items[0].owner,
      saved: [...(this.conflict?.saved ?? []), ...this.items.map((item) => item.saved)] };
    this.items = [];
    this.confirmed = null;
    this.history = null;
    this.show(latest);
    this.release();
    this.report("Not saved: the scene changed while the edit was waiting", true);
  }
  private release(verify = false) {
    this.held = null;
    this.holdMessage = null;
    this.verify = verify;
    this.attempts = 0;
    clearTimeout(this.timer);
    this.emit();
  }
  private hold(reason: HoldReason, message = ""): false {
    this.held = reason;
    if (message) this.holdMessage = message;
    this.verify = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.retry(), RETRY_MS[Math.min(this.attempts++, RETRY_MS.length - 1)]);
    // The status bar asks the person to sign in once its own check says so.
    if (reason === "signin" && !this.client.getQueryState(AUTH)?.error) void this.client.invalidateQueries({ queryKey: AUTH });
    this.emit();
    return false;
  }

  private onReturn = () => { if (document.visibilityState !== "hidden") { this.attempts = 0; void this.retry(); } };
  private onUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
  private listen(on: boolean) {
    if (on === this.listening) return;
    this.listening = on;
    const change = on ? "addEventListener" : "removeEventListener";
    window[change]("online", this.onReturn);
    window[change]("focus", this.onReturn);
    document[change]("visibilitychange", this.onReturn);
    window[change]("beforeunload", this.onUnload as EventListener);
  }
}

class Outboxes {
  private scenes = new Map<string, SceneOutbox>();
  private listeners = new Set<() => void>();
  private waiting: SceneOutbox | null = null;
  private ended: Unseen | null = null;
  constructor(private client: QueryClient) {}
  for(id: string) {
    let box = this.scenes.get(id);
    if (!box) this.scenes.set(id, box = new SceneOutbox(this.client, id, this.changed));
    return box;
  }
  /** Scenes with edits that are not saved, or that were refused or met a conflict. */
  unsaved(match: (id: string) => boolean): SceneOutbox[] {
    return Array.from(this.scenes.values()).filter((box) => match(box.id) && (box.busy || !!box.snapshot().conflict));
  }
  private changed = () => {
    this.waiting = Array.from(this.scenes.values()).find((box) => box.snapshot().held) ?? null;
    this.ended = null;
    for (const box of Array.from(this.scenes.values())) this.ended ??= box.unseen();
    for (const listener of Array.from(this.listeners)) listener();
  };
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => void this.listeners.delete(listener); };
  /** The first scene with held edits, for the status bar on every page. */
  held = () => this.waiting;
  heldState = () => this.waiting?.snapshot() ?? null;
  /** Edits of a scene that is not open, which met a conflict or a refusal. */
  unseen = () => this.ended;
}
const outboxes = new WeakMap<QueryClient, Outboxes>();
export function sceneOutboxes(client: QueryClient) {
  let boxes = outboxes.get(client);
  if (!boxes) outboxes.set(client, boxes = new Outboxes(client));
  return boxes;
}
