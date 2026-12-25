import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useShortcut } from "@/lib/shortcuts";
import { browserXr } from "@/lib/xr-system";
import type { XrStage } from "@/lib/xr-present";
import type { XrWorld } from "@shared/xr/navigation";
import type { Origin } from "@shared/xr/vr-session";
import { VrEntry } from "@/components/xr/vr-entry";

type Readiness = "checking" | "unavailable" | "detected" | "failed";

const status: Record<Readiness, string> = {
  checking: "Checking headset support…",
  unavailable: "Immersive VR is unavailable in this browser or on this device.",
  detected: "This browser supports immersive VR. The review also stays on screen.",
  failed: "The browser couldn't check headset support.",
};

export function HeadsetReadiness({ takeName, position, world, origin, stage, onContinue }: {
  takeName: string;
  position: string | null;
  /** The take on screen, as VR moves through it. */
  world: XrWorld;
  origin: Origin;
  stage: () => XrStage | null;
  onContinue: () => void;
}) {
  const details = useRef<HTMLDetailsElement>(null);
  const summary = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const [readiness, setReadiness] = useState<Readiness>("checking");

  const show = useCallback(() => {
    if (details.current) details.current.open = true;
    summary.current?.focus();
  }, []);
  useShortcut({ id: "review-headset", label: "Check headset support", key: "", run: show });

  const detected = readiness === "detected";
  useEffect(() => {
    // Once found, keep Enter VR mounted: closing this panel must not end a session.
    if (!open || detected) return;
    let live = true;
    async function check() {
      try {
        const supported = await browserXr()?.isSessionSupported("immersive-vr");
        if (live) setReadiness(supported ? "detected" : "unavailable");
      } catch {
        if (live) setReadiness("failed");
      }
    }
    void check();
    return () => { live = false; };
  }, [open, detected]);

  return (
    <details ref={details} className="relative shrink-0 border-t px-3 font-mono text-xs" onToggle={(event) => {
      const expanded = event.currentTarget.open;
      if (expanded && !detected) setReadiness("checking");
      setOpen(expanded);
    }}>
      <summary ref={summary} className="min-h-11 cursor-pointer py-3 focus-visible:outline focus-visible:outline-2">
        Headset review
      </summary>
      <section aria-label="Headset readiness" className="absolute inset-x-2 bottom-full z-20 max-h-[50dvh] max-w-sm space-y-2 overflow-auto rounded border bg-card p-3 shadow-lg">
        <h2 className="font-serif text-xl leading-tight">Headset readiness</h2>
        <p className="break-words">{takeName}{position && ` · ${position}`}</p>
        <p role="status" className="text-muted-foreground">{status[readiness]}</p>
        {detected && <VrEntry world={world} origin={origin} stage={stage} />}
        <Button type="button" className="min-h-11" onClick={() => {
          if (details.current) details.current.open = false;
          onContinue();
        }}>Continue on screen</Button>
      </section>
    </details>
  );
}
