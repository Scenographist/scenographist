import { useId, useState } from "react";
import {
  RECEIVING_CHOOSER,
  RECEIVING_HELP,
  evidenceSummary,
  type Evidence,
  type ReceivingFormat,
} from "@/lib/receiving-help";

/**
 * Inline receiving-tool help (#362, #148) for one handoff format: a button
 * beside the export action opens it. Buttons only, so it works with a
 * keyboard, a screen reader or touch, with nothing on hover. It makes no
 * request: everything shown is static content from lib/receiving-help.
 */
export function ReceivingHelp({ format }: { format: ReceivingFormat }) {
  const entry = RECEIVING_HELP.find((e) => e.format === format);
  const [open, setOpen] = useState(false);
  const panelId = useId();
  if (!entry) return null;
  return (
    <div className="text-xs" data-testid={`receiving-help-${format}`}>
      <button
        type="button"
        className="min-h-11 text-left text-muted-foreground underline sm:min-h-0"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
      >
        {open
          ? `Hide ${entry.name} help`
          : `How to check the ${entry.name} file`}
      </button>
      {open && (
        <section
          id={panelId}
          aria-label={`${entry.name} help`}
          className="mt-2 space-y-2 rounded border p-3"
        >
          <h3 className="font-medium">{entry.expanded}</h3>
          <p>{entry.purpose}</p>
          <p>{entry.chooseWhen}</p>
          <p>
            <span className="font-medium">You get: </span>
            {entry.output} Units: {entry.units}. {entry.cost}
          </p>
          <p>
            <span className="font-medium">Example: </span>
            {entry.example}
          </p>
          <h4 className="font-medium">Check it in your program</h4>
          <ol className="list-decimal pl-4">
            {entry.check.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ol>
          <p>{entry.unitMismatch}</p>
          <h4 className="font-medium">If something is wrong</h4>
          <ul className="list-disc pl-4">
            {entry.recovery.map((r) => (
              <li key={r.problem}>
                {r.problem} {r.nextStep}
              </li>
            ))}
          </ul>
          <h4 className="font-medium">What has been tested</h4>
          <p data-testid="receiving-help-evidence-summary">
            {evidenceSummary(entry)}
          </p>
          <ul className="space-y-1">
            {entry.evidence.map((e) => (
              <li key={`${e.kind}-${"tool" in e ? e.tool : e.checker}`}>
                <EvidenceLine evidence={e} />
              </li>
            ))}
          </ul>
          <ul className="list-disc pl-4 text-muted-foreground">
            {entry.limits.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function EvidenceLine({ evidence: e }: { evidence: Evidence }) {
  if (e.kind === "receiver")
    return (
      <span>
        <strong>Tested</strong> in {e.tool} {e.version} on {e.date}. Came
        across: {e.cameAcross} Did not: {e.didNot}
      </span>
    );
  if (e.kind === "pending")
    return (
      <span>
        <strong>Pending</strong>: {e.tool}. {e.status} {e.nextStep}
      </span>
    );
  return (
    <span>
      <strong>File check only</strong> ({e.checker}, {e.date}): {e.note} This is
      not an import test.
    </span>
  );
}

/** "Which file do I need?": one button per need, the answer read out when chosen. */
export function ReceivingChooser() {
  const [chosen, setChosen] = useState<number | null>(null);
  const answerId = useId();
  return (
    <section
      aria-label="Which file do I need?"
      className="space-y-2 text-xs"
      data-testid="receiving-chooser"
    >
      <h3 className="font-medium">Which file do I need?</h3>
      <div
        role="group"
        aria-label="Your need"
        className="flex flex-col items-start gap-1"
      >
        {RECEIVING_CHOOSER.map((a, i) => (
          <button
            key={a.need}
            type="button"
            className="min-h-11 text-left underline sm:min-h-0"
            aria-pressed={chosen === i}
            aria-controls={answerId}
            onClick={() => setChosen(i)}
          >
            {a.need}
          </button>
        ))}
      </div>
      <p id={answerId} role="status" aria-live="polite">
        {chosen === null
          ? "Choose the need closest to yours."
          : RECEIVING_CHOOSER[chosen].answer}
      </p>
    </section>
  );
}
