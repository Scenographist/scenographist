import { readFile, stat } from "node:fs/promises";
import { emptyRehearsalJournal, replayOfflineRehearsal } from "../shared/playback/offline-rehearsal";

const [planPath, journalPath, end] = process.argv.slice(2);
if (!planPath || !journalPath || (journalPath !== "--new" && !/^\d+$/.test(end ?? ""))) {
  throw new Error("Usage: node --import tsx script/rehearse-offline.ts PLAN.json (--new | JOURNAL.json THROUGH_WALL_SAMPLE)");
}
const parse = async (path: string) => {
  const limit = 8 * 1024 * 1024;
  const file = await stat(path);
  if (!file.isFile() || file.size > limit) throw new Error("Offline rehearsal input exceeds 8 MiB or is not a regular file");
  const bytes = await readFile(path);
  if (bytes.byteLength > limit) throw new Error("Offline rehearsal input exceeds 8 MiB");
  return JSON.parse(bytes.toString("utf8"));
};
const plan = await parse(planPath);
const result = journalPath === "--new" ? await emptyRehearsalJournal(plan) :
  await replayOfflineRehearsal(plan, await parse(journalPath), Number(end));
process.stdout.write(JSON.stringify(result, null, 2) + "\n");
