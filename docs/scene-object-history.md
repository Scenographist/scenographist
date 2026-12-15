# Persisted scene object Undo and Redo

Refs #353, #5, #362. Main had no general object history. The earlier B1 browser
check could observe an input's native Undo buffer, so it was insufficient proof
of saved geometry. The corrected regression now polls the actual scene after
Undo, Redo and reopening from all three first-scene entries.

Accepted object edits retain bounded session snapshots: at most20steps and8MiB
of serialized snapshot data. Undo/Redo compute the existing replacementOps and
send them through the ordinary authenticated, validated, revision-guarded /ops
route. They are new accepted edits, not a direct cache or database rollback.
Server ownership, locks, geometry validation and derived provenance still apply.
Settings, take pointers and receipts are never restored from an old document.

Only acknowledged edits enter history. A refusal does not advance it. A foreign
revision, scene switch, take/settings change or reload clears it conservatively;
Undo cannot overwrite newer work. A late acknowledgement also cannot replace a
higher revision already in the client. A new edit after Undo discards Redo.
Large snapshots are omitted wholly, never partly restored. The limit is a
serialized-data bound, not a measured browser heap guarantee.

Full Studio exposes Undo scene edit / Redo scene edit and Commands entries.
Ctrl/Command+Z and Shift+Ctrl/Command+Z operate on objects when outside a text
editor; inputs keep their native text Undo. Existing planning/material/rail
history keeps its own scope. No server/schema/migration, credit, model or take
identity contract changed. Field mode retains its existing controls; returning
to Full Studio exposes this session history.

Fresh local evidence: all949client tests passed before the additional stale-ack
negative control; focused hook/history tests exercise actual inverse requests,
stable IDs, redo branching, refusal, foreign revisions and bounded snapshots.
The final counts and server-backed Chromium results are in the B1 handoff.
No claim about production, hardware or private design sign-off is made.
