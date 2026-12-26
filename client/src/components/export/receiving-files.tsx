import { ReceivingChooser, ReceivingHelp } from "@/components/receiving-help/receiving-help";
import { RECEIVING_HELP } from "@/lib/receiving-help";
import { PACKS, type PackKind } from "./types";

/**
 * Receiving-tool help for the chosen pack (#148, #362), under Check files: how
 * to check each file in the program that receives it, and which receivers have
 * a dated record. Static text; it makes no request.
 */
export function ReceivingFiles({ kind }: { kind: PackKind }) {
  const title = PACKS.find((p) => p.kind === kind)!.title;
  const formats = RECEIVING_HELP.filter((e) => e.action.where === "export-dialog" && e.action.pack === title);
  return (
    <section aria-label="Receiving these files" className="space-y-2 border-t pt-3" data-testid="receiving-files">
      <p className="text-muted-foreground">Receiving these files</p>
      {formats.map((e) => (
        <ReceivingHelp key={e.format} format={e.format} />
      ))}
      <details>
        <summary className="flex min-h-11 cursor-pointer items-center sm:min-h-8">Not sure this is the right file?</summary>
        <ReceivingChooser />
      </details>
    </section>
  );
}
