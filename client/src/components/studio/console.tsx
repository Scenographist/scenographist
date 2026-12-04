export interface ConsoleRow {
  time: string;
  message: string;
  failed: boolean;
}
export function StudioConsole({ rows }: { rows: ConsoleRow[] }) {
  return (
    <ol className="font-mono text-xs p-3 space-y-1">
      {!rows.length && (
        <li className="text-muted-foreground">
          No operations in this session.
        </li>
      )}
      {rows.map((r, i) => (
        <li key={i} className={r.failed ? "text-destructive" : ""}>
          <time className="text-muted-foreground mr-3">
            {new Date(r.time).toLocaleTimeString()}
          </time>
          {r.message}
        </li>
      ))}
    </ol>
  );
}
