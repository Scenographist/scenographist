/** What a session keeps, and what answers in it today: both pages about sessions say it. */
export function SessionToday() {
  return (
    <p className="rounded-md border bg-card p-3 text-xs leading-relaxed" data-testid="session-today">
      A session opens its scene in the Studio. It keeps what you ask there, the answers, text you have not sent yet and
      the change that waits for your decision. Today fixed rules read simple changes to one object, and other questions
      are kept without an answer.
    </p>
  );
}
