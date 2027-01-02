/**
 * The project's sounds in Studio (#1114): upload a WAV, state the right to use
 * it, and place it in the scene. Placing is an ordinary scene edit, so it is
 * undone, saved and frozen into takes like any other.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { DEFAULT_DISTANCE, stemsOf, type Emitter, type SoundLayout } from "@shared/sound/layout";
import { levelFor } from "@shared/sound/loudness";
import { RIGHTS_BASES, stemReference, stemRightsSchema, unpackWave, type ProjectStem, type StemMeasures, type StemRights } from "@shared/sound/project-stems";
import { resolveStem, type ResolvedStem } from "@shared/sound/stems";
import { addProjectStem, projectStemPorts, readProjectStems, releaseProjectStem, withdrawProjectStem } from "@/lib/sound/project-stems";

const words = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");
export const referenceOf = (s: ProjectStem) => ({ assetId: s.assetId, version: s.version, sha256: s.sha256 });
const stemKey = (s: { assetId: string; version: number; sha256: string }) => `${s.assetId} ${s.version} ${s.sha256}`;
export const MAX_SOURCES = 200;

/** The project's sounds, and the decoded ones this layout may play now. A withdrawn sound is silent at once. */
export function useProjectSounds(projectId: string, layout: SoundLayout) {
  const [stems, setStems] = useState<ProjectStem[] | null>(null), [error, setError] = useState<string | null>(null), [, redraw] = useState(0);
  const decoded = useRef(new Map<string, ResolvedStem | "loading" | "failed">());
  const refresh = useCallback(async () => {
    try { setStems(await readProjectStems(projectId)); setError(null); } catch (e) { setError(words(e)); }
  }, [projectId]);
  useEffect(() => { decoded.current.clear(); setStems(null); void refresh(); }, [refresh]);
  const wanted = Array.from(new Set(layout.emitters.flatMap(stemsOf).map(stemKey))).sort().join("\n");
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const ports = projectStemPorts(projectId);
    for (const s of stems ?? []) {
      const key = stemKey(s);
      if (s.state !== "released" || !s.available || !wanted.split("\n").includes(key) || decoded.current.has(key)) continue;
      decoded.current.set(key, "loading");
      void resolveStem({ actorId: "owner", projectId, reference: stemReference(s) }, ports.authority, ports.bytes)
        .then((r) => (r.state === "ready" ? r.stem : ("failed" as const)), () => "failed" as const)
        .then((r) => { decoded.current.set(key, r); if (mounted.current) redraw((n) => n + 1); });
    }
  }, [projectId, stems, wanted]);
  const playable = new Set((stems ?? []).filter((s) => s.state === "released" && s.available).map(stemKey));
  const stemFor = (e: Emitter) => {
    const all = stemsOf(e).flatMap((s) => {
      const r = playable.has(stemKey(s)) ? decoded.current.get(stemKey(s)) : undefined;
      return typeof r === "object" ? [r] : [];
    });
    // A scattered source needs every one of its recordings, as in a take.
    return all.length < stemsOf(e).length ? null : e.kind === "scatter" ? all : all[0];
  };
  const loading = stems === null ? !error : wanted.split("\n").some((k) => decoded.current.get(k) === "loading");
  const failed = wanted.split("\n").some((k) => playable.has(k) && decoded.current.get(k) === "failed");
  const retry = () => {
    decoded.current.forEach((r, k) => { if (r === "failed") decoded.current.delete(k); });
    void refresh();
  };
  /** Asks the project again, so a sound withdrawn in another window does not play here. */
  const confirm = async () => {
    const list = await readProjectStems(projectId), now = new Set(list.filter((s) => s.state === "released" && s.available).map(stemKey));
    if (mounted.current) setStems(list);
    return (e: Emitter) => stemsOf(e).every((s) => now.has(stemKey(s)));
  };
  return { stems, error, refresh, stemFor, loading, failed, retry, confirm };
}

const BASIS: Record<StemRights["basis"], string> = { own: "I made it", licensed: "Licensed to me", public_domain: "Public domain" };
function RightsForm({ stem, onRelease, busy }: { stem: ProjectStem; onRelease: (rights: StemRights) => void; busy: boolean }) {
  const [basis, setBasis] = useState<StemRights["basis"]>("own"), [holder, setHolder] = useState(""), [licence, setLicence] = useState(""), [problem, setProblem] = useState("");
  return (
    <form aria-label={`Rights for ${stem.name}`} className="space-y-1" onSubmit={(e) => {
      e.preventDefault();
      const rights = stemRightsSchema.safeParse({ basis, holder, licence });
      setProblem(rights.success ? "" : rights.error.issues[0].message);
      if (rights.success) onRelease(rights.data);
    }}>
      <p>To place this sound, say what right you have to use it. Nobody checks this, and it cannot be changed later.</p>
      <label className="block">Right to use it <select className="min-h-9 border bg-background" value={basis} onChange={(e) => setBasis(e.target.value as StemRights["basis"])}>
        {RIGHTS_BASES.map((b) => <option key={b} value={b}>{BASIS[b]}</option>)}
      </select></label>
      <label className="block">Made by, or rights held by <input className="min-h-9 w-full border bg-background px-1" value={holder} maxLength={200} onChange={(e) => setHolder(e.target.value)} /></label>
      {basis === "licensed" && <label className="block">Licence <input className="min-h-9 w-full border bg-background px-1" value={licence} maxLength={500} onChange={(e) => setLicence(e.target.value)} /></label>}
      {problem && <p role="alert">{problem}</p>}
      <button type="submit" disabled={busy}>Allow use of {stem.name}</button>
    </form>
  );
}

/** The measured level and waveform, and a warning when the sound will click each time it repeats (#1209). */
function Measured({ name, measures: m }: { name: string; measures: StemMeasures }) {
  const parts = unpackWave(m.wave), dB = (v: number) => v.toFixed(1).replace("-", "−");
  return (
    <>
      {parts.length > 0 && <svg role="img" aria-label={`Waveform of ${name}`} viewBox={`0 -127 ${parts.length} 254`} preserveAspectRatio="none" className="h-8 w-full">
        <path d={parts.map((p, i) => `M${i + 0.5} ${-p.high - 1}V${-p.low + 1}`).join("")} stroke="currentColor" />
      </svg>}
      <p>{m.integratedLufs === null ? "Too short or too quiet to measure its loudness." : `Loudness ${dB(m.integratedLufs)} LUFS.`}{m.truePeakDbtp !== null && ` Peak ${dB(m.truePeakDbtp)} dBTP.`}</p>
      {!m.loops && <p>Its end does not meet its start, so you may hear a click each time it repeats.</p>}
    </>
  );
}

type SourceKind = Emitter["kind"];
/** A source for this sound: at head height in the middle of the scene, called now and then around that place, or the same everywhere. It starts at the level measured for its kind. */
export function newSource(stem: ProjectStem, kind: SourceKind, id: string): Emitter {
  const gainDb = stem.measures ? levelFor(stem.measures.integratedLufs, stem.measures.truePeakDbtp, kind === "scatter" ? "one_shot" : "bed").gainDb : 0;
  const own = { id, name: stem.name.replace(/\.wav$/i, "").trim() || "Sound", gainDb, muted: false }, ref = referenceOf(stem), place = { anchorObjectId: null, position: { x: 0, y: 1.6, z: 0 }, distance: DEFAULT_DISTANCE };
  if (kind === "ambient") return { kind, ...own, stem: ref };
  if (kind === "point") return { kind, ...own, stem: ref, ...place };
  return { kind, ...own, stems: [ref], ...place, region: { x: 6, y: 2, z: 6 }, interval: { min: 3, max: 9 }, gainVaryDb: 6, pitchVary: 1, seed: 1 + Math.floor(Math.random() * 9999) };
}

export function SoundLibrary({ projectId, layout, sounds, onAdd }: { projectId: string; layout: SoundLayout; sounds: ReturnType<typeof useProjectSounds>; onAdd: (source: Emitter) => void }) {
  const [busy, setBusy] = useState(false), [note, setNote] = useState(""), [ending, setEnding] = useState<string | null>(null), [kept, setKept] = useState<string | null>(null), heading = useRef<HTMLHeadingElement>(null);
  const run = async (work: () => Promise<string>) => {
    setBusy(true);
    setNote("");
    try { setNote(await work()); } catch (e) { setNote(words(e)); }
    await sounds.refresh();
    setBusy(false);
    // The button that was pressed may be gone.
    if (!document.activeElement || document.activeElement === document.body) heading.current?.focus();
  };
  const full = layout.emitters.length >= MAX_SOURCES, place = (s: ProjectStem, kind: SourceKind) => onAdd(newSource(s, kind, `sound-${crypto.randomUUID().slice(0, 12)}`));
  const shown = (sounds.stems ?? []).filter((s) => s.state !== "withdrawn");
  return (
    <section aria-label="Project sounds" className="space-y-2">
      <h3 ref={heading} tabIndex={-1}>Project sounds</h3>
      <label className="block">Upload a WAV file (up to 25 MB, mono or stereo)
        <input type="file" accept=".wav,audio/wav" disabled={busy} className="block w-full" onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void run(async () => { const s = await addProjectStem(projectId, file); return s.state === "draft" ? `${s.name} is uploaded.` : `${s.name} was already here.`; });
        }} /></label>
      <p role="status" aria-live="polite">{busy ? "Working…" : note}</p>
      {sounds.error && <p role="alert">{sounds.error} <button type="button" onClick={() => { heading.current?.focus(); void sounds.refresh(); }}>Try again</button></p>}
      <ul className="space-y-2">
        {shown.map((s) => {
          const key = `${s.assetId}-${s.version}`;
          return (
            <li key={key} data-testid={`project-sound-${key}`} className="space-y-1 border p-2">
              <p>{s.name}{s.version > 1 && `, version ${s.version}`}, {(s.frames / s.sampleRate).toFixed(1)} s, {s.channels === 1 ? "mono" : "stereo"}</p>
              {s.available && s.measures && <Measured name={s.name} measures={s.measures} />}
              {!s.available ? <p>Its file was deleted from the project. Upload it again to use it.</p>
                : s.state === "draft" ? <RightsForm stem={s} busy={busy} onRelease={(rights) => void run(async () => { await releaseProjectStem(s, rights); return `${s.name} can now be placed.`; })} />
                : <>
                  <button type="button" disabled={busy || full} onClick={() => place(s, "point")}>Place {s.name}</button>{" "}
                  <button type="button" disabled={busy || full} onClick={() => place(s, "ambient")}>Play {s.name} everywhere</button>{" "}
                  <button type="button" disabled={busy || full} onClick={() => place(s, "scatter")}>Scatter {s.name}</button>{" "}
                  {ending === key ? <>
                    <span>No scene, take or review link will play it again.</span>{" "}
                    <button type="button" disabled={busy} onClick={() => { setEnding(null); void run(async () => { await withdrawProjectStem(s); return `${s.name} is withdrawn.`; }); }}>Withdraw {s.name} for good</button>{" "}
                    <button type="button" autoFocus onClick={() => { setEnding(null); setKept(key); }}>Keep it</button>
                  </> : <button type="button" autoFocus={kept === key} disabled={busy} onClick={() => setEnding(key)}>Withdraw {s.name}</button>}
                </>}
            </li>
          );
        })}
      </ul>
      {full && <p>A scene holds {MAX_SOURCES} sound sources, and this one is full.</p>}
    </section>
  );
}
