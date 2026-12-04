export interface OutputRow {
  id: string;
  status: string;
  mode: string;
  url?: string | null;
  error?: string | null;
}
export function StudioOutputs({ rows }: { rows: OutputRow[] }) {
  return (
    <ul className="font-mono text-xs p-3 space-y-2">
      <li className="text-muted-foreground">
        Recent account jobs · scene grouping is not yet available.
      </li>
      {rows.map((row) => (
        <li key={row.id}>
          {row.mode} · {row.status} {row.error}
          {row.url && (
            <a href={row.url} className="underline ml-2">
              Open output
            </a>
          )}
        </li>
      ))}
    </ul>
  );
}
