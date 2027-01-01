/**
 * #386: an isolated adapter that puts the rehearsal panel on one project's
 * scene or frozen take. It reads the stored score, plays only what the take
 * can resolve, keeps the chosen stop across reopening, and saves through the
 * revision-checked scene ops API. It makes no generation or billing calls.
 * Mounting it in the Studio shell is a separate, owner-reviewed change.
 */
import { useMemo, useRef, useState } from "react";
import type { Scene, SceneBatch } from "@shared/scene";
import type { JourneyCue } from "@shared/lens/experience/journey-views";
import { emptyScore, PLAYBACK_SETTINGS_KEY, readScore, type Score } from "@shared/playback/score";
import { resolveTargets, snapshotTargets } from "@shared/playback/targets";
import { disableDangling, saveScore, type ScoreDraft, type ScoreIo } from "@shared/playback/persist";
import type { PlaybackPin } from "@shared/playback/authoring";
import { useDraft } from "@/lib/drafts";
import { RehearsalPanel, type Clock, type ReviewBoundary } from "./rehearsal-panel";

class StoredScoreVersionChanged extends Error {}

/** The scene ops API, without the shared apiRequest wrapper so a 409 stays a value. */
export function sceneScoreIo(sceneId: string): ScoreIo {
  return {
    async save(batch: SceneBatch) {
      const r = await fetch(`/api/scenes/${sceneId}/ops`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(batch), credentials: "include" });
      if (r.status === 409) return { status: 409 };
      if (!r.ok) throw new Error(`${r.status}: ${await r.text()}`);
      return { status: 200, revision: ((await r.json()) as Scene).revision };
    },
    async load() {
      const r = await fetch(`/api/scenes/${sceneId}`, { credentials: "include" });
      if (!r.ok) throw new Error(`${r.status}: ${await r.text()}`);
      const s = (await r.json()) as Scene;
      const read = readScore(s.settings[PLAYBACK_SETTINGS_KEY]);
      if (read.status === "unsupported") {
        throw new StoredScoreVersionChanged(`The saved score now uses version ${String(read.version ?? "unknown")}. Your changes are kept here as a draft.`);
      }
      return { revision: s.revision, score: read.status === "ok" ? read.score : null };
    },
  };
}

const stopKey = (sceneId: string) => `rehearsal-stop:${sceneId}`;
function remembered(storage: Storage | null, sceneId: string) {
  try { return storage?.getItem(stopKey(sceneId)) ?? null; } catch { return null; }
}

export function RehearsalDock({ scene, take = null, io, storage = typeof sessionStorage === "undefined" ? null : sessionStorage, review, clock, visitCue, openAt, active }: {
  scene: Scene;
  /** A frozen take to rehearse read-only; omit for the live scene. */
  take?: { id: string; snapshot: Scene } | null;
  io?: ScoreIo; storage?: Storage | null; review?: ReviewBoundary; clock?: Clock;
  visitCue?: JourneyCue;
  /** A comment's position in this take, shown on opening. */
  openAt?: PlaybackPin;
  /** False while it is kept out of sight. */
  active?: boolean;
}) {
  const source = take?.snapshot ?? scene;
  const read = useMemo(() => readScore(source.settings[PLAYBACK_SETTINGS_KEY]), [source]);
  const stored = read.status === "ok" ? read.score : read.status === "legacy" ? emptyScore() : null;
  const [draft, setDraft] = useDraft<ScoreDraft>(`score:${scene.id}:${take?.id ?? "live"}`);
  // An edit of the scene starts the panel again, with what is not saved yet: a light hung beside it loses no cue.
  const current = stored && (draft?.score ?? stored);
  const split = useMemo(() => {
    if (!current) return null;
    const { targets, zones } = snapshotTargets(source);
    return disableDangling(current, resolveTargets(current, { takeId: take?.id ?? "live", digest: "", targets, assetDigests: {}, zones, source: "double" }));
  }, [current, source, take?.id]);
  const [message, setMessage] = useState<{ text: string; kind: "status" | "alert" } | null>(null);
  const [saving, setSaving] = useState(false);
  const saveRef = useRef<HTMLButtonElement>(null);

  if (read.status === "unsupported")
    return <p role="alert" data-testid="rehearsal-dock-message">This score uses version {String(read.version ?? "unknown")}; this Studio reads version 1. It is left exactly as stored.</p>;
  if (read.status === "invalid" || !split)
    return <p role="alert" data-testid="rehearsal-dock-message">The stored score can't be read ({read.status === "invalid" ? read.issues[0] : "unknown"}). It is left exactly as stored.</p>;

  const onScoreChange = (next: Score) => {
    // Disabled cues stay in the stored score; they only sit out playback here.
    const kept = current!.cues.filter((c) => split.disabled.some((d) => d.cueId === c.id));
    const keptTracks = current!.tracks.filter((t) => !next.tracks.some((n) => n.id === t.id) && !split.playable.tracks.some((p) => p.id === t.id));
    // It stays bound to the score it began from, so that Save can tell what somebody else changed since.
    setDraft({ source: draft?.source ?? { sceneId: scene.id, revision: source.revision, takeId: take?.id ?? null }, base: draft ? draft.base : read.status === "ok" ? read.score : null,
      score: { ...next, tracks: [...next.tracks, ...keptTracks], cues: [...next.cues, ...kept] } });
    setMessage(null);
  };
  const blocked = take ? `Take ${take.id} is frozen; rehearse here, edit the live scene to change it.` : !draft ? "No unsaved changes" : null;
  const save = async () => {
    if (blocked || !draft || saving) return;
    setSaving(true);
    const out = await saveScore(io ?? sceneScoreIo(scene.id), draft, scene.id).catch((e: unknown) => ({
      ok: false as const,
      error: e instanceof StoredScoreVersionChanged ? e.message : `Not saved: ${e instanceof Error ? e.message : "network error"}. Your changes are kept here.`,
      draft,
    }));
    setSaving(false);
    if (out.ok) { setDraft(null); setMessage({ text: out.how === "merged" ? "Saved, with another tab's changes to other cues kept" : "Score saved", kind: "status" }); }
    else { setDraft(out.draft); setMessage({ text: out.error, kind: "alert" }); saveRef.current?.focus(); }
  };

  return (
    <section aria-label="Rehearsal score" className="space-y-2 p-2" data-testid="rehearsal-dock">
      {read.status === "legacy" && <p className="text-xs text-muted-foreground">This {take ? "take" : "scene"} has no score yet. Nothing is stored until you save.</p>}
      {split.disabled.length > 0 && (
        <div role="note" aria-label="Cues that cannot play in this take">
          <p className="text-xs">{split.disabled.length} cue{split.disabled.length === 1 ? "" : "s"} can't play here and are skipped:</p>
          <ul className="text-xs">{split.disabled.map((d) => <li key={d.cueId} data-cue={d.cueId}>{d.cueId}: {d.reason}</li>)}</ul>
        </div>
      )}
      <RehearsalPanel key={`${source.id}:${source.revision}:${take?.id ?? "live"}`} scene={source} score={split.playable} takeId={take?.id ?? null} review={review} clock={clock}
        onScoreChange={onScoreChange} initialStopId={remembered(storage, scene.id)} visitCue={visitCue} openAt={openAt} active={active} skipped={split.disabled.map((d) => d.cueId)}
        onStopChange={(id) => { try { storage?.setItem(stopKey(scene.id), id); } catch { /* storage unavailable: choice lasts this view */ } }} />
      <div className="flex items-center gap-2">
        <button ref={saveRef} type="button" className="h-11 rounded border px-3" aria-disabled={blocked !== null || saving} aria-describedby={blocked ? "rehearsal-save-reason" : undefined} onClick={() => void save()}>
          {saving ? "Saving…" : "Save score"}
        </button>
        {blocked && <span id="rehearsal-save-reason" className="text-xs text-muted-foreground">{blocked}</span>}
      </div>
      {message && <p role={message.kind} data-testid="rehearsal-dock-message">{message.text}</p>}
    </section>
  );
}
