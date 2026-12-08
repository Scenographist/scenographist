import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Scene } from "@shared/scene";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { useIsMobile } from "@/hooks/use-mobile";
import { useShortcut, handleShortcut } from "@/lib/shortcuts";
import { formatLength } from "@/lib/units";
import {
  Viewport,
  type CameraPose,
  type ViewportMarker,
} from "@/components/studio/viewport";

type Vec3 = { x: number; y: number; z: number };
interface Viewpoint {
  id: string;
  name: string;
  position: Vec3;
  target: Vec3;
  fov?: number | null;
  /** A film-lens camera (#15) in the take, offered as a stop. */
  camera?: boolean;
}
interface ReviewData {
  link: {
    access: "view" | "comment";
    takeId?: string;
    takeName: string;
    takeDate: string;
    sceneName: string;
  };
  scene: Scene;
  viewpoints: Viewpoint[];
  /** objectId -> USDZ key dress (#9) stored for that object; empty or absent hides AR. */
  ar?: Record<string, string>;
}
interface Thread {
  id: string;
  pinNumber: number | null;
  objectId: string | null;
  anchor: Vec3 | null;
  authorName: string;
  body: string;
  resolvedAt: string | null;
  createdAt: string;
  outOfDate: boolean;
  replies: { id: string; authorName: string; body: string }[];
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
        <p className="text-xs text-muted-foreground">Ask the person who shared it for a new link.</p>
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
  const canComment = data.link.access === "comment";
  const [name, setName] = useState(() => localStorage.getItem("reviewer-name") ?? "");
  const [threads, setThreads] = useState<Thread[]>([]);
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [peers, setPeers] = useState<Record<string, Peer>>({});
  const [stop, setStop] = useState(-1);
  const [draft, setDraft] = useState<{ objectId: string; anchor: Vec3 } | null>(null);
  const [sheet, setSheet] = useState(false);
  const [error, setError] = useState("");
  const socket = useRef<WebSocket>();
  const objects = useMemo(() => new Map(data.scene.objects.map((o) => [o.id, o])), [data.scene]);
  // "View in your space" only when dress stored a USDZ for an object in this
  // take: the picked object's own if it has one, otherwise the first.
  const arFile = (draft && data.ar?.[draft.objectId]) || Object.values(data.ar ?? {})[0];
  const assetUrl = useCallback(
    (key: string) =>
      `/api/review/${encodeURIComponent(token)}/assets/${key}${grant ? `?grant=${encodeURIComponent(grant)}` : ""}`,
    [token, grant],
  );

  useEffect(() => {
    localStorage.setItem("reviewer-name", name);
    if (name.trim()) socket.current?.send(JSON.stringify({ type: "presence", name: name.trim() }));
  }, [name]);

  const refresh = useCallback(async () => {
    const body = await call("/comments");
    setThreads(body.threads);
    setDecisions(body.decisions);
  }, [call]);
  useEffect(() => {
    void refresh().catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load comments"));
  }, [refresh]);

  // Presence and live comment rows through the scene's Durable Object.
  useEffect(() => {
    let closed = false,
      timer: ReturnType<typeof setTimeout>;
    const connect = () => {
      const params = new URLSearchParams({ name: (localStorage.getItem("reviewer-name") ?? "").trim() });
      if (grant) params.set("grant", grant);
      const ws = new WebSocket(
        `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/review/${encodeURIComponent(token)}/live?${params}`,
      );
      socket.current = ws;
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
        else if (event.type === "decision") setDecisions((d) => [event.decision, ...d]);
      };
      ws.onclose = (e) => {
        if (closed) return;
        if (e.code === 4403) onRefused({ status: 410, message: e.reason || "This review link has been revoked" });
        else timer = setTimeout(connect, 2000);
      };
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(timer);
      socket.current?.close();
    };
  }, [token, grant, onRefused]);

  const onCamera = useCallback((camera: CameraPose) => {
    if (socket.current?.readyState === WebSocket.OPEN)
      socket.current.send(JSON.stringify({ type: "presence", camera }));
  }, []);

  const stops = data.viewpoints;
  const go = useCallback(
    (delta: number) => stops.length && setStop((i) => (i < 0 ? 0 : (i + delta + stops.length) % stops.length)),
    [stops.length],
  );
  const prev = useCallback(() => go(-1), [go]);
  const next = useCallback(() => go(1), [go]);
  useShortcut({ id: "review-prev-stop", label: "Previous viewpoint", key: "arrowleft", run: prev });
  useShortcut({ id: "review-next-stop", label: "Next viewpoint", key: "arrowright", run: next });
  // The review route renders outside the app shell, so it listens itself.
  useEffect(() => {
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, []);
  const view = stops[stop] ? { ...stops[stop], key: `${stops[stop].id}:${stop}` } : undefined;

  const markers: ViewportMarker[] = [
    ...threads
      .filter((t) => t.objectId && t.anchor)
      .map((t) => ({
        id: `pin-${t.id}`,
        kind: "pin" as const,
        label: `${t.pinNumber}${t.outOfDate ? " · out of date" : ""}`,
        objectId: t.objectId,
        position: t.anchor!,
        muted: !!t.resolvedAt || t.outOfDate,
        onClick: () => setSheet(true),
      })),
    ...(draft ? [{ id: "pin-draft", kind: "pin" as const, label: "new", objectId: draft.objectId, position: draft.anchor }] : []),
    ...Object.values(peers)
      .filter((p) => p.camera)
      .map((p) => ({ id: `peer-${p.sid}`, kind: "presence" as const, label: p.name, position: p.camera!.position })),
  ];

  const needName = !name.trim();
  async function post(path: string, body?: unknown) {
    setError("");
    try {
      return await call(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (e) {
      setError((e as Failure).message);
      throw e;
    }
  }

  const header = (
    <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-3 py-2 shrink-0">
      <div className="min-w-0">
        <h1 className="font-medium truncate">{data.link.sceneName}</h1>
        <p className="text-xs text-muted-foreground font-mono">
          {data.link.takeName} · {new Date(data.link.takeDate).toLocaleDateString()}
          {!canComment && " · view only"}
        </p>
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
      {error && <p role="alert" className="w-full text-sm text-destructive">{error}</p>}
    </header>
  );

  const stopsRow = stops.length > 0 && (
    <nav
      aria-label="Guided viewpoints"
      className={`flex gap-2 p-2 border-t ${mobile ? "overflow-x-auto snap-x snap-mandatory" : "justify-center flex-wrap"}`}
    >
      {stops.map((s, i) => (
        <Button
          key={s.id}
          size="sm"
          variant={i === stop ? "default" : "outline"}
          aria-current={i === stop ? "step" : undefined}
          className={mobile ? "snap-start shrink-0" : ""}
          onClick={() => setStop(i)}
        >
          {s.name}
        </Button>
      ))}
      {!mobile && <span className="self-center text-[11px] text-muted-foreground font-mono">← → move between stops</span>}
    </nav>
  );

  const threadList = (
    <div className="space-y-3 p-3">
      {draft && (
        <PinDraft
          objectName={objects.get(draft.objectId)?.name ?? draft.objectId}
          provenance={objects.get(draft.objectId)?.provenance}
          disabled={needName}
          onCancel={() => setDraft(null)}
          onSubmit={async (body) => {
            const res = await post("/comments", { authorName: name.trim(), body, objectId: draft.objectId, anchor: draft.anchor });
            setThreads(res.threads);
            setDraft(null);
          }}
        />
      )}
      {threads.length === 0 && !draft && (
        <p className="text-sm text-muted-foreground">
          {canComment ? "No comments yet. Click a surface to drop a pin." : "No comments on this take."}
        </p>
      )}
      {threads.map((t) => {
        const object = t.objectId ? objects.get(t.objectId) : undefined;
        return (
          <article key={t.id} className={`rounded border p-2 text-sm space-y-1 ${t.resolvedAt ? "opacity-60" : ""}`}>
            <header className="flex items-center gap-2 flex-wrap">
              <span className="font-mono text-xs bg-amber-400 text-black rounded-sm px-1">{t.pinNumber}</span>
              <span className="font-medium">{object?.name ?? t.objectId}</span>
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
                <span className="text-muted-foreground">{r.authorName}: </span>
                {r.body}
              </p>
            ))}
            {canComment && !t.resolvedAt && (
              <ReplyBox
                disabled={needName}
                onReply={async (body) => setThreads((await post("/comments", { authorName: name.trim(), body, parentId: t.id })).threads)}
                onResolve={async () => setThreads((await post(`/comments/${t.id}/resolve`)).threads)}
              />
            )}
          </article>
        );
      })}
      <ObjectList scene={data.scene} />
    </div>
  );

  const decisionBar = canComment && (
    <DecisionBar
      disabled={needName}
      latest={decisions[0]}
      onDecide={async (decision, note) => {
        const row = await post("/decision", { decision, note: note || undefined, reviewerName: name.trim() });
        setDecisions((d) => [row, ...d.filter((x) => x.createdAt !== row.createdAt)]);
      }}
    />
  );

  const viewport = (
    <Viewport
      scene={data.scene}
      assetUrl={assetUrl}
      readOnly
      goTo={view}
      worldLayout={mobile ? "phone" : undefined}
      onCamera={onCamera}
      markers={markers}
      onPick={
        canComment
          ? (hit) => {
              setDraft({ objectId: hit.objectId, anchor: hit.local });
              if (mobile) setSheet(true);
            }
          : undefined
      }
    />
  );

  if (mobile)
    return (
      <div className="fixed inset-0 flex flex-col bg-background" data-testid="review-phone">
        {header}
        <div className="relative flex-1 min-h-0">
          {viewport}
          <div className="absolute right-2 top-2 flex flex-col gap-2">
            <Button size="sm" variant="secondary" onClick={() => setSheet(true)}>
              Comments ({threads.filter((t) => !t.resolvedAt).length})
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
        {stopsRow}
        {decisionBar}
        <Drawer open={sheet} onOpenChange={setSheet}>
          <DrawerContent className="max-h-[75vh]">
            <DrawerHeader>
              <DrawerTitle>Comments</DrawerTitle>
            </DrawerHeader>
            <div className="overflow-y-auto">{threadList}</div>
          </DrawerContent>
        </Drawer>
      </div>
    );
  return (
    <div className="fixed inset-0 flex flex-col bg-background" data-testid="review-desktop">
      {header}
      <div className="flex flex-1 min-h-0">
        <div className="relative flex-1 min-w-0">{viewport}</div>
        <aside className="w-80 border-l overflow-y-auto" aria-label="Comment threads">
          {threadList}
        </aside>
      </div>
      {stopsRow}
      {decisionBar}
    </div>
  );
}

function PinDraft({
  objectName,
  provenance,
  disabled,
  onSubmit,
  onCancel,
}: {
  objectName: string;
  provenance?: "exact" | "visual only";
  disabled: boolean;
  onSubmit: (body: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [body, setBody] = useState("");
  const [working, setWorking] = useState(false);
  return (
    <form
      className="rounded border border-amber-500 p-2 space-y-2"
      onSubmit={async (e) => {
        e.preventDefault();
        setWorking(true);
        await onSubmit(body.trim()).catch(() => undefined);
        setWorking(false);
      }}
    >
      <p className="text-sm flex items-center gap-2">
        New pin on <strong>{objectName}</strong> {provenance && <ProvenanceTag value={provenance} />}
      </p>
      <Textarea autoFocus value={body} onChange={(e) => setBody(e.target.value)} aria-label="Comment on pinned object" placeholder="What should change?" />
      {disabled && <p className="text-xs text-muted-foreground">Type your name in the header first.</p>}
      <div className="flex gap-2">
        <Button size="sm" disabled={disabled || !body.trim() || working}>
          {working ? "Posting…" : "Post"}
        </Button>
        <Button size="sm" variant="ghost" type="button" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function ReplyBox({
  disabled,
  onReply,
  onResolve,
}: {
  disabled: boolean;
  onReply: (body: string) => Promise<void>;
  onResolve: () => Promise<void>;
}) {
  const [body, setBody] = useState("");
  const [working, setWorking] = useState(false);
  return (
    <form
      aria-busy={working}
      className="flex gap-1"
      onSubmit={async (e) => {
        e.preventDefault();
        if (working || disabled || !body.trim()) return;
        setWorking(true);
        try { await onReply(body.trim()); setBody(""); }
        catch { /* The parent shows the error; preserve the draft for retry. */ }
        finally { setWorking(false); }
      }}
    >
      <Input className="h-7 text-xs" aria-label="Reply to comment" disabled={working} placeholder="Reply" value={body} onChange={(e) => setBody(e.target.value)} />
      <Button size="sm" className="h-7" disabled={disabled || working || !body.trim()}>
        Reply
      </Button>
      <Button size="sm" className="h-7" type="button" variant="outline" disabled={working} onClick={async () => {
        setWorking(true);
        try { await onResolve(); } catch { /* Parent shows error. */ } finally { setWorking(false); }
      }}>
        Resolve
      </Button>
    </form>
  );
}

function DecisionBar({
  disabled,
  latest,
  onDecide,
}: {
  disabled: boolean;
  latest?: Decision;
  onDecide: (d: Decision["decision"], note: string) => Promise<void>;
}) {
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState("");
  const [working, setWorking] = useState(false);
  const decide = async (d: Decision["decision"]) => {
    setWorking(true);
    try {
      await onDecide(d, note.trim());
      setAsking(false);
      setNote("");
    } catch {
      /* error shown in the thread list */
    }
    setWorking(false);
  };
  return (
    <div className="border-t p-2 flex flex-wrap items-center gap-2" role="region" aria-label="Decision">
      {latest && (
        <p className="text-xs text-muted-foreground">
          {latest.decision === "approved" ? "Approved" : "Changes requested"} by {latest.reviewerName}
        </p>
      )}
      <div className="flex-1" />
      {asking ? (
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
            Send request
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>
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
