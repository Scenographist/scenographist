import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Scene } from "@shared/scene";
import { reviewStops, type ReviewStopCarry } from "@shared/review-stops";
import { xrWorldFromSnapshot } from "@shared/xr/navigation";
import type { XrStage } from "@/lib/xr-present";
import { scoreOf } from "@shared/playback/score";
import type { ReviewCueAnchor } from "@shared/playback/review-pin";
import { ComparisonControls, useReviewComparison, type ReviewData } from "@/components/review/comparison";
import { CueComment, CueCommentPosition } from "@/components/review/cue-comment";
import { HeadsetReadiness } from "@/components/review/headset-readiness";
import { SiteReview } from "@/components/review/site-review";
import { JourneyWalkthrough, journeyOverview, journeyOverlay } from "@/components/review/journey";
import { StopComment, StopLabel } from "@/components/review/stop-comment";
import { CHOSE_VIEW, ReviewVisit } from "@/components/review/visit";
import type { VisitHandle } from "@/components/studio/visit-player";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { useIsMobile } from "@/hooks/use-mobile";
import { useShortcut, registerShortcut } from "@/lib/shortcuts";
import { CommandPalette } from "@/components/command-palette";
import { formatLength } from "@/lib/units";
import { OwnerMark } from "@/components/review/owner-thread";
import { mergeDecisions, supersedes } from "@/lib/review-thread-order";
import { savedClock, savedDetail } from "@/components/studio/saved-time";
import { clearPostedNote, COMMENT_LIMIT, FIELD_NOTES_KEY, readFieldNotes } from "@/components/studio/field-notes";
import { useSubmissionKey } from "@/components/review/submission-key";
import { ReviewSound } from "@/components/sound/review-sound";
import { livePose } from "@/lib/live-pose";
import {
  Viewport,
  type CameraPose,
  type ViewportMarker,
} from "@/components/studio/viewport";

type Vec3 = { x: number; y: number; z: number };
interface Thread {
  id: string;
  pinNumber: number | null;
  objectId: string | null;
  anchor: Vec3 | null;
  /** #138: the journey stop the thread is about, carried to the latest take. */
  stop?: ReviewStopCarry | null;
  playback?: ReviewCueAnchor | null;
  authorName: string;
  /** #1090: the signed-in owner wrote it. A typed name never sets this. */
  byOwner?: boolean;
  body: string;
  resolvedAt: string | null;
  createdAt: string;
  outOfDate: boolean;
  replies: { id: string; authorName: string; byOwner?: boolean; body: string }[];
}
interface Decision {
  decision: "approved" | "changes_requested";
  note: string | null;
  reviewerName: string;
  createdAt: string;
}
interface Peer {
  sid: string;
  name: string;
  camera: CameraPose | null;
}
type Failure = { status: number; message: string; passwordRequired?: boolean };

function frozenScore(scene: Scene) {
  const stored = scoreOf(scene);
  return stored.status === "ok" ? stored.score : null;
}

const grantKey = (token: string) => `review-grant:${token}`;

/**
 * The account-free review view (#19). Rendered outside the authenticated shell:
 * no navigation, no parameter panels, a read-only viewport over the take.
 */
export default function ReviewPage({ token }: { token: string }) {
  const [grant, setGrant] = useState(() => sessionStorage.getItem(grantKey(token)) ?? "");
  const [data, setData] = useState<ReviewData | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const call = useCallback(
    async (path: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      if (grant) headers.set("X-Review-Grant", grant);
      if (init.body) headers.set("Content-Type", "application/json");
      const res = await fetch(`/api/review/${encodeURIComponent(token)}${path}`, { ...init, headers, credentials: "omit" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok)
        throw {
          status: res.status,
          message: body.error ?? `Request failed (${res.status})`,
          passwordRequired: body.details?.passwordRequired,
        } as Failure;
      return body;
    },
    [token, grant],
  );
  useEffect(() => {
    let cancelled = false;
    call("")
      .then((d) => !cancelled && (setData(d), setFailure(null)))
      .catch((f: Failure) => !cancelled && setFailure(f));
    return () => {
      cancelled = true;
    };
  }, [call]);

  const refuse = useCallback((failure: Failure) => {
    setData(null);
    setFailure(failure);
    sessionStorage.removeItem(grantKey(token));
  }, [token]);

  if (failure?.passwordRequired)
    return (
      <PasswordGate
        error={grant ? failure.message : ""}
        onUnlock={async (password) => {
          const res = await fetch(`/api/review/${encodeURIComponent(token)}/unlock`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ password }),
          });
          const body = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(body.error ?? "Could not unlock");
          sessionStorage.setItem(grantKey(token), body.grant);
          setGrant(body.grant);
        }}
      />
    );
  if (failure)
    return (
      <Centered>
        <h1 className="text-lg font-medium">This review link can't be opened</h1>
        <p className="text-sm text-muted-foreground" role="alert">
          {failure.status === 404 ? "The link was not found. Check you copied all of it." : failure.message}
        </p>
        <p className="text-xs text-muted-foreground">
          Ask the person who shared it for a new link.
          {/* A closed live socket reports every reason as 410, so the reason decides: a link that was not found promises nothing. */}
          {failure.status === 410 && /revoked|expired/.test(failure.message) && " Comments and answers already given are kept."}
        </p>
      </Centered>
    );
  if (!data)
    return (
      <Centered>
        <p className="animate-pulse text-muted-foreground">Opening the take…</p>
      </Centered>
    );
  return <ReviewView token={token} grant={grant} data={data} call={call} onRefused={refuse} />;
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="min-h-screen flex flex-col items-center justify-center gap-2 p-6 text-center">{children}</div>;
}

function PasswordGate({ onUnlock, error }: { onUnlock: (p: string) => Promise<void>; error: string }) {
  const [password, setPassword] = useState("");
  const [state, setState] = useState<"idle" | "working">("idle");
  const [message, setMessage] = useState(error);
  return (
    <Centered>
      <form
        className="w-full max-w-xs space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          setState("working");
          try {
            await onUnlock(password);
          } catch (err) {
            setMessage(err instanceof Error ? err.message : "Could not unlock");
          }
          setState("idle");
        }}
      >
        <h1 className="text-lg font-medium">This review link has a password</h1>
        <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus aria-label="Password" />
        {message && (
          <p role="alert" className="text-sm text-destructive">
            {message}
          </p>
        )}
        <Button className="w-full" disabled={!password || state === "working"}>
          {state === "working" ? "Checking…" : "Open"}
        </Button>
      </form>
    </Centered>
  );
}

function ReviewView({
  token,
  grant,
  data,
  call,
  onRefused,
}: {
  token: string;
  grant: string;
  data: ReviewData;
  call: (path: string, init?: RequestInit) => Promise<any>;
  onRefused: (failure: Failure) => void;
}) {
  const mobile = useIsMobile();
  const reviewRoot = useRef<HTMLElement>(null);
  const viewportHost = useRef<HTMLDivElement>(null);
  const [viewportAspect, setViewportAspect] = useState(1);
  useEffect(() => {
    const host = viewportHost.current;if (!host || typeof ResizeObserver === 'undefined') return;
    const measure = () => {const box = host.getBoundingClientRect();if (box.width > 0 && box.height > 0) setViewportAspect(box.width / box.height);};
    const observer = new ResizeObserver(measure);observer.observe(host);measure();
    return () => observer.disconnect();
  }, [mobile]);
  const comparison = useReviewComparison(data, token);
  const displayed = comparison.value?.data ?? data;
  const sourceScore = useMemo(() => frozenScore(data.scene), [data.scene]);
  const comparedScore = useMemo(() => comparison.value ? frozenScore(displayed.scene) : null, [comparison.value, displayed.scene]);
  const [journeyId, setJourneyId] = useState<string | null>(() => reviewStops(data.scene)[0]?.id ?? null);
  const [focusVersion, setFocusVersion] = useState(0);
  // #138: the last stop chosen that exists in the source take. A comparison can
  // select a stop only the revised take has; the comment form keeps naming this
  // one meanwhile, and leaving the comparison returns the walkthrough to it.
  const sourceStopIds = useMemo(() => new Set(reviewStops(data.scene).map(s => s.id)), [data.scene]);
  const [sourceJourney, setSourceJourney] = useState(journeyId);
  const visit = useRef<VisitHandle>(null);
  // While a stop comment is being written the visit moves the view only: the comment stays on this stop.
  const writing = useRef(false), [writtenFor, setWrittenFor] = useState<string | null>(null);
  const onWriting = useCallback((now: boolean) => { writing.current = now;if (!now) setWrittenFor(null); }, []);
  const showJourney = useCallback((id: string) => {
    setJourneyId(id);if (sourceStopIds.has(id)) setSourceJourney(id);setStop(-1);setFocusVersion(v => v + 1);
  }, [sourceStopIds]);
  // What the reviewer chooses to look at stops the visit, or its next cue would take the view away.
  const selectJourney = useCallback((id: string) => { visit.current?.pause(CHOSE_VIEW);setWrittenFor(null);showJourney(id); }, [showJourney]);
  const selectViewpoint = useCallback((next: number | ((i: number) => number)) => { visit.current?.pause(CHOSE_VIEW);setStop(next); }, []);
  const displayedStops = useMemo(() => reviewStops(displayed.scene), [displayed.scene]);
  const selectedJourney = displayedStops.find(s => s.id === journeyId);
  const focusStopOnReturn = useRef(false);
  const returnToSource = () => { focusStopOnReturn.current = true;comparison.clear(); };
  const comparing = !!comparison.value, wasComparing = useRef(false);
  useEffect(() => {
    const ended = wasComparing.current && !comparing;
    wasComparing.current = comparing;
    if (!ended) return;
    // Return, cancel or an in-place revoke of the compared link all land here.
    const back = journeyId && sourceStopIds.has(journeyId) ? journeyId : sourceJourney;
    if (back !== journeyId) setJourneyId(back);
    setStop(-1);setFocusVersion(v => v + 1);
    const explicit = focusStopOnReturn.current;focusStopOnReturn.current = false;
    requestAnimationFrame(() => {
      const at = document.activeElement;
      // The return control has unmounted; otherwise leave focus where the reviewer put it.
      if (!explicit && at && at !== document.body) return;
      Array.from(document.querySelectorAll<HTMLButtonElement>('[data-review-stop]')).find(button => button.dataset.reviewStop === back)?.focus();
    });
  }, [comparing]); // only when a comparison ends
  const canComment = data.link.access === "comment";
  const [name, setName] = useState(() => localStorage.getItem("reviewer-name") ?? "");
  const [threads, showThreads] = useState<Thread[]>([]);
  // Counts the lists that arrived, so a read can tell that one overtook it.
  const listsArrived = useRef(0);
  const setThreads = useCallback((next: Thread[], overtaken = false) => {
    listsArrived.current += 1;
    showThreads((shown) => (supersedes(next, shown, overtaken) ? next : shown));
  }, []);
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [peers, setPeers] = useState<Record<string, Peer>>({});
  const [stop, setStop] = useState(-1);
  // Opened from Field's "Post to review" (#156): the note written there for this
  // object, read from this browser. Nobody else who opens the link has it.
  const [fieldNote, setFieldNote] = useState(() => {
    const objectId = new URLSearchParams(location.search).get("object");
    const text = objectId && canComment && data.scene.objects.some((o) => o.id === objectId && o.visible) ? readFieldNotes(data.scene.id)[objectId]?.trim() : "";
    return objectId && text ? { objectId, text, stored: text } : null;
  });
  const [draft, setDraft] = useState<{ objectId: string; anchor: Vec3; opened?: boolean; note?: boolean } | null>(() => fieldNote && { objectId: fieldNote.objectId, anchor: { x: 0, y: 0, z: 0 }, opened: true, note: true });
  // Kept here, not in the form: a phone's drawer takes the form away when it closes.
  const [pinText, setPinText] = useState(fieldNote?.text ?? "");
  const pinSubmission = useSubmissionKey();
  /** Typed text follows the pin to another object; a Field note stays with its own. */
  const openPin = (objectId: string, anchor: Vec3) => {
    if (draft?.objectId === objectId) { setDraft({ ...draft, anchor, opened: false }); return; }
    let text = pinText;
    if (draft?.note) { setFieldNote((note) => note && { ...note, text: pinText }); text = ""; }
    const note = fieldNote?.objectId === objectId && !text.trim();
    setPinText(note ? fieldNote.text : text);
    setDraft({ objectId, anchor, note });
  };
  // Posted, changed or removed in another tab: this one does not offer the old text.
  useEffect(() => {
    const follow = (event: StorageEvent) => {
      if (!fieldNote || (event.key !== null && !event.key.startsWith(FIELD_NOTES_KEY))) return;
      const stored = readFieldNotes(data.scene.id)[fieldNote.objectId]?.trim() ?? "", text = draft?.note ? pinText : fieldNote.text;
      if (stored === fieldNote.stored || text.trim() !== fieldNote.stored) return;
      setFieldNote(stored ? { ...fieldNote, text: stored, stored } : null);
      if (draft?.note) { setPinText(stored); if (!stored) setDraft(null); }
    };
    addEventListener("storage", follow);
    return () => removeEventListener("storage", follow);
  }, [fieldNote, draft, pinText, data.scene.id]);
  const [sheet, setSheet] = useState(() => !!fieldNote && !!name.trim());
  const [error, setError] = useState("");
  // The thread whose last write failed, so it can show the failure inline and
  // relabel its action "Retry"; decision failures stay in the header only.
  const [failedWrite, setFailedWrite] = useState<{ threadId: string; kind: "reply" | "resolve" | "reopen" | "pin"; message: string } | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const socket = useRef<WebSocket>();
  const cameraPose = useRef<CameraPose | null>(null);
  const objects = useMemo(() => new Map(data.scene.objects.map((o) => [o.id, o])), [data.scene]);
  const pinButton = useRef<HTMLButtonElement>(null);
  const commentsButton = useRef<HTMLButtonElement>(null), commentPane = useRef<HTMLDivElement>(null);
  // Closing a pin draft returns focus to the pin chooser instead of the page body.
  const closeDraft = useCallback(() => { setDraft(null); setPinText(""); pinSubmission.release(); }, [pinSubmission]);
  const hadDraft = useRef(false);
  useEffect(() => {
    const closed = hadDraft.current && !draft;
    hadDraft.current = !!draft;
    if (!closed) return;
    // The draft's form has unmounted, so its focus fell to the body.
    const at = document.activeElement;
    if (!at || at === document.body) pinButton.current?.focus();
  }, [draft]);
  const pinnable = useMemo(() => data.scene.objects.filter((o) => o.visible), [data.scene]);
  const journeyStops = useMemo(() => reviewStops(data.scene), [data.scene]);
  // "View in your space" only when dress stored a USDZ for an object in this
  // take: the picked object's own if it has one, otherwise the first.
  const arFile = (!comparison.value && draft && data.ar?.[draft.objectId]) || Object.values(displayed.ar ?? {})[0];
  const assetUrl = useCallback(
    (key: string) =>
      `/api/review/${encodeURIComponent(comparison.value?.token ?? token)}/assets/${key}${(comparison.value?.grant ?? grant) ? `?grant=${encodeURIComponent(comparison.value?.grant ?? grant)}` : ""}`,
    [token, grant, comparison.value],
  );

  useEffect(() => {
    localStorage.setItem("reviewer-name", name);
    // send() throws InvalidStateError while the socket is still connecting;
    // the socket sends the stored name itself once it opens (below).
    if (name.trim() && socket.current?.readyState === WebSocket.OPEN)
      socket.current.send(JSON.stringify({ type: "presence", name: name.trim() }));
  }, [name]);

  const refresh = useCallback(async () => {
    const asked = listsArrived.current;
    const body = await call("/comments");
    setThreads(body.threads, listsArrived.current !== asked);
    setDecisions((shown) => mergeDecisions(shown, body.decisions));
  }, [call, setThreads]);
  useEffect(() => {
    void refresh().catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load comments"));
  }, [refresh]);

  // Presence and live comment rows through the scene's Durable Object.
  useEffect(() => {
    let closed = false, dropped = false,
      timer: ReturnType<typeof setTimeout>;
    const connect = () => {
      const params = new URLSearchParams({ name: (localStorage.getItem("reviewer-name") ?? "").trim() });
      if (grant) params.set("grant", grant);
      const ws = new WebSocket(
        `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/review/${encodeURIComponent(token)}/live?${params}`,
      );
      socket.current = ws;
      // A name typed while this socket was connecting is not in its URL.
      ws.onopen = () => {
        const typed = (localStorage.getItem("reviewer-name") ?? "").trim();
        if (typed && typed !== params.get("name")) ws.send(JSON.stringify({ type: "presence", name: typed }));
        // The viewport reports a pose only while the camera moves. A pose from
        // before this socket opened, or from before a reconnect, is sent now.
        if (cameraPose.current) ws.send(JSON.stringify({ type: "presence", camera: cameraPose.current }));
        // Nobody sends again what was posted while this page was disconnected. If this read fails, the next connection asks again.
        if (dropped) { dropped = false; void refresh().catch(() => { dropped = true; }); }
      };
      ws.onmessage = (e) => {
        const event = JSON.parse(e.data);
        if (event.type === "presence-state")
          setPeers(Object.fromEntries(event.peers.map((p: Peer) => [p.sid, p])));
        else if (event.type === "presence") setPeers((p) => ({ ...p, [event.sid]: event }));
        else if (event.type === "leave")
          setPeers((p) => {
            const { [event.sid]: _gone, ...rest } = p;
            return rest;
          });
        else if (event.type === "comments") setThreads(event.threads);
        else if (event.type === "decision") setDecisions((d) => mergeDecisions(d, [event.decision]));
      };
      ws.onclose = (e) => {
        if (closed) return;
        if (e.code === 4403) onRefused({ status: 410, message: e.reason || "This review link has been revoked" });
        else { dropped = true; timer = setTimeout(connect, 2000); }
      };
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(timer);
      socket.current?.close();
    };
  }, [token, grant, onRefused, refresh, setThreads]);

  const onCamera = useCallback((camera: CameraPose) => {
    cameraPose.current = camera;
    if (socket.current?.readyState === WebSocket.OPEN)
      socket.current.send(JSON.stringify({ type: "presence", camera }));
  }, []);

  const stops = displayed.viewpoints;
  const headsetPosition = selectedJourney ? `Stop ${selectedJourney.number} · ${selectedJourney.zoneName}` : stops[stop]?.name ?? null;
  // #384: VR walks the take on screen, and starts at the stop or viewpoint chosen here.
  const xrStage = useRef<XrStage | null>(null);
  const xrStageNow = useCallback(() => xrStage.current, []);
  // The listener is the camera, also while two takes are compared.
  const readOnlyTake = !!comparison.value;
  const trackCamera = useCallback((camera: CameraPose) => { livePose.set(camera); if (!readOnlyTake) onCamera(camera); }, [readOnlyTake, onCamera]);
  const xrWorld = useMemo(() => xrWorldFromSnapshot(displayed.link.takeId ?? "", displayed.scene, displayed.viewpoints),
    [displayed.link.takeId, displayed.scene, displayed.viewpoints]);
  const xrOrigin = { stopId: selectedJourney?.id ?? null, viewpointId: selectedJourney ? null : stops[stop]?.id ?? null };
  const continueOnScreen = () => {
    const selected = reviewRoot.current?.querySelector<HTMLElement>("[data-review-stop][aria-current='step'], [data-review-viewpoint][aria-current='step']");
    (selected ?? viewportHost.current?.querySelector<HTMLElement>('[role="group"][aria-label="Scene viewport"]'))?.focus();
  };
  const go = useCallback(
    (delta: number) => {
      if (displayedStops.length) { const i = displayedStops.findIndex(s => s.id === journeyId);selectJourney(displayedStops[i < 0 ? 0 : (i + delta + displayedStops.length) % displayedStops.length].id); }
      else if (stops.length) selectViewpoint(i => i < 0 ? 0 : (i + delta + stops.length) % stops.length);
    },
    [stops.length, displayedStops, journeyId, selectJourney, selectViewpoint],
  );
  const prev = useCallback(() => go(-1), [go]);
  const next = useCallback(() => go(1), [go]);
  useShortcut({ id: "review-prev-stop", label: displayedStops.length ? "Previous journey stop" : "Previous viewpoint", key: "arrowleft", run: prev });
  useShortcut({ id: "review-next-stop", label: displayedStops.length ? "Next journey stop" : "Next viewpoint", key: "arrowright", run: next });
  // Number keys jump to the first nine stops. The review route renders outside
  // the app shell, so its own CommandPalette (in the header) dispatches them.
  useEffect(() => {
    const off = displayedStops.length ? displayedStops.slice(0, 9).map((s, i) =>
      registerShortcut({id: `review-stop-${i + 1}`, label: `Go to journey stop ${s.number}: ${s.zoneName}`, key: String(i + 1), run: () => selectJourney(s.id)})) : stops.slice(0, 9).map((s, i) =>
      registerShortcut({id: `review-stop-${i + 1}`, label: `Go to viewpoint: ${s.name}`, key: String(i + 1), run: () => selectViewpoint(i)}));
    return () => off.forEach((fn) => fn());
  }, [stops, displayedStops, selectJourney, selectViewpoint]);
  const toggleSheet = useCallback(() => setSheet((v) => !v), []);
  useEffect(
    () => (mobile ? registerShortcut({ id: "review-comments", label: "Show or hide comments", key: "c", run: toggleSheet }) : undefined),
    [mobile, toggleSheet],
  );
  const overlay = useMemo(() => journeyOverlay(displayed.scene, journeyId), [displayed.scene, journeyId]);
  const overview = journeyId && stop < 0 ? journeyOverview(displayed.scene, journeyId, viewportAspect) : null;
  const view = overview ? {...overview, key: `${displayed.link.takeId}:${journeyId}:${focusVersion}:${viewportAspect}`} : stops[stop] ? { ...stops[stop], key: `${displayed.link.takeId}:${stops[stop].id}:${stop}` } : undefined;

  const openCount = threads.filter((t) => !t.resolvedAt).length;
  const shown = showResolved ? threads : threads.filter((t) => !t.resolvedAt);
  const markers: ViewportMarker[] = [
    ...shown
      .filter((t) => !comparison.value && t.objectId && t.anchor)
      .map((t) => ({
        id: `pin-${t.id}`,
        kind: "pin" as const,
        label: `${t.pinNumber}${t.resolvedAt ? " · resolved" : t.outOfDate ? " · out of date" : ""}`,
        objectId: t.objectId,
        position: t.anchor!,
        tone: pinTone(t),
        onClick: () => setSheet(true),
      })),
    ...(!comparison.value && draft ? [{ id: "pin-draft", kind: "pin" as const, label: "new", objectId: draft.objectId, position: draft.anchor }] : []),
    ...Object.values(comparison.value ? {} : peers)
      .filter((p) => p.camera)
      .map((p) => ({ id: `peer-${p.sid}`, kind: "presence" as const, label: p.name, position: p.camera!.position })),
  ];

  const needName = !name.trim();
  async function post(path: string, body?: unknown, thread?: { threadId: string; kind: "reply" | "resolve" | "reopen" | "pin" }, key?: string) {
    setError("");
    setFailedWrite(null);
    try {
      return await call(path, {
        method: "POST",
        body: body === undefined ? undefined : JSON.stringify(body),
        // #138: names this submission, so a Retry replays instead of duplicating.
        headers: key ? { "Idempotency-Key": key } : undefined,
      });
    } catch (e) {
      const message = (e as Failure).message;
      if ((e as Failure).status === 410) onRefused(e as Failure);
      setError(message);
      if (thread) setFailedWrite({ ...thread, message });
      throw e;
    }
  }

  const header = (
    <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-3 py-2 shrink-0">
      <div className="min-w-0">
        <h1 className="font-medium truncate">{data.link.sceneName}</h1>
        <p className="text-xs text-muted-foreground font-mono">
          {data.link.takeName} · {new Date(data.link.takeDate).toLocaleDateString()} ·{" "}
          <span title="Pinned take · later edits don't appear">
            pinned<span className="sr-only"> take · later edits don't appear</span>
          </span>
          {!canComment && " · view only"}
        </p>
        {data.link.expiresAt && (
          <p className="text-xs text-muted-foreground">
            This link works until{" "}
            <time dateTime={data.link.expiresAt} title={savedClock(data.link.expiresAt)}>{savedDetail(data.link.expiresAt, undefined).brief}</time>
          </p>
        )}
      </div>
      <div className="flex-1" />
      <p className="text-xs text-muted-foreground" aria-live="polite" data-testid="presence-names">
        {Object.values(peers).length > 0 && `Also here: ${Object.values(peers).map((p) => p.name).join(", ")}`}
      </p>
      <Input
        className="h-8 w-40"
        placeholder="Your name"
        aria-label="Your name"
        value={name}
        maxLength={80}
        onChange={(e) => setName(e.target.value)}
      />
      <CommandPalette />
      {mobile && fieldNote && draft?.note && !sheet && (
        <div className="flex w-full flex-wrap items-center gap-2">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">Your note on {objects.get(fieldNote.objectId)?.name} is ready to post.{needName && " Type your name first."}</p>
          <Button size="sm" variant="outline" className="min-h-11" disabled={needName} onClick={() => setSheet(true)}>Open note</Button>
        </div>
      )}
      {error && (
        <div className="w-full flex flex-wrap items-center gap-2">
          <p role="alert" className="text-sm text-destructive">{error}</p>
          {mobile && failedWrite && !sheet && (
            <Button size="sm" variant="outline" className="h-7" onClick={() => setSheet(true)}>
              Open comments to retry
            </Button>
          )}
        </div>
      )}
    </header>
  );

  const journeyRow = <>
    {comparison.value && <div className="shrink-0 border-t px-3 py-2 text-xs font-mono" role="region" aria-label="Take comparison">
      <p>Source: {data.link.takeName} · revision {data.scene.revision}. Compared: {displayed.link.takeName} · revision {displayed.scene.revision}.</p>
      <p role="status">{selectedJourney ? `Compared stop ${selectedJourney.number} · ${selectedJourney.zoneName}. Source threads keep their original identity.` : journeyId ? 'This stop is absent from the compared take. Its source comment is preserved; choose another stop or return to source.' : 'Choose a numbered stop to compare.'}</p>
      <Button size="sm" variant="outline" className="min-h-11 mt-1" onClick={returnToSource}>Return to source take</Button>
    </div>}
    <JourneyWalkthrough scene={displayed.scene} selected={journeyId} onSelect={selectJourney} />
    {/* Two takes are two visits: the source take's keeps its place, stopped, while they are compared. */}
    <ReviewVisit ref={visit} scene={data.scene} mobile={mobile} off={comparing} covered={mobile && sheet}
      onStop={(id) => {
        if (writing.current) setWrittenFor((held) => held ?? sourceJourney);
        if (id !== journeyId || stop >= 0) showJourney(id);
      }} />
    <ComparisonControls state={{...comparison, clear: returnToSource}} />
  </>;

  const stopsRow = stops.length > 0 && (
    <nav
      aria-label="Guided viewpoints"
      className={`flex gap-2 p-2 border-t ${mobile ? "shrink-0 overflow-x-auto snap-x snap-mandatory" : "justify-center flex-wrap"}`}
    >
      {stops.map((s, i) => (
        <Button
          key={s.id}
          size="sm"
          variant={i === stop ? "default" : "outline"}
          aria-current={i === stop ? "step" : undefined}
          data-review-viewpoint={s.id}
          className={mobile ? "snap-start shrink-0" : ""}
          onClick={() => selectViewpoint(i)}
        >
          {s.name}
        </Button>
      ))}
      {!mobile && (
        <span className="self-center text-[11px] text-muted-foreground font-mono">
          ← → or 1–{Math.min(stops.length, 9)} move between stops
        </span>
      )}
    </nav>
  );

  const headset = displayed.link.takeId && <div className="relative flex shrink-0 border-t"><HeadsetReadiness takeName={displayed.link.takeName} position={headsetPosition} world={xrWorld} origin={xrOrigin} stage={xrStageNow} onContinue={continueOnScreen} />
    <SiteReview takeId={displayed.link.takeId} stage={xrStageNow} /></div>;

  const filterToggle = threads.some((t) => t.resolvedAt) && (
    <Button size="sm" variant="ghost" className="h-7 text-xs" aria-pressed={showResolved} onClick={() => setShowResolved((v) => !v)}>
      {showResolved ? "Hide resolved" : "Show resolved"}
    </Button>
  );
  const panelTitle = `Comments · ${openCount} open`;
  const threadList = (
    <div className="space-y-3 p-3">
      {comparison.value && <p className="text-xs font-mono">Source-take comments · return to source to write or decide. Stops match by their saved IDs.</p>}
      <fieldset disabled={!!comparison.value} className="min-w-0 space-y-3 border-0 p-0">
      {!mobile && (
        <div className="flex items-center gap-2">
          <h2 className="flex-1 text-sm font-medium">{panelTitle}</h2>
          {filterToggle}
        </div>
      )}
      {!canComment && <p className="text-xs text-muted-foreground font-mono">View-only link · comments are off</p>}
      {draft && (
        <PinDraft
          body={pinText}
          onBody={setPinText}
          submission={pinSubmission}
          fromField={draft.note}
          opened={draft.opened}
          objectName={objects.get(draft.objectId)?.name ?? draft.objectId}
          provenance={objects.get(draft.objectId)?.provenance}
          disabled={needName}
          submitter={[name.trim(), draft.objectId, draft.anchor]}
          onCancel={() => {
            // Not posted now: it stays a draft on this device, and is not put in another comment.
            if (draft.note) setFieldNote(null);
            closeDraft();
          }}
          onSubmit={async (body, key) => {
            const res = await post(
              "/comments",
              { authorName: name.trim(), body, objectId: draft.objectId, anchor: draft.anchor },
              { threadId: "draft", kind: "pin" },
              key,
            );
            setThreads(res.threads);
            if (draft.note && fieldNote) { clearPostedNote(data.scene.id, fieldNote.objectId, fieldNote.stored); setFieldNote(null); }
            closeDraft();
          }}
        />
      )}
      {canComment && pinnable.length > 0 && (
        <KeyboardPin objects={pinnable} initialObjectId={new URLSearchParams(location.search).get("object") ?? undefined} disabled={!!draft} buttonRef={pinButton} onPin={(objectId) => {
          // #137: the same draft a canvas pick opens, anchored at the object's origin.
          openPin(objectId, { x: 0, y: 0, z: 0 });
        }} />
      )}
      {canComment && (
        <StopComment
          stops={journeyStops}
          selectedId={writtenFor ?? sourceJourney}
          onWriting={onWriting}
          onSelect={selectJourney}
          disabled={needName}
          author={name.trim()}
          onPost={async (stopId, body, key) =>
            setThreads((await post("/comments", { authorName: name.trim(), body, stopId }, { threadId: "draft", kind: "pin" }, key)).threads)
          }
        />
      )}
      {canComment && sourceScore && (
        <CueComment
          score={sourceScore}
          disabled={needName || comparing}
          author={name.trim()}
          onPost={async (playback, body, key) =>
            setThreads((await post("/comments", { authorName: name.trim(), body, playback }, { threadId: "draft", kind: "pin" }, key)).threads)
          }
        />
      )}
      {threads.length === 0 && !draft && (
        <p className="text-sm text-muted-foreground">
          {canComment && pinnable.length ? "No comments yet. Click a surface or choose an object to drop a pin." : "No comments on this take."}
        </p>
      )}
      {threads.length > 0 && shown.length === 0 && !draft && (
        <p className="text-sm text-muted-foreground">No open comments. Every thread is resolved.</p>
      )}
      {shown.filter(t => !comparison.value || !journeyId || !t.stop || t.stop.id === journeyId).map((t) => {
        const object = t.objectId ? objects.get(t.objectId) : undefined;
        const failed = failedWrite?.threadId === t.id ? failedWrite : null;
        return (
          <article key={t.id} className="rounded border p-2 text-sm space-y-1">
            {/* Only the thread content fades when resolved; the error line and actions stay full contrast. */}
            <div className={`space-y-1 ${t.resolvedAt ? "opacity-60" : ""}`}>
              <header className="flex items-center gap-2 flex-wrap">
                <span className={`font-mono text-xs rounded-sm border px-1 ${PIN_TONE[pinTone(t)]}`} data-pin-tone={pinTone(t)}>
                  {t.pinNumber}
                </span>
                {t.stop && <><StopLabel stop={comparison.value ? {...t.stop, moved: false, removed: false} : t.stop} />{comparison.value && <p data-testid="compared-stop-thread" className="w-full text-xs font-mono">{displayedStops.some(s => s.id === t.stop!.id) ? `Compared take: stop ${displayedStops.find(s => s.id === t.stop!.id)!.number} · ${displayedStops.find(s => s.id === t.stop!.id)!.zoneName}` : 'Stop absent from compared take; source comment preserved.'}</p>}</>}
                {(t.objectId || (!t.stop && !t.playback)) && <span className="font-medium">{object?.name ?? t.objectId}</span>}
                {t.playback && <CueCommentPosition anchor={t.playback} source={sourceScore} comparison={comparing ? comparedScore : undefined} />}
                {object && <ProvenanceTag value={object.provenance} />}
                {t.outOfDate && <span className="text-[11px] font-mono text-amber-600">out of date</span>}
                {t.resolvedAt && <span className="text-[11px] text-muted-foreground">resolved</span>}
              </header>
              <p>
                <span className="text-muted-foreground">{t.authorName}: </span>
                {t.body}
              </p>
              {t.replies.map((r) => (
                <p key={r.id} className="pl-3 border-l">
                  {r.byOwner ? <><OwnerMark />{" "}</> : <span className="text-muted-foreground">{r.authorName}: </span>}
                  {r.body}
                </p>
              ))}
            </div>
            {failed && (
              <p className="text-xs text-destructive" data-testid="thread-write-error">
                {failed.kind === "reply" ? "Reply not saved" : failed.kind === "reopen" ? "Not reopened" : "Not resolved"} · {failed.message.replace(/\.$/, "")}.
                {failed.kind === "reply" && " Your text is kept below."}
              </p>
            )}
            {canComment && !t.resolvedAt && (
              <ReplyBox
                pin={t.pinNumber}
                disabled={needName}
                failed={failed?.kind === "reply"}
                author={name.trim()}
                onReply={async (body, key) =>
                  setThreads((await post("/comments", { authorName: name.trim(), body, parentId: t.id }, { threadId: t.id, kind: "reply" }, key)).threads)
                }
                onResolve={async () => setThreads((await post(`/comments/${t.id}/resolve`, undefined, { threadId: t.id, kind: "resolve" })).threads)}
              />
            )}
            {canComment && t.resolvedAt && (
              <ReopenButton
                pin={t.pinNumber}
                failed={failed?.kind === "reopen"}
                onReopen={async () => setThreads((await post(`/comments/${t.id}/reopen`, undefined, { threadId: t.id, kind: "reopen" })).threads)}
              />
            )}
          </article>
        );
      })}
      <ObjectList scene={displayed.scene} />
      </fieldset>
      <ReviewSound token={comparison.value?.token ?? token} grant={comparison.value?.grant ?? grant} takeId={displayed.link.takeId ?? ""} scene={displayed.scene} />
    </div>
  );

  const decisionBar = comparison.value ? (
    <div className="shrink-0 border-t p-2 text-xs font-mono text-muted-foreground" role="region" aria-label="Decision">Comparison is read only. Return to the source take to approve or request changes.</div>
  ) : !canComment ? (
    <div className="border-t p-2 text-right text-xs text-muted-foreground font-mono" role="region" aria-label="Decision">
      View-only link · approving and requesting changes are off. To comment or answer, ask for another link.
    </div>
  ) : (
    <DecisionBar
      disabled={needName || !!comparison.value}
      reviewer={name.trim()}
      takeName={data.link.takeName}
      latest={decisions[0]}
      onDecide={async (decision, note) => {
        const row = await post("/decision", { decision, note, reviewerName: name.trim() });
        setDecisions((d) => mergeDecisions(d, [row]));
      }}
    />
  );

  const viewport = (
    <Viewport
      xrStage={xrStage}
      scene={displayed.scene}
      extras={overlay}
      assetUrl={assetUrl}
      readOnly
      goTo={view}
      worldLayout={mobile ? "phone" : undefined}
      onCamera={trackCamera}
      markers={markers}
      onPick={
        canComment && !comparison.value
          ? (hit) => {
              openPin(hit.objectId, hit.local);
              if (mobile) setSheet(true);
            }
          : undefined
      }
    />
  );

  if (mobile)
    return (
      <main ref={reviewRoot} className="fixed inset-0 flex flex-col bg-background" data-testid="review-phone">
        {header}
        {/* An open visit can take room from the view: it is drawn smaller, and never over the rows below. */}
        <div ref={viewportHost} className="relative grow basis-40 min-h-0 overflow-hidden [&>[role=group]]:min-h-20">
          {viewport}
          <div className="absolute right-2 top-2 flex flex-col gap-2">
            <Button ref={commentsButton} size="sm" variant="secondary" aria-keyshortcuts="C" onClick={() => setSheet(true)}>
              Comments ({openCount})
            </Button>
            {arFile && (
              <Button size="sm" variant="secondary" asChild>
                <a href={assetUrl(arFile)} rel="ar">
                  View in your space
                </a>
              </Button>
            )}
          </div>
        </div>
        {journeyRow}
        {stopsRow}
        {headset}
        {decisionBar}
        <Drawer open={sheet} onOpenChange={setSheet}>
          <DrawerContent className="max-h-[75vh]" onOpenAutoFocus={event => {event.preventDefault();commentPane.current?.focus();}} onCloseAutoFocus={event => {event.preventDefault();commentsButton.current?.focus();}}>
            <DrawerHeader className="flex flex-row items-center gap-2 text-left">
              <DrawerTitle className="flex-1 text-sm">{panelTitle}</DrawerTitle>
              {filterToggle}
              <Button size="sm" variant="outline" className="min-h-11" onClick={() => setSheet(false)}>Close comments</Button>
            </DrawerHeader>
            <DrawerDescription className="sr-only">Comments on this saved take.</DrawerDescription>
            <div ref={commentPane} role="region" tabIndex={0} className="overflow-y-auto focus-visible:outline focus-visible:outline-2" aria-label="Source comment threads">{threadList}</div>
          </DrawerContent>
        </Drawer>
      </main>
    );
  return (
    <main ref={reviewRoot} className="fixed inset-0 flex flex-col bg-background" data-testid="review-desktop">
      {header}
      {/* In a low window an open visit can take this row's room: the canvas must not lie over it. */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        <div ref={viewportHost} className="relative flex-1 min-w-0">{viewport}</div>
        <aside tabIndex={0} className="w-80 border-l overflow-y-auto focus-visible:outline focus-visible:outline-2" aria-label="Comment threads">
          {threadList}
        </aside>
      </div>
      {journeyRow}
      {stopsRow}
      {headset}
      {decisionBar}
    </main>
  );
}

/** #137: a keyboard and screen-reader route to the pin a canvas click opens. */
function KeyboardPin({ objects, initialObjectId, disabled, buttonRef, onPin }: {
  objects: Scene["objects"];
  initialObjectId?: string;
  disabled: boolean;
  buttonRef: React.RefObject<HTMLButtonElement>;
  onPin: (objectId: string) => void;
}) {
  const [choice, setChoice] = useState(initialObjectId ?? "");
  const chosen = objects.some((o) => o.id === choice) ? choice : initialObjectId ? "" : objects[0].id;
  return (
    <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (chosen) onPin(chosen); }}>
      <select
        aria-label="Object to comment on"
        disabled={disabled}
        className="h-9 min-w-0 flex-1 border bg-background rounded px-2 text-sm"
        value={chosen}
        onChange={(e) => setChoice(e.target.value)}
      >
        {!chosen && <option value="">Choose an object in this take</option>}
        {objects.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </select>
      <Button ref={buttonRef} size="sm" className="h-9" variant="outline" disabled={disabled || !chosen}>Pin comment</Button>
    </form>
  );
}

function PinDraft({
  body,
  onBody: setBody,
  submission,
  fromField = false,
  opened = false,
  objectName,
  provenance,
  disabled,
  submitter,
  onSubmit,
  onCancel,
}: {
  body: string;
  onBody: (body: string) => void;
  submission: ReturnType<typeof useSubmissionKey>;
  /** Filled in with the note written in Field. */
  fromField?: boolean;
  /** There from the start: it does not take the focus as the page opens. */
  opened?: boolean;
  objectName: string;
  provenance?: "exact" | "visual only";
  disabled: boolean;
  /** Everything else the Worker compares on a retry: author, object and anchor. */
  submitter: unknown[];
  onSubmit: (body: string, key: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);
  const tooLong = body.trim().length > COMMENT_LIMIT;
  return (
    <form
      className="rounded border border-amber-500 p-2 space-y-2"
      onSubmit={async (e) => {
        e.preventDefault();
        setWorking(true);
        // The parent shows the error; the text stays for a retry.
        const text = body.trim();
        setFailed(await onSubmit(text, submission.keyFor(...submitter, text)).then(() => (submission.release(), false), () => true));
        setWorking(false);
      }}
    >
      <p className="text-sm flex items-center gap-2">
        New pin on <strong>{objectName}</strong> {provenance && <ProvenanceTag value={provenance} />}
      </p>
      <Textarea autoFocus={!opened} value={body} onChange={(e) => { setBody(e.target.value); if (!e.target.value.trim()) submission.release(); }} aria-label="Comment on pinned object" placeholder="What should change?" />
      {tooLong && <p role="alert" className="text-xs text-destructive">Too long to post: {body.trim().length.toLocaleString("en")} of {COMMENT_LIMIT.toLocaleString("en")} characters.</p>}
      {fromField && <p className="text-xs text-muted-foreground">Your note from Field, on this device only until you post it.</p>}
      {disabled && <p className="text-xs text-muted-foreground">Type your name in the header first.</p>}
      <div className="flex gap-2">
        <Button size="sm" disabled={disabled || !body.trim() || tooLong || working}>
          {working ? "Posting…" : failed ? "Retry" : "Post"}
        </Button>
        <Button size="sm" variant="ghost" type="button" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function ReplyBox({
  pin,
  disabled,
  failed,
  author,
  onReply,
  onResolve,
}: {
  pin: number | null;
  disabled: boolean;
  failed: boolean;
  author: string;
  onReply: (body: string, key: string) => Promise<void>;
  onResolve: () => Promise<void>;
}) {
  const [body, setBody] = useState("");
  const [working, setWorking] = useState(false);
  const submission = useSubmissionKey();
  return (
    <form
      aria-busy={working}
      className="flex gap-1"
      onSubmit={async (e) => {
        e.preventDefault();
        if (working || disabled || !body.trim()) return;
        setWorking(true);
        const text = body.trim();
        try { await onReply(text, submission.keyFor(author, text)); submission.release(); setBody(""); }
        catch { /* The parent shows the error; preserve the draft for retry. */ }
        finally { setWorking(false); }
      }}
    >
      <Input className="h-7 text-xs" aria-label="Reply to comment" disabled={working} placeholder="Reply" value={body} onChange={(e) => { setBody(e.target.value); if (!e.target.value.trim()) submission.release(); }} />
      <Button size="sm" className="h-7" disabled={disabled || working || !body.trim()}>
        {failed ? "Retry" : "Reply"}
      </Button>
      <Button size="sm" className="h-7" type="button" variant="outline" disabled={working} aria-label={`Resolve${threadName(pin)}`} onClick={async () => {
        setWorking(true);
        try { await onResolve(); } catch { /* Parent shows error. */ } finally { setWorking(false); }
      }}>
        Resolve
      </Button>
    </form>
  );
}

/** Screen-reader suffix that tells per-thread buttons apart, e.g. " comment 3". */
function threadName(pin: number | null): string {
  return pin == null ? " comment" : ` comment ${pin}`;
}

/** Reopen on a resolved thread; relabels "Retry" after a failed write, like Reply. */
function ReopenButton({ pin, failed, onReopen }: { pin: number | null; failed: boolean; onReopen: () => Promise<void> }) {
  const [working, setWorking] = useState(false);
  return (
    <div className="flex gap-1">
      <Button
        size="sm"
        className="h-7"
        type="button"
        variant="outline"
        disabled={working}
        aria-busy={working}
        aria-label={`${working ? "Reopening" : failed ? "Retry reopening" : "Reopen"}${threadName(pin)}`}
        onClick={async () => {
        if (working) return;
        setWorking(true);
        try { await onReopen(); } catch { /* Parent shows error. */ } finally { setWorking(false); }
      }}>
        {working ? "Reopening…" : failed ? "Retry" : "Reopen"}
      </Button>
    </div>
  );
}

function DecisionBar({
  disabled,
  reviewer,
  takeName,
  latest,
  onDecide,
}: {
  disabled: boolean;
  reviewer: string;
  takeName: string;
  latest?: Decision;
  onDecide: (d: Decision["decision"], note?: string) => Promise<void>;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const [asking, setAsking] = useState(false);
  const [changing, setChanging] = useState(false);
  const [note, setNote] = useState("");
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);
  // Several people can answer on one link; only the person who gave the newest answer is offered to change it.
  const answered = !!latest && latest.reviewerName === reviewer && !changing && !asking;
  /** Each step replaces the button that was pressed; keep the keyboard here unless the reviewer moved on. */
  const keepFocus = () => {
    const at = document.activeElement;
    if (!at || at === document.body || bar.current?.contains(at)) bar.current?.focus();
  };
  const close = () => {
    setAsking(false);
    setChanging(false);
    setNote("");
    setFailed(false);
    keepFocus();
  };
  const decide = async (d: Decision["decision"]) => {
    setWorking(true);
    try {
      // Only a change request has words of its own; an approval never carries them.
      await onDecide(d, d === "changes_requested" ? note.trim() : undefined);
      close();
    } catch {
      /* The header shows the error; the note is kept for a retry. Only the
         change request has a Retry label, so a failed Approve must not mark it. */
      setFailed(d === "changes_requested");
    }
    setWorking(false);
  };
  return (
    <div ref={bar} tabIndex={-1} className="border-t p-2 flex flex-wrap items-center gap-2 focus:outline-none" role="region" aria-label="Decision">
      <div role="status" className="min-w-0 max-w-full text-xs text-muted-foreground">
        {latest && (
          <>
            <p>
              <span className="text-foreground">{latest.decision === "approved" ? "Approved" : "Changes requested"} by {latest.reviewerName}</span>. This is
              for {takeName} only; a later take needs a new answer.
            </p>
            {latest.decision === "changes_requested" && latest.note && (
              <p tabIndex={0} className="max-h-20 overflow-y-auto whitespace-pre-wrap break-words">“{latest.note}”</p>
            )}
            {!answered && <p>The newest answer counts.</p>}
          </>
        )}
      </div>
      <div className="flex-1" />
      {answered ? (
        <Button size="sm" variant="outline" onClick={() => { setChanging(true); keepFocus(); }}>
          Change my answer
        </Button>
      ) : asking ? (
        <>
          <Input
            className="h-8 flex-1 min-w-[12rem]"
            autoFocus
            aria-label="Requested changes"
            placeholder="What needs to change? (required)"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <Button size="sm" disabled={disabled || !note.trim() || working} onClick={() => decide("changes_requested")}>
            {working ? "Sending…" : failed ? "Retry" : "Send request"}
          </Button>
          {/* A request on its way can no longer be cancelled. */}
          <Button size="sm" variant="ghost" disabled={working} onClick={close}>
            Cancel
          </Button>
        </>
      ) : (
        <>
          <Button size="sm" variant="outline" disabled={disabled || working} onClick={() => setAsking(true)}>
            Request changes
          </Button>
          <Button size="sm" disabled={disabled || working} onClick={() => decide("approved")}>
            Approve
          </Button>
        </>
      )}
      {disabled && <p className="w-full text-right text-xs text-muted-foreground">Type your name in the header to decide.</p>}
    </div>
  );
}

type PinTone = "open" | "out-of-date" | "resolved";
/** Comment pins: mint = open, dashed amber = out of date, grey = resolved. */
const PIN_TONE: Record<PinTone, string> = {
  open: "bg-primary text-primary-foreground border-primary",
  "out-of-date": "bg-background/80 border-dashed border-amber-700 text-amber-700 dark:border-[#c2a97f] dark:text-[#c2a97f]",
  resolved: "bg-background/80 text-muted-foreground border-muted-foreground/40",
};
const pinTone = (t: Thread): PinTone => (t.resolvedAt ? "resolved" : t.outOfDate ? "out-of-date" : "open");

function ObjectList({ scene }: { scene: Scene }) {
  if (!scene.objects.length) return <p className="text-sm text-muted-foreground">This take has no objects.</p>;
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-muted-foreground">Objects in this take ({scene.objects.length})</summary>
      <ul className="mt-2 space-y-1">
        {scene.objects.map((o) => (
          <li key={o.id} className="flex items-center gap-2">
            <span className="truncate flex-1">{o.name}</span>
            <span className="font-mono text-[11px] text-muted-foreground">
              {formatLength(o.size.width)} × {formatLength(o.size.depth)} × {formatLength(o.size.height)}
            </span>
            <ProvenanceTag value={o.provenance} />
          </li>
        ))}
      </ul>
    </details>
  );
}
