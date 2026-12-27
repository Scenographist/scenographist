import { useState } from "react";
import { Link } from "wouter";
import type { EvidenceConflict } from "@shared/project-evidence";
import { Button } from "@/components/ui/button";
import { useDisplayUnits } from "@/lib/units";
import { sizesText } from "./statement-words";

export const conflictHref = (projectId: string, a: string, b: string) =>
  `/projects/${encodeURIComponent(projectId)}/references/conflict/${encodeURIComponent(a)}/${encodeURIComponent(b)}`;
export const aboutText = (names: string[]) => names.map((name) => `“${name}”`).join(", ");
const SHOWN = 5;

/** Each pair that disagrees, one link a pair. Three sizes for one thing make three pairs. */
export function ConflictList({ projectId, conflicts, label }: { projectId: string; conflicts: EvidenceConflict[]; label: string }) {
  const units = useDisplayUnits(), [all, setAll] = useState(false);
  return (
    <>
      <ul aria-label={label} className="rounded-md border bg-card px-4 text-sm">
        {conflicts.slice(0, all ? undefined : SHOWN).map(({ evidence: [a, b], axis, valuesMetres, outputs }) => <li key={`${a}:${b}`} className="border-b last:border-b-0">
          <Link href={conflictHref(projectId, a, b)} className="block min-h-11 break-words py-3 underline underline-offset-4 hover:text-primary">
            {axis[0].toUpperCase() + axis.slice(1)} of {aboutText(outputs)}: {sizesText(valuesMetres, units).join(" or ")}</Link>
        </li>)}
      </ul>
      {!all && conflicts.length > SHOWN && <Button type="button" variant="outline" className="min-h-11" onClick={() => setAll(true)}>Show all {conflicts.length}</Button>}
    </>
  );
}

/** Under one statement: the sizes it disagrees with. */
export function DisagreesWith({ projectId, itemId, conflicts }: { projectId: string; itemId: string; conflicts: EvidenceConflict[] }) {
  const units = useDisplayUnits(), mine = conflicts.filter(({ evidence }) => evidence.includes(itemId));
  if (!mine.length) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-3 px-4 text-xs">
      <span className="text-amber-700 dark:text-amber-400">Another statement gives a different {mine[0].axis}.</span>
      {mine.slice(0, SHOWN).map(({ evidence: [a, b], valuesMetres }) => <Link key={`${a}:${b}`} href={conflictHref(projectId, a, b)}
        className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-primary">Compare with {sizesText(valuesMetres, units)[a === itemId ? 1 : 0]}</Link>)}
      {mine.length > SHOWN && <span>{mine.length - SHOWN} more are listed in Knowledge.</span>}
    </p>
  );
}
