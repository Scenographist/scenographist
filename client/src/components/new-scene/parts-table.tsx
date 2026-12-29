import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LengthInput } from "@/components/ui/length-input";
import type { DisplayUnits } from "@/lib/units";
import type { Breakdown, BreakdownRow } from "@shared/breakdown";
import { lengthInput } from "@shared/units";
import { capital, touch } from "./scene-form";
import { assumedAxes, sizeSources, type PartRow } from "./size-source";
import type { PartsDraft } from "./use-parts-draft";
import { axes } from "./new-scene-sheet";

const headings = ["#", "Element", "Type", "Qty", "", "Where the size comes from", "Material", "In your words", ""];
/** A cell of the table; below `xl` a part of its card, under its own caption. */
const cell = "p-2 align-top max-xl:block max-xl:p-0";
const wide = "max-xl:col-span-2 sm:max-xl:col-span-4";
const Caption = ({ children }: { children: ReactNode }) => <span aria-hidden className="mb-1 block text-muted-foreground xl:hidden">{children}</span>;

/** The parts of the draft, each with its sizes and where they come from, beside the brief its phrases come from. */
export function PartsTable({ parts, breakdown, brief, units, disabled }: {
  parts: PartsDraft;
  breakdown: Breakdown;
  brief: string;
  units: DisplayUnits;
  disabled: boolean;
}) {
  const { hover, setHover, table, rowKey, addRow, deleteRow, editRow } = parts;
  const sizeHeading = units === "imperial" ? "Size (ft & in)" : "Size (metres)";
  const active = hover === null ? null : breakdown.rows[hover]?.source;
  // Every attributed phrase, numbered like its row; the active row wins overlaps.
  const sourceMarks = (() => {
    const all = breakdown.rows
      .map((row, i) => ({ index: i, source: row.source }))
      .filter((m): m is { index: number; source: NonNullable<BreakdownRow["source"]> } => !!m.source && m.source.end <= brief.length);
    const ordered = [...all.filter((m) => m.index === hover), ...all.filter((m) => m.index !== hover)];
    const kept: typeof all = [];
    for (const m of ordered)
      if (!kept.some((k) => m.source.start < k.source.end && k.source.start < m.source.end)) kept.push(m);
    return kept.sort((a, b) => a.source.start - b.source.start);
  })();
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-3">
      <legend className="sr-only">Parts</legend>
      <div className={brief ? "grid gap-4 min-[1400px]:grid-cols-[15rem_minmax(0,1fr)] min-[1400px]:items-start" : ""}>
        {brief && <div role="region" aria-label="Brief source" tabIndex={0} className="max-h-40 overflow-y-auto border p-3 whitespace-pre-wrap break-words leading-6 min-[1400px]:max-h-[60vh]">
          {sourceMarks.length
            ? sourceMarks.map((m, k) => {
                const from = k === 0 ? 0 : sourceMarks[k - 1].source.end;
                const text = brief.slice(m.source.start, m.source.end);
                const isActive = active && m.index === hover;
                return (
                  <span key={m.index}>
                    {brief.slice(from, m.source.start)}
                    <sup aria-hidden className={isActive ? "text-primary" : "text-muted-foreground"}>{m.index + 1}</sup>
                    {isActive ? (
                      <mark className="bg-primary/15 text-foreground">{text}</mark>
                    ) : (
                      <span className="underline decoration-dotted underline-offset-4" data-source-row={m.index + 1}>{text}</span>
                    )}
                    {k === sourceMarks.length - 1 && brief.slice(m.source.end)}
                  </span>
                );
              })
            : brief}
        </div>}
        <div ref={table} role="region" aria-label="Breakdown elements" className="min-w-0 xl:overflow-x-auto">
          <table className="w-full border-collapse text-left max-xl:block xl:min-w-[64rem]">
            <thead className="max-xl:hidden">
              <tr>
                {headings.map((h, k) => (
                  <th className="border-b p-2 font-normal text-muted-foreground" key={k}>
                    {k === 4 ? sizeHeading : h || <span className="sr-only">Actions</span>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="max-xl:block max-xl:space-y-3">
              {breakdown.rows.map((row, i) => (
                <tr
                  key={rowKey(i)}
                  data-testid="part"
                  className="border-b max-xl:grid max-xl:grid-cols-2 max-xl:gap-3 max-xl:rounded-md max-xl:border max-xl:p-3 sm:max-xl:grid-cols-4"
                  onMouseEnter={() => setHover(i)}
                  onMouseLeave={(event) => { if (!event.currentTarget.contains(document.activeElement)) setHover(null); }}
                  onFocus={() => setHover(i)}
                  onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setHover(null); }}
                >
                  <td className={`${cell} text-muted-foreground max-xl:hidden`}>{i + 1}</td>
                  <td className={`${cell} max-xl:col-span-2`}>
                    <Caption>{i + 1} · Element</Caption>
                    <Input
                      aria-label={`Element ${i + 1}`}
                      className={`min-w-28 ${touch}`}
                      value={row.element}
                      onChange={(e) =>
                        editRow(i, { element: e.target.value })
                      }
                    />
                  </td>
                  <td className={cell}>
                    <Caption>Type</Caption>
                    <select
                      aria-label={`Type ${i + 1}`}
                      className={`w-full min-w-20 rounded-md border bg-background p-1 ${touch}`}
                      value={row.type}
                      onChange={(e) =>
                        editRow(i, {
                          type: e.target.value as BreakdownRow["type"],
                        })
                      }
                    >
                      {["set", "prop", "light", "people"].map((t) => (
                        <option key={t}>{t}</option>
                      ))}
                    </select>
                  </td>
                  <td className={cell}>
                    <Caption>Quantity</Caption>
                    <Input
                      aria-label={`Quantity ${i + 1}`}
                      className={`xl:w-16 ${touch}`}
                      type="number"
                      min="1"
                      value={row.quantity}
                      onChange={(e) =>
                        editRow(i, { quantity: e.target.valueAsNumber })
                      }
                    />
                  </td>
                  <td className={`${cell} ${wide}`}>
                    <Caption>{sizeHeading}</Caption>
                    <div className="grid grid-cols-3 gap-2 xl:min-w-56">
                      {axes.map((axis) => (
                        <label key={axis} className="min-w-0 text-muted-foreground">
                          <span aria-hidden>{capital(axis)}</span>
                          <LengthInput aria-label={`${axis} ${i + 1}`} className={`px-2 text-foreground ${touch}`} min={0.01} value={row.size[axis]} onCommit={v => editRow(i, {size:{...row.size,[axis]:v}})} />
                        </label>
                      ))}
                    </div>
                  </td>
                  <td className={`${cell} ${wide} outline-none xl:min-w-44`} tabIndex={-1} data-testid="size-source">
                    <Caption>Where the size comes from</Caption>
                    <SizeSourceCell row={row} number={i + 1} brief={brief} units={units} onKeep={(assumedSize) => editRow(i, { assumedSize })} />
                  </td>
                  <td className={`${cell} max-xl:col-span-2`}>
                    <Caption>Material</Caption>
                    <Input
                      aria-label={`Material ${i + 1}`}
                      className={`min-w-28 ${touch}`}
                      value={row.material}
                      onChange={(e) =>
                        editRow(i, { material: e.target.value })
                      }
                    />
                  </td>
                  <td className={`${cell} max-xl:col-span-2`}>
                    <Caption>In your words</Caption>
                    <Input
                      aria-label={`Source ${i + 1}`}
                      className={`min-w-32 ${touch}`}
                      value={row.sourcePhrase ?? ""}
                      onChange={(e) =>
                        editRow(i, {
                          sourcePhrase: e.target.value || null,
                        })
                      }
                    />
                    {row.assumed && (
                      <span className="text-muted-foreground">Not in your words</span>
                    )}
                  </td>
                  <td className={`${cell} ${wide}`}>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="touch:min-h-11 xl:border-0"
                      data-delete
                      aria-label={`Delete element ${i + 1}`}
                      title={breakdown.rows.length <= 1 ? "A breakdown needs at least one element" : undefined}
                      disabled={breakdown.rows.length <= 1}
                      onClick={(e) => {
                        // The row goes with its button: the part that takes its place, or the one before, has the focus next.
                        const part = e.currentTarget.closest("tr");
                        (part?.nextElementSibling ?? part?.previousElementSibling)?.querySelector<HTMLElement>("[data-delete]")?.focus({ preventScroll: true });
                        deleteRow(i);
                      }}
                    >
                      <span aria-hidden className="max-xl:hidden">×</span><span className="xl:hidden">Delete</span>
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <Button type="button" variant="outline" className={touch} onClick={addRow}>
        + Add element
      </Button>
    </fieldset>
  );
}

/** Where a part's three sizes come from: one line when they agree, else a line for each source. */
function SizeSourceCell({ row, number, brief, units, onKeep }: {
  row: PartRow;
  number: number;
  brief: string;
  units: DisplayUnits;
  onKeep: (assumedSize: PartRow["assumedSize"]) => void;
}) {
  const sources = sizeSources(row, brief), assumed = assumedAxes(row);
  const kinds = Array.from(new Set(axes.map((axis) => sources[axis])));
  // As the size fields show them, never rounded: this is what is being kept.
  const lengths = assumed.map((axis) => lengthInput(row.size[axis], units));
  const keep = `${new Set(lengths).size > 1 ? lengths.join(" × ") : lengths[0]}${units === "metric" ? " m" : ""}`;
  return (
    <>
      {kinds.map((kind) => (
        <p key={kind} className={kind === "Assumed" ? "text-amber-700 dark:text-amber-400" : kind === "Not recorded" ? "text-muted-foreground" : undefined}>
          {kinds.length > 1 && `${capital(axes.filter((axis) => sources[axis] === kind).join(", "))}: `}{kind}
        </p>
      ))}
      {!!assumed.length && (
        // The button goes with its press: the cell it was in takes the focus, and says what the sizes are now.
        <Button type="button" variant="outline" size="sm" className="mt-1 h-auto whitespace-normal px-2 touch:min-h-11" aria-label={`Keep ${keep}, element ${number}`}
          onClick={(e) => { e.currentTarget.closest("td")?.focus(); onKeep({}); }}>
          Keep {keep}
        </Button>
      )}
    </>
  );
}
