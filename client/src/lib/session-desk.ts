/**
 * One conversation on one scene, as this page holds it (#1368, #1389). The
 * session on the server has the question, the answer, the waiting proposal and
 * the unsent text; this sends them, one step ahead of what is saved.
 *
 * It lives beside the query cache, not in a component: an answer or a save that
 * comes after the person went to another session or page still lands in the
 * conversation it belongs to. In memory only, and per account. What no session
 * has yet would be lost by a reload, so the browser asks first.
 */
import { useEffect, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { Applied, Asked, ProposeBody, RailMemory, RailOutcome, RailRow } from "@/components/studio/command-rail";
import { viewportBridge, type ViewOverride } from "@/components/studio/viewport-bridge";
import { lockedOperationTypes, type Scene, type SceneOp } from "@shared/scene";
import type { MessageList, OpenSession } from "@shared/session-api";
import type { SeatAt, Session, SessionDraft, SessionMessage, SessionProposal } from "@shared/sessions";
import { apiRequest } from "./queryClient";
import { errorStatus } from "./request-reason";
import { nothingFocused } from "./return-focus";
import { viewFrom } from "./seat-view";
import { sessionReason } from "./sessions";
import { uuid } from "./uuid";

/** Every request of an account shares one limit, so typing is saved in steps. */
const SAVE_EVERY = 2_000, TRY_AGAIN = 10_000, TITLE = 200;
/** The most a question can have (askInput). */
export const LONGEST_QUESTION = 2_000;

export interface DeskState {
  /** Null until the first question of a scene opened without a session. */
  sessionId: string | null;
  title: string | null;
  /** Why the session in the address is not the one used here. "unread": nobody could say yet. */
  problem: "missing" | "archived" | "elsewhere" | "unread" | null;
  /** What was typed in another window or on another device, while something else was typed here. */
  conflict: SessionDraft | null;
  /** Why the typed text could not be saved. It is tried again. */
  unsaved: string | null;
  /** Why the proposal could not be checked on the scene as it is now. */
  unchecked: string | null;
  outcome: RailOutcome | null;
  /** The answer whose seat the scene is seen from now. */
  seated: string | null;
}
/** The parts of the server's answers that a screen reads. */
interface Checked { proposal: SessionProposal; check: { answer: Asked["verdict"]; revision: number; message: string | null; rows: RailRow[] } }
interface Answer { answer: SessionMessage | null; waiting: Checked | null }
type Typed = Pick<SessionDraft, "text" | "refs">;

const BLANK = { text: "", mentions: [], proposal: null, checked: new Set<number>(), applying: false, unanswered: false, outdated: false, error: null, failed: null, asked: null, asking: null, show: () => {} };
const NO_PROPOSAL = { proposal: null, checked: new Set<number>(), unanswered: false, outdated: false, error: null, failed: null };
const same = (a: Typed, b: Typed) => a.text === b.text && JSON.stringify(a.refs) === JSON.stringify(b.refs);
/** The rows that can be applied: chosen, until the person says otherwise. */
export const applicable = (rows: RailRow[]) => new Set(rows.flatMap((r) => (r.kind === "operation" ? [r.index] : [])));
/** The refusals of a session have a code beside their sentence. */
const refusal = (e: unknown) => /"problem":"([\w-]+)"/.exec((e as Error).message)?.[1];
const named = (question: string) => (question.charAt(0).toUpperCase() + question.slice(1)).slice(0, TITLE);
/** A request that no session has yet, typed before the payment page opened in this tab. */
const LEFT_TEXT = "scenographist.left-request";
export const SHOW_WORST = "Show the worst seat";
const MOVED = " The scene has changed since then.";
export const messagesKey = (sessionId: string) => [`/api/sessions/${sessionId}/messages`];

export class SessionDesk {
  readonly key = uuid();
  readonly memory: { current: RailMemory | null } = { current: null };
  state: DeskState;
  /** The session asked for, also when it cannot be used: it may come back. */
  asked: string | null;
  private listeners = new Set<() => void>();
  /** Sent until a session is confirmed, so that a lost answer starts one and not two. */
  private starting: { operationId: string; projectId: string; sceneId: string; title: string } | null = null;
  /** The text as the server has it; null until it was read. */
  private base: SessionDraft | null = null;
  /** Saves with no answer: one of them may be what the server has now. */
  private sent: Typed[] = [];
  private saving = false;
  /** Words that this tab keeps while the payment page is open. */
  private left = "";
  private timer?: ReturnType<typeof setTimeout>;
  private syncing: Promise<void> | null = null;
  /** Counts what this page asked, so that an older reading of the session does not undo it. */
  private turn = 0;
  /** What was asked here: the proposals that came of it, and the words of a question while no answer came. */
  private own = new Set<string>();
  private seen = "";
  private checking: Promise<void> | null = null;
  /** Each object changed by hand on this page, and the revision that its last such edit was saved as. */
  private byHand = new Map<string, number>();
  /** The proposal that one of them set aside, and the name of the object. */
  private aside: { proposal: SessionProposal; name: string } | null = null;
  /** The last answer that was read from the scene, as it is said here, and the revision it was read from. */
  private told: { text: string; revision: number } | null = null;

  constructor(private client: QueryClient, public scene: Scene, asked: string | null, private moveTo: (sessionId: string) => void) {
    this.asked = asked;
    this.state = { sessionId: asked, title: null, problem: null, conflict: null, unsaved: null, unchecked: null, outcome: null, seated: null };
  }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => void this.listeners.delete(listener); };
  get = () => this.state;
  private set(change: Partial<DeskState>) {
    this.state = { ...this.state, ...change };
    this.listeners.forEach((listener) => listener());
  }
  tell = (outcome: RailOutcome | null) => {
    if (outcome === this.state.outcome) return;
    this.set({ outcome });
    // Its way back went with what was said before.
    this.getUp();
  };
  dismiss = () => this.set({ problem: null });

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    return (await apiRequest(method, `/api/sessions${path}`, body)).json();
  }
  /** Into the rail on screen, or for the next one. */
  private change(change: Partial<RailMemory>) {
    this.memory.current = { ...BLANK, ...this.memory.current, sceneId: this.scene.id, ...change };
    this.memory.current.show(this.memory.current);
  }
  /** The conversation and the lists have something new. */
  moved = () => {
    const id = this.state.sessionId;
    if (id) void this.client.invalidateQueries({ queryKey: messagesKey(id) });
    void this.client.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === "string" && q.queryKey[0].startsWith("/api/sessions?") });
  };

  /** The session is not for this page any more. What was typed stays, and the next question starts a new one. */
  private leave(problem: "missing" | "archived" | "elsewhere") {
    this.base = null;
    this.sent = [];
    this.seen = "";
    // The proposal waits in that session: it cannot be applied from here.
    if (waitingId(this.memory.current)) this.change({ ...NO_PROPOSAL, asked: null });
    // Said once: it is asked for again each time the person comes back, in case it can be used after all.
    this.set({ sessionId: null, title: null, problem: this.state.sessionId ? problem : this.state.problem, conflict: null, unsaved: null, unchecked: null });
  }
  private refused(e: unknown) {
    if (!this.state.sessionId) return;
    if (errorStatus(e) === 404) this.leave("missing");
    else if (refusal(e) === "archived") this.leave("archived");
  }

  /* ------------------------------------------------- asking and deciding */

  private async start(question: string): Promise<string> {
    const { projectId, id: sceneId } = this.scene;
    const input = this.starting ??= { operationId: uuid(), projectId, sceneId, title: named(question) };
    let session: Session;
    try {
      ({ session } = await this.call<{ session: Session }>("POST", "", input));
    } catch (e) {
      // A refusal made none. Anything else may have, and is found by sending the same again.
      if ([400, 404, 409].includes(errorStatus(e) ?? 0)) this.starting = null;
      throw e;
    }
    this.starting = null;
    this.asked = session.id;
    this.seen = session.lastActiveAt;
    this.base ??= { version: 0, text: "", refs: [] };
    this.moveTo(session.id);
    this.set({ sessionId: session.id, title: session.title, problem: null });
    this.typed();
    return session.id;
  }

  /** The same `operationId` gives the saved answer. */
  async ask(body: ProposeBody, operationId: string): Promise<Asked> {
    this.turn++;
    this.own.add(body.instruction);
    try {
      const id = this.state.sessionId ?? await this.start(body.instruction);
      for (let tries = 1; ; tries++) {
        const { answer, waiting } = await this.call<Answer>("POST", `/${id}/ask`, { operationId, text: body.instruction, mentions: body.mentions, selection: body.selection ?? [] });
        if (waiting || answer) this.own.delete(body.instruction);
        if (waiting) {
          this.own.add(waiting.proposal.id);
          return this.proposed(waiting);
        }
        if (answer) {
          const said = await this.beside(this.answered(answer, body), id), seat = answer.event?.kind === "answer" && answer.event.seat;
          if (seat && !waitingId(this.memory.current)) this.offer(seat, answer.id);
          return said;
        }
        // Another request still reads it, such as one whose answer was lost.
        if (tries === 5) throw new Error("Your question is saved, and its answer is not there yet. Ask again to see it.");
        await new Promise((resolve) => setTimeout(resolve, SAVE_EVERY));
      }
    } catch (e) {
      this.refused(e);
      throw e;
    } finally {
      this.turn++;
      this.moved();
    }
  }
  /** What waited here may be decided by now, by an Apply whose answer was lost or in another window: only the session knows. */
  private async beside(answer: Asked, sessionId: string): Promise<Asked> {
    const shown = waitingId(this.memory.current);
    if (!shown) return answer;
    try {
      const { proposal } = await this.call<OpenSession>("GET", `/${sessionId}`);
      if (proposal?.id === shown) return { ...answer, waits: true };
    } catch {
      return answer;
    }
    this.tell({ elsewhere: true, text: "The change that waited here was decided. The conversation says how." });
    void this.client.invalidateQueries({ queryKey: ["/api/scenes", this.scene.id], exact: true });
    return { ...answer, waits: false, settled: true };
  }
  async apply(proposalId: string, revision: number): Promise<Applied> {
    this.turn++;
    try {
      const { applied } = await this.call<{ applied: Applied }>("POST", `/${this.state.sessionId}/proposal/apply`, { proposalId, revision });
      // The rail empties its field on this answer: a reload must not bring the words back.
      setTimeout(this.save);
      return applied;
    } catch (e) {
      this.refused(e);
      this.change({ applying: false });
      // Decided somewhere else, or refused: what waits now is asked for once this answer is shown.
      if (errorStatus(e) === 409) setTimeout(() => void this.sync());
      throw e;
    } finally {
      this.turn++;
      this.moved();
    }
  }
  /** False when it still waits. `said`: how it ended, in the words of what was on screen. */
  async reject(proposalId: string, said: string): Promise<boolean> {
    this.turn++;
    const gone = () => { if (waitingId(this.memory.current) === proposalId) this.change({ ...NO_PROPOSAL, asked: null }); };
    try {
      await this.call("POST", `/${this.state.sessionId}/proposal/reject`, { proposalId });
      gone();
      this.tell({ text: said });
      return true;
    } catch (e) {
      this.refused(e);
      if (errorStatus(e) !== 409 || !this.state.sessionId) {
        this.change({ error: `It still waits. ${sessionReason(e)}`, failed: null });
        return false;
      }
      gone();
      this.tell({ text: sessionReason(e) });
      void this.client.invalidateQueries({ queryKey: ["/api/scenes", this.scene.id], exact: true });
      setTimeout(() => void this.sync());
      return true;
    } finally {
      this.turn++;
      this.moved();
    }
  }

  /** What the waiting proposal means on the scene as it is now, when the scene moved on under it. */
  recheck = (): Promise<void> => this.checking ??= this.check().finally(() => { this.checking = null; });
  private async check() {
    const id = this.state.sessionId, shown = this.memory.current?.proposal;
    if (!id || !shown?.saved) return;
    // A question asked in the meantime takes nothing from the answer, as long as the same proposal is shown.
    // An Apply does: what comes of it is said first, and the rail then has it checked again.
    const current = () => { const now = this.memory.current; return now?.proposal === shown && !now.applying && !now.unanswered; };
    if (this.state.unchecked) this.set({ unchecked: null });
    let checked: Checked;
    try {
      checked = await this.call<Checked>("POST", `/${id}/proposal/recheck`, { proposalId: shown.saved });
    } catch (e) {
      this.refused(e);
      // Decided in the meantime: what the session has now says so.
      if (errorStatus(e) === 409) await this.sync();
      if (current()) this.set({ unchecked: sessionReason(e) });
      return;
    }
    if (!current() || (await this.setAside(checked)) || !current()) return;
    const proposal = this.proposed(checked);
    this.change({ proposal, checked: applicable(proposal.rows), outdated: false });
  }
  /** Edits by hand, once they are saved: one of the object that a proposal is about sets that proposal aside. */
  edited = (ops: SceneOp[], revision: number) => ops.forEach((op) => {
    // Renaming, hiding or locking it is no other answer to what was asked.
    if ("id" in op && (lockedOperationTypes.has(op.type) || op.type === "set material")) this.byHand.set(op.id, revision);
  });
  /** True when the proposal does not wait any more. */
  private async setAside({ proposal }: Checked): Promise<boolean> {
    const id = proposal.calls.map((call) => String(call.input.id)).find((about) => (this.byHand.get(about) ?? 0) > proposal.baseRevision);
    if (!id) return false;
    const name = [...this.scene.objects, ...(this.memory.current?.proposal?.objects ?? [])].find((o) => o.id === id)?.name ?? "The object";
    this.aside = { proposal, name };
    const turn = ++this.turn;
    let asked: boolean;
    try {
      await this.call("POST", `/${this.state.sessionId}/proposal/reject`, { proposalId: proposal.id, outcome: "set-aside" });
      asked = turn !== this.turn;
    } catch (e) {
      this.refused(e);
      // Without an answer it may be set aside all the same, and the next reading then says so.
      if (errorStatus(e)) this.aside = null;
      if (errorStatus(e) === 409) await this.sync();
      return false;
    } finally {
      this.turn++;
      this.moved();
    }
    const shown = this.memory.current?.proposal;
    if (waitingId(this.memory.current) !== proposal.id) return true;
    const { said, back } = this.wasAside({ proposal, name });
    // What was asked in the meantime stays, with its answer or the reason why it has none.
    this.change({ ...(!asked && { ...NO_PROPOSAL, asked: null }), proposal: shown && !shown.saved ? { ...shown, behind: undefined } : null, checked: new Set(), ...back });
    this.tell({ elsewhere: true, text: said });
    return true;
  }
  /** How that is said, and the words for the field when it is empty: it can be typed in until the answer comes. */
  private wasAside({ proposal: { words, mentions }, name }: { proposal: SessionProposal; name: string }): { said: string; back: Partial<RailMemory> } {
    const kept = this.now().text.trim();
    return {
      said: `${name} was changed by hand. The proposal was made for how it was before, so it was set aside. ${!kept || kept === words ? "Your words are in the field, to ask again." : "Your words are in the conversation."}`,
      back: kept ? {} : { text: words, mentions: this.names({ text: words, refs: mentions.map((ref) => ({ kind: "object", id: ref })) }) },
    };
  }
  private proposed({ proposal, check }: Checked): Asked {
    const rows = check.rows, idle = rows.every((r) => r.kind === "operation" && !r.changes.length);
    const shown = this.memory.current?.proposal, before = shown?.saved === proposal.id ? shown : shown?.behind?.saved === proposal.id ? shown.behind : null;
    // Checked on a revision that this page does not show yet.
    if (check.revision > this.scene.revision) void this.client.invalidateQueries({ queryKey: ["/api/scenes", this.scene.id], exact: true });
    return {
      revision: check.revision, discarded: 0, saved: proposal.id, objects: before?.objects ?? this.scene.objects,
      since: proposal.baseRevision, verdict: check.answer, then: this.scene.revision === proposal.baseRevision ? this.scene.objects : before?.then,
      rows: check.message || idle ? [] : rows,
      message: check.message ?? (idle ? "The scene is already like that." : null),
      request: { instruction: proposal.words, mentions: proposal.mentions, ...(proposal.selection.length && { selection: proposal.selection }) },
    };
  }
  /** An answer with nothing to apply. The rules put their examples on lines of their own, and the objects to choose from in `refs`. */
  private answered({ text, event, refs }: SessionMessage, request: ProposeBody): Asked {
    const lines = text.split("\n"), example = (line: string) => /^"(.+)"$/.exec(line)?.[1];
    const candidates = event?.kind !== "question" ? [] : refs.flatMap((ref) => {
      const object = this.scene.objects.find((o) => o.id === ref.id);
      return object ? [{ id: object.id, name: object.name }] : [];
    });
    const settled = event?.kind === "proposal" && event.outcome, read = event?.kind === "answer" ? event : null;
    const message = settled ? `${text}: this was ${settled.replace("-", " ")} already.` : lines.filter((line) => !example(line)).join(" ") + (read ? ` Read from revision ${read.revision}.${this.scene.revision > read.revision ? MOVED : ""}` : "");
    if (read) this.told = { text: message, revision: read.revision };
    return {
      revision: this.scene.revision, discarded: 0, request, objects: this.scene.objects,
      rows: candidates.length ? [{ kind: "choice", phrase: request.instruction, question: text, candidates }] : [],
      message,
      // What changed is said in it, so that nothing has would be wrong beside it.
      settled: !!settled || !!read,
      examples: lines.flatMap((line) => example(line) ?? []),
    };
  }

  /* ------------------------------------------------- answers about seats */

  /** Its button goes where the simple Studio has those of an outcome. The full workspace keeps the answer on a card, and the conversation has the button. */
  private offer(seat: SeatAt, id: string, tries = 40) {
    setTimeout(() => {
      // The rail shows it a moment after it is answered.
      const text = this.told?.text;
      if (!text || this.memory.current?.proposal?.message !== text) { if (tries) this.offer(seat, id, tries - 1); return; }
      if (!document.querySelector('[data-testid="ask-bar"]')) return;
      // At once, or the same words would be read out twice.
      flushSync(() => {
        this.tell({ text, actions: [{ label: SHOW_WORST, run: () => this.sit(seat, id) }] });
        this.change({ proposal: null, asked: null });
      });
    }, 25);
  }
  /** Shows the scene from a seat, until the person goes back, asks for something else, or the scene changes. */
  sit = (seat: SeatAt, id: string) => {
    const view = viewFrom(this.scene, seat), focused = document.activeElement;
    if (!view) return this.tell({ text: "That seat is not in the scene any more." });
    const over: ViewOverride & { leave: () => void } = { ...view, restore: true, leave: () => this.stand(seat, id, over) };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || document.querySelector('[role$="dialog"][data-state="open"]')) return;
      event.preventDefault();
      event.stopPropagation();
      over.leave();
    };
    const outcome: RailOutcome = { text: `You see the scene from ${view.label!.replace("Row", "row")}.`, actions: [{ label: "Back to your view", run: over.leave }] };
    // This leaves another seat first, so what is there now is the person's own, or a seat they took in the Sightlines panel.
    this.tell(outcome);
    over.before = viewportBridge.get().view;
    viewportBridge.setView(over);
    window.addEventListener("keydown", escape, true);
    // A walk or a panel can take the view as well.
    const watch = viewportBridge.subscribe(() => {
      if (viewportBridge.get().view === over) return;
      watch();
      window.removeEventListener("keydown", escape, true);
      this.set({ seated: null, ...(this.state.outcome === outcome && { outcome: null }) });
    });
    this.set({ seated: id });
    this.refocus(focused);
  };
  private stand(seat: SeatAt, id: string, over: ViewOverride) {
    if (viewportBridge.get().view !== over) return;
    const focused = document.activeElement;
    viewportBridge.setView(over.before ?? null);
    this.tell({ text: "Back to the view you had.", actions: [{ label: SHOW_WORST, run: () => this.sit(seat, id) }] });
    this.refocus(focused);
  }
  /** Out of the seat, with nothing said: something else is. */
  getUp = () => { if (this.state.seated) viewportBridge.setView(viewportBridge.get().view?.before ?? null); };
  /** The button that was pressed gives way to another one in its place. */
  private refocus(pressed: Element | null) {
    const beside = pressed?.parentElement;
    requestAnimationFrame(() => { if (nothingFocused()) (beside?.isConnected ? beside : document.querySelector('[data-testid="ask-bar"]'))?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true }); });
  }
  /** After each saved change: what was read before it says so, and nobody stays in a seat that may have moved. */
  sceneMoved = () => {
    const { told } = this, shown = this.memory.current?.proposal;
    this.getUp();
    if (!told || this.scene.revision <= told.revision || told.text.endsWith(MOVED)) return;
    const text = told.text + MOVED;
    this.told = { ...told, text };
    if (shown?.message === told.text) this.change({ proposal: { ...shown, message: text } });
    if (this.state.outcome?.text === told.text) this.set({ outcome: { ...this.state.outcome, text } });
  };

  /* --------------------------------------------------------- the session */

  /** What waits, what was typed elsewhere, and whether the session is still there. */
  sync = (): Promise<void> => this.syncing ??= this.read().finally(() => { this.syncing = null; });
  private async read(again = false): Promise<void> {
    const id = this.asked, { turn } = this;
    if (!id) return;
    let open: OpenSession, draft: SessionDraft;
    try {
      [open, { draft }] = await Promise.all([this.call<OpenSession>("GET", `/${id}`), this.call<{ draft: SessionDraft }>("GET", `/${id}/draft`)]);
    } catch (e) {
      if (this.asked !== id) return;
      if (errorStatus(e) === 404) this.leave("missing");
      // Read before, it goes on with what it has.
      else if (!this.base) this.set({ problem: "unread" });
      return;
    }
    if (this.asked !== id) return;
    const { session } = open;
    if (session.sceneId !== this.scene.id) return this.leave("elsewhere");
    if (session.state === "archived") return this.leave("archived");
    const first = !this.seen;
    this.set({ sessionId: id, title: session.title, problem: null });
    this.take(draft);
    if (session.lastActiveAt === this.seen) return;
    try {
      if (turn === this.turn && !(await this.adopt(open, first))) return;
      if (this.seen) this.moved();
      this.seen = session.lastActiveAt;
    } catch (e) {
      // An apply that was never answered is completed by the check, and then nothing waits.
      if (errorStatus(e) === 409 && !again) return this.read(true);
      this.set({ problem: "unread" });
    }
  }
  /** Shows what waits in the session. False while this page is in the middle of something: then its own answer says more. */
  private async adopt({ session, proposal }: OpenSession, first: boolean): Promise<boolean> {
    const { turn } = this, busy = () => turn !== this.turn || !!this.memory.current?.applying || !!this.memory.current?.unanswered || !!this.memory.current?.asking;
    if (busy()) return false;
    const shown = waitingId(this.memory.current), change: Partial<RailMemory> = {};
    const waits = proposal && proposal.id !== shown ? this.proposed(await this.call<Checked>("POST", `/${session.id}/proposal/recheck`, { proposalId: proposal.id })) : null;
    // Only on the way in: later, what the person closed stays closed.
    const newest = first && !this.memory.current?.proposal && session.lastActiveAt !== session.createdAt
      ? (await this.call<MessageList>("GET", `/${session.id}/messages?limit=2`)).items : [];
    if (busy()) return false;
    const now = this.memory.current?.proposal ?? null, open = now && !now.saved ? now : null;
    if (waits) Object.assign(change, NO_PROPOSAL, { proposal: open ? { ...open, behind: waits } : waits, checked: applicable(waits.rows) });
    else if (!proposal && shown) Object.assign(change, NO_PROPOSAL, { proposal: open && { ...open, behind: undefined } });
    // Set aside here, and the answer to that was lost.
    const aside = !proposal && this.aside?.proposal.id === shown ? this.wasAside(this.aside) : null;
    if (aside) Object.assign(change, aside.back);
    if (shown && proposal?.id !== shown)
      this.tell({ elsewhere: true, text: aside ? aside.said : proposal ? this.own.has(proposal.id) || this.own.has(proposal.words) ? "The answer to your last question came: the change waits here now." : "Another change was asked for in another window, and waits here now." : "The change that waited here was decided in another window. The conversation says how." });
    const last = newest.at(-1), question = last?.role === "user" ? last : newest.at(-2);
    if (last && question?.role === "user") {
      const asked = { instruction: question.text, mentions: question.refs.map((ref) => ref.id) };
      if (last === question && question.operationId) Object.assign(change, { error: "Your last question has no answer yet.", failed: asked, asked, sentAs: { key: JSON.stringify(asked), operationId: question.operationId } });
      else if (last.event?.kind === "question") Object.assign(change, { proposal: { ...this.answered(last, asked), ...(waits && { behind: waits }) }, asked });
    }
    if (Object.keys(change).length) this.change(change);
    return true;
  }

  /* ----------------------------------------------------- the unsent text */

  private now(): Typed {
    const { text, mentions } = this.memory.current ?? BLANK;
    return { text, refs: mentions.filter((m: { name: string }) => text.includes(`@${m.name}`)).slice(0, 50).map((m: { id: string }) => ({ kind: "object" as const, id: m.id, sceneId: this.scene.id })) };
  }
  // While a save has no answer, nobody knows that the server still has the old text.
  private isSaved = (now = this.now()) => (this.base ? !this.sent.length && same(now, this.base) : !now.text);
  /** Words that no server has. */
  unsaved = () => {
    const now = this.now();
    return !!now.text.trim() && now.text !== this.left && !this.isSaved(now);
  };
  /** Before the payment page opens in this tab. Without a session no server has the words, so the tab keeps them for this account. */
  leaveToPay = (account: string) => {
    const { text, mentions } = this.memory.current ?? BLANK;
    if (this.state.sessionId || !text.trim()) return void this.save();
    try {
      sessionStorage.setItem(LEFT_TEXT, JSON.stringify({ account, scene: this.scene.id, session: this.asked, text, mentions }));
      this.left = text;
    } catch { /* Storage is off: the browser asks before it leaves. */ }
  };
  private forget() {
    this.left = "";
    try { sessionStorage.removeItem(LEFT_TEXT); } catch { /* Storage is off. */ }
  }
  /** Back from it: only the words, and nothing is sent. */
  back(account: string) {
    try {
      const left = JSON.parse(sessionStorage.getItem(LEFT_TEXT) ?? "null") as { account: string; scene: string; session: string | null; text: string; mentions: { id: string; name: string }[] } | null;
      if (left?.account !== account || left.scene !== this.scene.id) return;
      // The same address again, whose session cannot be used. Another session does not get these words.
      if (this.asked && this.asked !== left.session) return;
      this.forget();
      this.change({ text: left.text, mentions: left.mentions });
    } catch { /* The same. */ }
  }
  /** After each change of the field. */
  typed = () => {
    // Back on this same page, and other words since: what the tab kept is old.
    if (this.left && this.left !== this.now().text) this.forget();
    if (!this.state.sessionId || this.timer || this.isSaved()) return;
    this.later(SAVE_EVERY);
  };
  private later(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(this.save, ms);
  }
  save = async (): Promise<void> => {
    const id = this.state.sessionId, now = this.now();
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!id || this.saving || this.state.conflict || this.isSaved(now)) return;
    if (!this.base) {
      await this.sync();
      if (!this.base && this.state.sessionId) this.later(TRY_AGAIN);
      return;
    }
    this.saving = true;
    this.sent.push(now);
    let wait = SAVE_EVERY;
    try {
      const { draft } = await this.call<{ draft: SessionDraft }>("PUT", `/${id}/draft`, { version: this.base.version, ...now });
      if (id !== this.state.sessionId) return;
      this.base = draft;
      this.sent = [];
      if (this.state.unsaved) this.set({ unsaved: null });
    } catch (e) {
      const status = errorStatus(e);
      if (id !== this.state.sessionId) return;
      if (refusal(e) === "conflict") await this.call<{ draft: SessionDraft }>("GET", `/${id}/draft`).then(({ draft }) => this.take(draft), () => { wait = TRY_AGAIN; });
      else {
        this.refused(e);
        if (!this.state.sessionId) return;
        this.set({ unsaved: sessionReason(e) });
        // The same words would be refused again.
        if (status && status < 500 && ![401, 408, 429].includes(status)) wait = 0;
        else wait = TRY_AGAIN;
      }
    } finally {
      this.saving = false;
    }
    if (wait && !this.timer && !this.isSaved()) this.later(wait);
  };
  /** The text as the server has it now, beside what is typed here. */
  private take(server: SessionDraft) {
    const before = this.base, mine = this.now();
    if (before && server.version <= before.version) return;
    // This page's own save, whose answer is late or was lost: what is here now is newer, also when it is empty.
    if (this.sent.some((typed) => same(typed, server))) {
      this.settle(server);
      return this.typed();
    }
    // Only when both hold words, and they differ, is there something to choose.
    const mineIsOld = !mine.text.trim() || (before && !this.sent.length && same(mine, before));
    if (mineIsOld || same(mine, server)) {
      this.settle(server);
      if (!same(mine, server)) this.change({ text: server.text, mentions: this.names(server) });
    } else if (!server.text.trim() || (before && same(server, before))) {
      this.settle(server);
      this.typed();
    } else this.set({ conflict: server });
  }
  private settle(server: SessionDraft) {
    this.base = server;
    this.sent = [];
    this.set({ conflict: null, unsaved: null });
  }
  private names = ({ text, refs }: Typed) => this.scene.objects.filter((o) => refs.some((ref) => ref.id === o.id) && text.includes(`@${o.name}`)).map(({ id, name }) => ({ id, name }));
  /** The person's choice between the two texts. */
  choose(which: "here" | "there") {
    const there = this.state.conflict;
    if (!there) return;
    this.settle(there);
    if (which === "there") this.change({ text: there.text, mentions: this.names(there) });
    else void this.save();
  }
}
/** The proposal of the session that the rail has, also under an answer that came after it. */
const waitingId = (rail: RailMemory | null) => rail?.proposal?.saved ?? rail?.proposal?.behind?.saved ?? null;

const desks = new WeakMap<QueryClient, Map<string, SessionDesk>>();
/** The conversation that an address names. A session belongs to an account, and is asked about one scene. */
export function sessionDesk(client: QueryClient, account: string, scene: Scene, asked: string | null): SessionDesk {
  let all = desks.get(client);
  if (!all) {
    const made = all = new Map<string, SessionDesk>();
    desks.set(client, made);
    window.addEventListener("beforeunload", (event) => {
      if (!Array.from(made.values()).some((desk) => desk.unsaved())) return;
      made.forEach((desk) => void desk.save());
      event.preventDefault();
      event.returnValue = "";
    });
  }
  const known = all, key = (session: string | null) => JSON.stringify([account, scene.id, session]);
  let desk = known.get(key(asked));
  if (!desk) {
    // Under its new name too, until the address has it: the rail and its field stay as they are.
    desk = new SessionDesk(client, scene, asked, (id) => known.set(key(id), desk!));
    known.set(key(asked), desk);
    desk.back(account);
  } else if (asked && asked === desk.state.sessionId) {
    known.forEach((other, name) => { if (other === desk && name !== key(asked)) known.delete(name); });
  }
  desk.scene = scene;
  return desk;
}

/** The one with this key, for what the page shows of it elsewhere. */
export const deskOf = (client: QueryClient, key: string | undefined) => Array.from(desks.get(client)?.values() ?? []).find((desk) => desk.key === key);

const NEVER = () => () => {};
/** The conversation on screen. It is read when it opens, and when the person comes back to this window. */
export function useSessionDesk(account: string | undefined, scene: Scene | undefined, asked: string | null) {
  const client = useQueryClient();
  const desk = account && scene ? sessionDesk(client, account, scene, asked) : null;
  const state = useSyncExternalStore(desk?.subscribe ?? NEVER, () => desk?.state ?? null);
  useEffect(() => {
    if (!desk) return;
    const look = () => void (document.visibilityState === "hidden" ? desk.save() : desk.sync().then(() => { if (desk.get().unchecked) void desk.recheck(); return desk.save(); }));
    look();
    window.addEventListener("focus", look);
    window.addEventListener("online", look);
    document.addEventListener("visibilitychange", look);
    return () => {
      window.removeEventListener("focus", look);
      window.removeEventListener("online", look);
      document.removeEventListener("visibilitychange", look);
      desk.getUp();
      void desk.save();
    };
  }, [desk]);
  useEffect(() => desk?.sceneMoved(), [desk, scene?.revision]);
  return { desk, session: state };
}
