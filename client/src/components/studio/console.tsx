export interface ConsoleAction {
  label: string;
  run: () => void;
  disabled?: boolean;
  /** Plain text shown after the action, e.g. what the rail's undo reverts. */
  note?: string;
}
export interface ConsoleRow {
  time: string;
  message: string;
  failed: boolean;
  /** An inline action, e.g. the rail's undo link (#11). */
  action?: ConsoleAction;
  /** Further inline actions after the first, e.g. opening the take a command saved. */
  more?: ConsoleAction[];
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
          {[r.action, ...(r.more ?? [])].map(
            (a, j) =>
              a && (
                <span key={j}>
                  <button
                    type="button"
                    className="ml-3 underline disabled:no-underline disabled:text-muted-foreground"
                    disabled={a.disabled}
                    onClick={a.run}
                  >
                    {a.label}
                  </button>
                  {a.note && (
                    <span className="ml-2 text-muted-foreground">{a.note}</span>
                  )}
                </span>
              ),
          )}
        </li>
      ))}
    </ol>
  );
}
