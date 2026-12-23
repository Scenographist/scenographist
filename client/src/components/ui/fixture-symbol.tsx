import { cn } from "@/lib/utils";

export const FIXTURE_TYPES = { profile: "P", fresnel: "F", wash: "W", moving: "M" } as const;
export type FixtureType = keyof typeof FIXTURE_TYPES;
const names: Record<FixtureType, string> = { profile: "profile", fresnel: "fresnel", wash: "LED wash", moving: "moving head" };

/**
 * A light-plot fixture symbol. Amber ring = no assigned fixture profile
 * (MVR/GDTF blocked); dashed = placement preview.
 */
export function FixtureSymbol({
  type,
  state = "default",
}: {
  type: FixtureType;
  state?: "default" | "selected" | "disabled" | "no-profile" | "preview";
}) {
  return (
    <span
      role="img"
      data-state={state}
      aria-label={`${names[type]}${state === "no-profile" ? ", no fixture profile" : state === "preview" ? ", placement preview" : ""}`}
      className={cn(
        "inline-flex h-5 w-5 items-center justify-center rounded-full border font-mono text-[10.5px]",
        state === "selected" && "border-primary text-primary ring-1 ring-primary",
        state === "disabled" && "opacity-50",
        state === "no-profile" && "border-amber-400 text-amber-400",
        state === "preview" && "border-dashed text-muted-foreground",
      )}
    >
      {FIXTURE_TYPES[type]}
    </span>
  );
}
