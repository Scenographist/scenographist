import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LengthInput } from "@/components/ui/length-input";
import { formatLength, type DisplayUnits } from "@/lib/units";
import type { Breakdown, BreakdownRow } from "@shared/breakdown";
import type { PartsDraft } from "./use-parts-draft";
/** The parts draft as an editable table, beside the brief its phrases come from. */
export function PartsTable({ parts, breakdown, brief, units, onReview }: {
  parts: PartsDraft;
  breakdown: Breakdown;
  brief: string;
  units: DisplayUnits;
  onReview: () => void;
}) {
  const { saving, hover, setHover, summary, change, addRow, deleteRow, editRow, saveNow } = parts;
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
    <>
      <div className="flex items-center justify-between">
        <span>
          {saving
            ? "Saving edits…"
            : "Draft breakdown · every cell is editable"}
        </span>
        <span>{summary?.elementCount ?? 0} elements</span>
      </div>
      <div className="grid sm:grid-cols-4 gap-3">
        {(["period", "mood"] as const).map((key) => (
          <label key={key}>
            {key}
            <Input
              value={breakdown.header[key]}
              onChange={(e) =>
                change({
                  ...breakdown,
                  header: {
                    ...breakdown.header,
                    [key]: e.target.value,
                  },
                })
              }
            />
          </label>
        ))}
        <label>
          Palette
          <Input
            value={breakdown.header.palette.join(", ")}
            onChange={(e) =>
              change({
                ...breakdown,
                header: {
                  ...breakdown.header,
                  palette: e.target.value
                    .split(",")
                    .map((v) => v.trim())
                    .filter(Boolean),
                },
              })
            }
          />
          <div className="flex gap-1 mt-1">
            {breakdown.header.palette.map((colour, i) => (
              <span
                key={i}
                className="h-3 w-3 border"
                style={{ backgroundColor: colour }}
              />
            ))}
          </div>
        </label>
        <label>
          Performers
          <Input
            type="number"
            min="0"
            value={breakdown.header.performerCount}
            onChange={(e) =>
              change({
                ...breakdown,
                header: {
                  ...breakdown.header,
                  performerCount: e.target.valueAsNumber,
                },
              })
            }
          />
        </label>
      </div>
      <div className="grid lg:grid-cols-[1fr_3fr] gap-4">
        <div role="region" aria-label="Brief source" className="border p-3 whitespace-pre-wrap leading-6">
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
        </div>
        <div role="region" aria-label="Breakdown elements" tabIndex={0} className="overflow-x-auto">
          <table className="w-full min-w-[56rem] border-collapse text-left">
            <thead>
              <tr>
                {[
                  "#",
                  "Element",
                  "Type",
                  "Qty",
                  units === "imperial" ? "Size (ft & in)" : "Size (metres)",
                  "Material",
                  "Source",
                  "",
                ].map((h, k) => (
                  <th className="border-b p-2" key={k}>
                    {h || <span className="sr-only">Actions</span>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {breakdown.rows.map((row, i) => (
                <tr
                  key={i}
                  className="border-b"
                  onMouseEnter={() => setHover(i)}
                  onMouseLeave={(event) => { if (!event.currentTarget.contains(document.activeElement)) setHover(null); }}
                  onFocus={() => setHover(i)}
                  onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setHover(null); }}
                >
                  <td className="p-2 text-muted-foreground">{i + 1}</td>
                  <td>
                    <Input
                      aria-label={`Element ${i + 1}`}
                      className="min-w-32"
                      value={row.element}
                      onChange={(e) =>
                        editRow(i, { element: e.target.value })
                      }
                    />
                  </td>
                  <td>
                    <select
                      aria-label={`Type ${i + 1}`}
                      className="bg-background border p-1"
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
                  <td>
                    <Input
                      aria-label={`Quantity ${i + 1}`}
                      className="w-16"
                      type="number"
                      min="1"
                      value={row.quantity}
                      onChange={(e) =>
                        editRow(i, { quantity: e.target.valueAsNumber })
                      }
                    />
                  </td>
                  <td>
                    {(["width", "depth", "height"] as const).map(
                      (axis) => (
                        <label
                          key={axis}
                          className="inline-flex items-center"
                        >
                          <span className="sr-only">{axis}</span>
                          <LengthInput aria-label={`${axis} ${i + 1}`} className="w-32" min={0.01} value={row.size[axis]} onCommit={v => editRow(i, {size:{...row.size,[axis]:v}})} />
                          <span className="text-muted-foreground mr-1 whitespace-nowrap">
                            {formatLength(row.size[axis])}
                          </span>
                        </label>
                      ),
                    )}
                  </td>
                  <td>
                    <Input
                      aria-label={`Material ${i + 1}`}
                      className="min-w-28"
                      value={row.material}
                      onChange={(e) =>
                        editRow(i, { material: e.target.value })
                      }
                    />
                  </td>
                  <td>
                    <Input
                      aria-label={`Source ${i + 1}`}
                      className="min-w-40"
                      value={row.sourcePhrase ?? ""}
                      onChange={(e) =>
                        editRow(i, {
                          sourcePhrase: e.target.value || null,
                        })
                      }
                    />
                    {row.assumed && (
                      <span className="text-amber-500">assumed</span>
                    )}
                  </td>
                  <td>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={`Delete element ${i + 1}`}
                      title={breakdown.rows.length <= 1 ? "A breakdown needs at least one element" : undefined}
                      disabled={saving || breakdown.rows.length <= 1}
                      onClick={() => deleteRow(i)}
                    >
                      ×
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className="flex flex-col sm:flex-row gap-3">
        <Button type="button" variant="outline" disabled={saving} onClick={addRow}>
          + Add element
        </Button>
        <Button
          disabled={saving}
          onClick={async () => {
            if (await saveNow()) onReview();
          }}
        >
          Review confirmation
        </Button>
      </div>
    </>
  );
}
