/**
 * #384: the explicit, accessible way into VR for a frozen take. It is an
 * isolated control: Studio and Review mount it next to their desktop view.
 * Without WebXR it says so and leaves the desktop review in charge. Exiting
 * or a refused entry returns focus to the Enter button.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { XrWorld, Posture } from "@shared/xr/navigation";
import { VrController, type Origin, type XrSystemLike } from "@shared/xr/vr-session";
import { browserXr } from "@/lib/xr-system";
import type { XrStage } from "@/lib/xr-present";

export function VrEntry({ world, origin = {}, xr = browserXr(), stage }: {
  world: XrWorld; origin?: Origin; xr?: XrSystemLike | null;
  /** The desktop scene to draw in the headset. Without it only the pose is tracked. */
  stage?: () => XrStage | null;
}) {
  const enterRef = useRef<HTMLButtonElement>(null);
  // The controller asks for desktop focus while the immersive controls are still rendered; focus once Enter is back.
  const focusPending = useRef(false);
  const active = useRef<VrController | null>(null);
  const controller = useMemo(() => {
    const value: VrController = new VrController(world, { xr, present: stage && (async (session, space, kind) => {
      const { presentTake } = await import("@/lib/xr-present");
      await presentTake(stage, value, session, space, kind);
    }), focusDesktop: () => {
      if (active.current !== value) return;
      focusPending.current = true;
      setState("desktop");
      const last = value.events.at(-1);
      if (last?.type === "exited") setMessage(`Back in the desktop review of take ${last.takeId}`);
      enterRef.current?.focus();
    } });
    return value;
  }, [world, xr, stage]);
  const [supported, setSupported] = useState<boolean | null>(null);
  const [posture, setPosture] = useState<Posture>("seated");
  const [state, setState] = useState(controller.state);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    active.current = controller;
    setSupported(null); setState("desktop"); setMessage(null);
    let live = true;
    void controller.supported().then((ok) => { if (live) setSupported(ok); });
    return () => { live = false; active.current = null; void controller.exit(); };
  }, [controller]);

  useEffect(() => {
    if (state === "desktop" && focusPending.current) { focusPending.current = false; enterRef.current?.focus(); }
  }, [state, message]);

  const sync = () => {
    setState(controller.state);
    const last = controller.events.at(-1);
    if (last?.type === "entry-failed") setMessage(last.message);
    else if (last?.type === "exited") setMessage(`Back in the desktop review of take ${last.takeId}`);
    else if (last?.type === "entered") setMessage(last.floor === "estimated" ? "In VR. The floor height is estimated, so distances are not measurements." : "In VR");
  };
  const enter = async () => {
    if (!supported || controller.state !== "desktop") return;
    setMessage("Starting VR…");
    const starting = controller.enter(posture, origin);
    setState(controller.state);
    await starting;
    if (active.current === controller) sync();
  };
  const exit = async () => {
    const wasRequesting = controller.state === "requesting";
    await controller.exit();
    if (active.current !== controller) return;
    if (wasRequesting) { focusPending.current = true; setMessage("VR entry cancelled."); }
    sync();
  };
  const unavailable = supported === false ? "VR isn't available in this browser or on this device; the desktop review stays open." : null;

  return (
    <section aria-label="VR review" className="space-y-2" data-testid="vr-entry">
      {state === "desktop" ? (
        <>
          <fieldset className="flex gap-3" aria-label="Position">
            {(["seated", "standing"] as const).map((p) => (
              <label key={p} className="flex items-center gap-1">
                <input type="radio" name="vr-posture" value={p} checked={posture === p} onChange={() => setPosture(p)} />
                {p === "seated" ? "Seated" : "Standing"}
              </label>
            ))}
          </fieldset>
          <button ref={enterRef} type="button" className="h-11 rounded border px-3" aria-disabled={supported !== true}
            aria-describedby={unavailable ? "vr-unavailable" : undefined} onClick={() => void enter()}>
            Enter VR
          </button>
          {unavailable && <p id="vr-unavailable" className="text-xs text-muted-foreground">{unavailable}</p>}
        </>
      ) : (
        <div className="flex gap-2">
          <button type="button" className="h-11 rounded border px-3" onClick={() => void exit()}>{state === "requesting" ? "Cancel VR entry" : "Exit VR"}</button>
          {state !== "requesting" && <button type="button" className="h-11 rounded border px-3" onClick={() => { controller.resetOrigin(); sync(); }}>Reset view</button>}
        </div>
      )}
      {message && <p role="status" data-testid="vr-message">{message}</p>}
    </section>
  );
}
