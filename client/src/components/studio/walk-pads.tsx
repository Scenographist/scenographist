/** Buttons that walk and turn while they are held, for touch, a mouse, a keyboard or a switch. */
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Way } from "./walk-controller";

const PADS: { way: Way; label: string; glyph: string }[] = [
  { way: "turn-left", label: "Turn left", glyph: "↶" }, { way: "forward", label: "Walk forward", glyph: "↑" },
  { way: "back", label: "Walk back", glyph: "↓" }, { way: "turn-right", label: "Turn right", glyph: "↷" },
];

export function WalkPads({ press, pressed, mobile = false }: { press: (way: Way, on: boolean) => void; pressed?: ReadonlySet<string>; mobile?: boolean }) {
  return <>
    {PADS.map(({ way, label, glyph }) => (
          <Button key={way} type="button" size="sm" variant={pressed?.has(way) ? "secondary" : "outline"} aria-label={label} title={`${label}: hold, or tap for one step`}
            className={cn("touch-none select-none", mobile ? "min-h-[48px] min-w-[48px] flex-1 text-base" : "min-w-9")}
            onContextMenu={(event) => event.preventDefault()}
            onPointerDown={(event) => { event.currentTarget.setPointerCapture?.(event.pointerId); press(way, true); }}
            onPointerUp={() => press(way, false)} onPointerCancel={() => press(way, false)} onLostPointerCapture={() => press(way, false)}
            // A click with no pointer behind it, from a screen reader or voice control, is one step.
            onClick={(event) => { if (event.detail === 0) { press(way, true); press(way, false); } }}
            // Enter and Space hold it down too.
            onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); press(way, true); } }}
            onKeyUp={(event) => { if (event.key === "Enter" || event.key === " ") press(way, false); }} onBlur={() => press(way, false)}>
            <span aria-hidden>{glyph}</span>
          </Button>
        ))}
  </>;
}
