export interface ConsoleRow {
  time: string;
  message: string;
  failed: boolean;
  /** An inline action, e.g. the rail's undo link (#11). */
  action?: { label: string; run: () => void; disabled?: boolean };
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
          {r.action && (
            <button
              type="button"
              className="ml-3 underline disabled:no-underline disabled:text-muted-foreground"
              disabled={r.action.disabled}
              onClick={r.action.run}
            >
              {r.action.label}
            </button>
          )}
        </li>
      ))}
    </ol>
  );
}
