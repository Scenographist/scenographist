import { useId, type ComponentType } from "react";
import { useQuery } from "@tanstack/react-query";
import * as RadioGroupPrimitive from "@radix-ui/react-radio-group";
import { Cuboid, FileCode, Image, Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";

/** One message asks for one output (#838), so the choice is exclusive. */
export type ComposerOutput = "image" | "video" | "3d" | "cad";
export const COMPOSER_OUTPUTS: { id: ComposerOutput; label: string; icon: ComponentType<{ className?: string }> }[] = [
  { id: "image", label: "Image", icon: Image },
  { id: "video", label: "Video", icon: Video },
  { id: "3d", label: "3D", icon: Cuboid },
  { id: "cad", label: "CAD", icon: FileCode },
];
export const isComposerOutput = (value: unknown): value is ComposerOutput => COMPOSER_OUTPUTS.some((o) => o.id === value);
export const outputLabel = (output: ComposerOutput) => COMPOSER_OUTPUTS.find((o) => o.id === output)!.label;

/** `credits` is the approved price of one output; without it nothing is sent. */
interface DeclaredCapability { id: string; state: string; message: string; credits?: number }
interface Inventory { contract: string; capabilities: DeclaredCapability[] }
export type OutputGate = { ok: true; credits: number } | { ok: false; reason: string };

/**
 * Whether a message may ask for this output. It fails closed: the server must
 * declare `generation.image` available and give its approved price. A message
 * can only ever produce an image, so the other outputs are never sendable.
 */
export function outputGate(output: ComposerOutput, inventory: Inventory | undefined, failed: boolean): OutputGate {
  if (output !== "image") return { ok: false, reason: `${outputLabel(output)} can't be made from a message.` };
  if (failed) return { ok: false, reason: "Availability could not be checked." };
  if (!inventory) return { ok: false, reason: "Checking availability…" };
  const list = inventory.contract === "scenographist.capabilities/v1" && Array.isArray(inventory.capabilities) ? inventory.capabilities : [];
  const image = list.find((c) => c?.id === "generation.image");
  if (!image) return { ok: false, reason: "Image generation from a message has no approved price." };
  if (image.state !== "available") return { ok: false, reason: image.message || "Image generation is not available." };
  if (typeof image.credits !== "number" || !Number.isInteger(image.credits) || image.credits < 0)
    return { ok: false, reason: "Image generation from a message has no approved price." };
  return { ok: true, credits: image.credits };
}

export function useOutputGate(output: ComposerOutput) {
  const query = useQuery<Inventory>({ queryKey: ["/api/capabilities"], staleTime: 30_000 });
  return {
    gate: outputGate(output, query.data, query.isError),
    /** The gate from a fresh read, for the moment of confirmation. */
    recheck: async () => {
      const { data, isError } = await query.refetch();
      return outputGate(output, data, isError);
    },
  };
}

const credits = (n: number) => `${n} ${n === 1 ? "credit" : "credits"}`;

export function OutputChoice({ value, onChange, testPrefix, className }: {
  value: ComposerOutput;
  onChange: (output: ComposerOutput) => void;
  testPrefix: string;
  className?: string;
}) {
  const move = (event: React.KeyboardEvent<HTMLElement>) => {
    // Focus and choice move together at once, as in the filter sheet (#154).
    const here = COMPOSER_OUTPUTS.findIndex((o) => o.id === (event.target as HTMLElement).getAttribute("value"));
    const step = ({ ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 } as Record<string, number>)[event.key];
    if (here < 0 || !step) return;
    event.preventDefault();
    const next = COMPOSER_OUTPUTS[(here + step + COMPOSER_OUTPUTS.length) % COMPOSER_OUTPUTS.length];
    onChange(next.id);
    event.currentTarget.querySelector<HTMLElement>(`[role="radio"][value="${next.id}"]`)?.focus();
  };
  return (
    <RadioGroupPrimitive.Root value={value} onValueChange={(v) => onChange(v as ComposerOutput)} aria-label="Output" className={className} onKeyDownCapture={move}>
      {COMPOSER_OUTPUTS.map(({ id, label, icon: Icon }) => (
        <RadioGroupPrimitive.Item key={id} value={id} aria-label={label} asChild>
          <Button variant={value === id ? "default" : "outline"} className="min-h-11 justify-start gap-1.5 rounded-md sm:min-h-9" data-testid={`${testPrefix}-${id}`}>
            <Icon className="h-4 w-4" />
            <span className={cn(value === id && "underline underline-offset-4")}>{label}</span>
          </Button>
        </RadioGroupPrimitive.Item>
      ))}
    </RadioGroupPrimitive.Root>
  );
}

/** What Send would do, in words, and the free way on when it can't. */
export function OutputStatus({ id, output, gate, onFreeScene }: { id: string; output: ComposerOutput; gate: OutputGate; onFreeScene: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      <p id={id} role="status" data-testid="composer-output-status">
        1 output · {outputLabel(output)} · {gate.ok ? `${credits(gate.credits)}, asked before it runs` : <>can't be sent. {gate.reason} Your text stays here.</>}
      </p>
      {!gate.ok && (
        <Button variant="outline" size="sm" className="h-11 sm:h-8 text-xs" onClick={onFreeScene} data-testid="button-free-scene">
          Build it as a free scene
        </Button>
      )}
    </div>
  );
}

/** The confirmation before a priced message. Cancel is free and keeps the text. */
export function OutputConfirm({ output, price, onCancel, onConfirm, returnFocus }: {
  output: ComposerOutput;
  /** null while closed. */
  price: number | null;
  onCancel: () => void;
  onConfirm: () => void;
  returnFocus: () => void;
}) {
  const detail = useId();
  return (
    <AlertDialog open={price !== null} onOpenChange={(open) => { if (!open) onCancel(); }}>
      <AlertDialogContent aria-describedby={detail} onCloseAutoFocus={(event) => { event.preventDefault(); returnFocus(); }}>
        <AlertDialogHeader>
          <AlertDialogTitle>Make 1 {outputLabel(output).toLowerCase()}?</AlertDialogTitle>
          <AlertDialogDescription id={detail}>
            This uses {credits(price ?? 0)}. Cancel uses none and keeps your text.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={(event) => { event.preventDefault(); onConfirm(); }}>Use {credits(price ?? 0)}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
