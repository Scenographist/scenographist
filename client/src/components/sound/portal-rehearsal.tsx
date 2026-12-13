/**
 * Doorway rehearsal (#417): shows whether the direct path between one source
 * and one listener is open or blocked, the predicted change and its basis,
 * and what data is missing. Gated by `portalGate`: until #417's
 * prerequisites are recorded it shows only why it is unavailable. It is not
 * mounted anywhere; S02 owns the Studio shell.
 *
 * Everything audible is also visible, so muted and keyboard-only use expose
 * the same state. Its live region announces only doorway changes; cue
 * announcements belong to the rehearsal panel.
 */
import { useEffect, useRef, useState } from "react";
import {
  PORTAL_ALGORITHM,
  portalGate,
  predict,
  relativeDb,
  type PortalInput,
  type Prediction,
} from "@shared/sound/portal";

const PATH_TEXT: Record<Prediction["path"], string> = {
  same_room: "Same room: the direct path does not cross the wall.",
  through_opening: "Direct path open: it passes through the doorway.",
  through_closed_leaf: "Direct path blocked by the closed doorway.",
  through_wall: "Direct path blocked by the wall: it misses the doorway.",
  unknown: "Direct path unknown: there is no doorway on this wall.",
};

const db = (v: number) =>
  `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)} dB`;

export function PortalRehearsal({
  input,
  evidence,
  muted,
  sampleRate = 48000,
  onOpenChange,
}: {
  input: PortalInput;
  evidence: {
    takeIntegrationRef: string | null;
    listeningEvidenceRef: string | null;
  };
  muted: boolean;
  sampleRate?: number;
  onOpenChange?: (open: boolean) => void;
}) {
  const gate = portalGate(evidence);
  const [open, setOpen] = useState(input.portal?.open ?? false);
  const [history, setHistory] = useState<boolean[]>([]);
  const [now, setNow] = useState<Prediction | null>(null);
  const [other, setOther] = useState<Prediction | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const undoRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let live = true;
    const at = (o: boolean): PortalInput =>
      input.portal ? { ...input, portal: { ...input.portal, open: o } } : input;
    void Promise.all([
      predict(at(open), sampleRate),
      predict(at(!open), sampleRate),
    ]).then(([a, b]) => {
      if (!live) return;
      setNow(a);
      setOther(b);
    });
    return () => {
      live = false;
    };
  }, [input, open, sampleRate]);

  if (!gate.open)
    return (
      <section aria-label="Doorway acoustics">
        <p>{gate.message}</p>
      </section>
    );

  const change = (next: boolean, record: boolean) => {
    if (record) setHistory((h) => [...h, open]);
    setOpen(next);
    setAnnouncement(`Doorway ${next ? "open" : "closed"}.`);
    onOpenChange?.(next);
  };
  const toggleLabel = open ? "Doorway open" : "Doorway closed";
  const delta =
    now && other && now.gain > 0 && other.gain > 0
      ? relativeDb(now.gain, other.gain)
      : null;

  return (
    <section aria-label="Doorway acoustics" data-testid="portal-rehearsal">
      <h3>Doorway {input.portal?.id ?? "(none)"}</h3>
      <p data-testid="portal-path">
        {now ? PATH_TEXT[now.path] : "Working out the direct path…"}
      </p>
      {muted && (
        <p>Sound is muted. The doorway's effect is shown here instead.</p>
      )}
      {input.portal && (
        <button
          type="button"
          aria-pressed={open}
          onClick={() => change(!open, true)}
        >
          {toggleLabel}
        </button>
      )}
      <button
        type="button"
        ref={undoRef}
        disabled={history.length === 0}
        onClick={() => {
          const prev = history[history.length - 1];
          setHistory((h) => h.slice(0, -1));
          change(prev, false);
          undoRef.current?.focus();
        }}
      >
        Undo doorway change
      </button>
      {now && other && (
        <dl>
          <dt>
            Predicted change if the doorway is {open ? "closed" : "opened"}
          </dt>
          <dd data-testid="portal-change">
            {delta === null ? "No change can be predicted." : db(delta)}
          </dd>
          <dt>Basis</dt>
          <dd data-testid="portal-basis">
            {other.basis.note} Geometry revision {other.geometryRevision};{" "}
            {PORTAL_ALGORITHM}; onset {now.onsetSamples} samples at{" "}
            {now.sampleRate} Hz. Predicted, not heard.
          </dd>
        </dl>
      )}
      {now && now.missing.length > 0 && (
        <ul aria-label="Missing data">
          {now.missing.map((m) => (
            <li key={m.what}>
              {m.what}. Next: {m.action}
            </li>
          ))}
        </ul>
      )}
      <p role="status" aria-live="polite" data-testid="portal-announcement">
        {announcement}
      </p>
    </section>
  );
}
