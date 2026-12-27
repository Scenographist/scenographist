/** Until the Studio shows sessions, both pages say what one can do. */
export function SessionToday() {
  return (
    <p className="rounded-md border bg-card p-3 text-xs leading-relaxed" data-testid="session-today">
      Today a session keeps a name for your work on one scene, and opens that scene in the Studio. The Studio does not show
      the session yet, and what you ask there is not saved in it.
    </p>
  );
}
