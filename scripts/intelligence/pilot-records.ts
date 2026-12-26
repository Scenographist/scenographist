/**
 * Withdrawing a studio from the pilot study, and restoring a backup without bringing anyone back (#579).
 * Contract: docs/pilot-study-procedure.md, "Handling the records".
 *
 * A folder holds `ledger.json` and `files/<studio>/`. The list of withdrawals is kept somewhere else, outside
 * the backups, and only grows. The owner keeps its newest digest, so an older copy of the list is refused too. A
 * list that only has more names is accepted: a withdrawal that was cut short leaves one. Run one command at a time.
 *
 *   node --import tsx scripts/intelligence/pilot-records.ts withdraw --folder <dir> --withdrawals <file> --head <digest|none> --studio <id>
 *   node --import tsx scripts/intelligence/pilot-records.ts backup   --folder <dir> --backups <dir> --delete-by <date> --withdrawals <file> --head <digest|none>
 *   node --import tsx scripts/intelligence/pilot-records.ts expire   --backups <dir>
 *   node --import tsx scripts/intelligence/pilot-records.ts restore  --backup <dir> --folder <new dir> --withdrawals <file> --head <digest>
 *   node --import tsx scripts/intelligence/pilot-records.ts check    --folder <dir> --withdrawals <file> --head <digest>
 */
import { closeSync, cpSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { summarizeRevisionPilot } from "../../shared/acceptance/revision-pilot";
import { fieldId, hashRecord, instant } from "../../shared/venue/operations";

const listSchema = z.object({ version: z.literal(1), withdrawn: z.array(z.object({ studio: fieldId, at: instant }).strict()).max(12) }).strict()
  .refine((l) => new Set(l.withdrawn.map((w) => w.studio)).size === l.withdrawn.length, "A studio is listed twice");
export type Withdrawals = z.infer<typeof listSchema>;
type Ledger = { assignments: ({ studio: string } & Record<string, unknown>)[] } & Record<string, unknown>;

const GONE = { state: "withdrawn", effort: null, grade: null, costMinor: null };
const stripped = (row: Ledger["assignments"][number]) => ({ ...row, usual: GONE, scenographist: GONE, purchase: "none", firstProject: null, secondProject: null });

/** The ledger with every listed studio reduced to "one assignment was withdrawn". It is checked by the study's own rules. */
export function applyWithdrawals(ledgerInput: unknown, list: Withdrawals, asOf: Date): Ledger {
  const ledger = ledgerInput as Ledger;
  const gone = new Set(list.withdrawn.map((w) => w.studio));
  const assignments = ledger.assignments.map((row) => (gone.has(row.studio) ? stripped(row) : row));
  const next = { ...ledger, assignments };
  summarizeRevisionPilot(next, asOf);
  return next;
}

/** Reads the list, only if it is the one with this digest or that one with names added. `none` means that nobody had withdrawn. */
export async function readWithdrawals(path: string, head: string): Promise<Withdrawals> {
  if (!existsSync(path)) {
    if (head !== "none") throw new Error("The list of withdrawals is missing");
    return { version: 1, withdrawn: [] };
  }
  const text = readFileSync(path, "utf8"), list = listSchema.parse(JSON.parse(text));
  // A list with one name twice in the JSON would read as something else than it shows.
  if (text.replace(/\s/g, "") !== JSON.stringify(list)) throw new Error("The list of withdrawals says one thing twice");
  if (head === "none") return list;
  for (let n = list.withdrawn.length; n > 0; n--) if (await hashRecord({ version: 1, withdrawn: list.withdrawn.slice(0, n) }) === head) return list;
  throw new Error("This is not the newest list of withdrawals");
}

function flush(path: string) { const fd = openSync(path, "r"); try { fsyncSync(fd); } finally { closeSync(fd); } }
function replace(path: string, value: unknown) {
  writeFileSync(`${path}.next`, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  flush(`${path}.next`);
  renameSync(`${path}.next`, path);
  flush(dirname(path));
}
const filesOf = (folder: string, studio: string) => join(folder, "files", fieldId.parse(studio));
/** Removes one studio's files. A link is removed as a link; what it points to is not touched. */
function removeFiles(folder: string, studio: string) {
  const files = join(folder, "files");
  if (existsSync(files) && !lstatSync(files).isDirectory()) throw new Error("files is not a folder");
  rmSync(filesOf(folder, studio), { recursive: true, force: true });
}

/** What is left of anyone who withdrew. Empty means nothing. */
export function leftovers(folder: string, list: Withdrawals): string[] {
  const { assignments } = JSON.parse(readFileSync(join(folder, "ledger.json"), "utf8")) as Ledger;
  return list.withdrawn.flatMap(({ studio }) => [
    ...assignments.filter((row) => row.studio === studio && JSON.stringify(row) !== JSON.stringify(stripped(row))).map(() => `${studio}: measures`),
    ...(lstatSync(filesOf(folder, studio), { throwIfNoEntry: false }) ? [`${studio}: files`] : []),
  ]).concat(strays(folder, assignments));
}
/** Files under no studio's exact name can be anyone's, also someone's who withdrew. */
function strays(folder: string, assignments: Ledger["assignments"]) {
  const files = join(folder, "files"), known = new Set(assignments.map((row) => row.studio));
  return existsSync(files) ? readdirSync(files).filter((name) => !known.has(name)).sort().map((name) => `files/${name}: belongs to no studio`) : [];
}
/** Where a restore is working, noted beside the list of withdrawals, because it can be anywhere. */
const noteOf = (list: string) => `${list}.restoring`;
/** Copies that a killed restore left. They can hold anyone's work. */
function unfinished(folder: string, list: string) {
  const beside = readdirSync(dirname(resolve(folder))).filter((name) => name.endsWith(".partial")).map((name) => join(dirname(resolve(folder)), name));
  const noted = existsSync(noteOf(list)) ? [readFileSync(noteOf(list), "utf8")].filter((path) => existsSync(path)) : [];
  return Array.from(new Set([...beside, ...noted])).map((path) => `unfinished restore: ${path}`);
}

function clean(folder: string, list: Withdrawals, asOf: Date, listPath: string) {
  const path = join(folder, "ledger.json");
  // The files go first: a mistake in another studio's row must not keep them.
  for (const { studio } of list.withdrawn) removeFiles(folder, studio);
  replace(path, applyWithdrawals(JSON.parse(readFileSync(path, "utf8")), list, asOf));
  const left = [...leftovers(folder, list), ...unfinished(folder, listPath)];
  if (left.length) throw new Error(`Not everything was removed: ${left.join(", ")}`);
}

/** The list is written first: after a crash, repeating this or a restore finishes the work. Returns the new head. */
export async function withdraw(folder: string, path: string, head: string, studio: string, at: Date): Promise<string> {
  const list = await readWithdrawals(path, head);
  const { assignments } = JSON.parse(readFileSync(join(folder, "ledger.json"), "utf8")) as Ledger;
  if (!assignments.some((row) => row.studio === studio)) throw new Error("No such studio");
  const next = list.withdrawn.some((w) => w.studio === studio) ? list : listSchema.parse({ version: 1, withdrawn: [...list.withdrawn, { studio, at: at.toISOString() }] });
  if (next !== list) replace(path, next);
  const newest = await hashRecord(next);
  try {
    clean(folder, next, at, path);
  } catch (error) {
    throw new Error(`The withdrawal is listed (new head ${newest}) but not finished: ${error instanceof Error ? error.message : error}`);
  }
  return newest;
}

const backupSchema = z.object({ version: z.literal(1), takenAt: instant, deleteBy: instant }).strict();
function datesOf(backup: string): { taken: number; end: number } | null {
  try { const { takenAt, deleteBy } = backupSchema.parse(readJson(join(backup, "backup.json"))); return { taken: Date.parse(takenAt), end: Date.parse(deleteBy) }; } catch { return null; }
}
const readJson = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));

/** Copies clean records into a new folder that says by when it must be deleted. Returns that folder. */
export async function backup(folder: string, backups: string, path: string, head: string, deleteBy: Date, now: Date): Promise<string> {
  if (!(deleteBy.getTime() > now.getTime())) throw new Error("A backup needs an end date in the future");
  const left = leftovers(folder, await readWithdrawals(path, head));
  if (left.length) throw new Error(`The records are not clean: ${left.join(", ")}`);
  mkdirSync(backups, { recursive: true, mode: 0o700 });
  const target = join(backups, now.toISOString().replace(/[:.]/g, "-"));
  mkdirSync(target, { mode: 0o700 });
  // The end date comes first, so a copy that is cut short is deleted like any other.
  writeFileSync(join(target, "backup.json"), JSON.stringify({ version: 1, takenAt: now.toISOString(), deleteBy: deleteBy.toISOString() }), { mode: 0o600 });
  if (existsSync(join(folder, "files"))) cpSync(join(folder, "files"), join(target, "files"), { recursive: true, verbatimSymlinks: true });
  // The ledger comes last: without it there is nothing to restore.
  replace(join(target, "ledger.json"), readJson(join(folder, "ledger.json")));
  return target;
}

/** Deletes every backup past its end date. The date goes last, so one that was cut short is found again. What has no end date is named and left alone. */
export function expire(backups: string, now: Date) {
  const deleted: string[] = [], unknown: string[] = [];
  for (const name of readdirSync(backups).sort()) {
    const path = join(backups, name), end = lstatSync(path).isDirectory() ? datesOf(path)?.end ?? null : null;
    if (end === null) unknown.push(name);
    else if (end <= now.getTime()) {
      for (const part of readdirSync(path)) if (part !== "backup.json") rmSync(join(path, part), { recursive: true });
      rmSync(path, { recursive: true });
      deleted.push(name);
    }
  }
  return { deleted, unknown };
}

/** Copies a backup into a new folder without the studios that have withdrawn since. Nothing appears at `folder` until it is clean. */
export async function restore(from: string, folder: string, path: string, head: string, asOf: Date) {
  const list = await readWithdrawals(path, head);
  if (existsSync(folder)) throw new Error("The folder to restore into already exists");
  const dates = datesOf(from);
  if (dates === null) throw new Error("This backup has no end date");
  if (asOf.getTime() < dates.taken) throw new Error("This backup is from the future: check the clock");
  if (dates.end <= asOf.getTime()) throw new Error("This backup should have been deleted");
  const partial = `${resolve(folder)}.partial`, note = noteOf(path);
  const other = existsSync(note) ? readFileSync(note, "utf8") : partial;
  if (other !== partial && existsSync(other)) throw new Error(`Another restore was not finished. Delete ${other} first`);
  rmSync(partial, { recursive: true, force: true }); // left by a restore that was killed
  writeFileSync(note, partial, { mode: 0o600 });
  flush(note);
  mkdirSync(partial, { mode: 0o700 });
  try {
    const gone = new Set(list.withdrawn.map((w) => w.studio));
    writeFileSync(join(partial, "ledger.json"), JSON.stringify(applyWithdrawals(JSON.parse(readFileSync(join(from, "ledger.json"), "utf8")), list, asOf), null, 2), { mode: 0o600 });
    if (existsSync(join(from, "files"))) for (const name of readdirSync(join(from, "files"))) if (!gone.has(name)) cpSync(join(from, "files", name), join(partial, "files", name), { recursive: true, verbatimSymlinks: true });
    const left = leftovers(partial, list);
    if (left.length) throw new Error(`The backup would bring back: ${left.join(", ")}`);
    renameSync(partial, folder);
    rmSync(note);
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    rmSync(note, { force: true });
    throw error;
  }
}

export async function main(argv: string[]): Promise<number> {
  const at = (name: string) => { const i = argv.indexOf(`--${name}`); if (i < 0 || !argv[i + 1]) throw new Error(`Missing --${name}`); return argv[i + 1]; };
  try {
    if (argv[0] === "withdraw") console.log(await withdraw(at("folder"), at("withdrawals"), at("head"), at("studio"), new Date()));
    else if (argv[0] === "restore") await restore(at("backup"), at("folder"), at("withdrawals"), at("head"), new Date());
    else if (argv[0] === "check") {
      const left = [...leftovers(at("folder"), await readWithdrawals(at("withdrawals"), at("head"))), ...unfinished(at("folder"), at("withdrawals"))];
      for (const line of left) console.log(line);
      return left.length ? 1 : 0;
    } else if (argv[0] === "backup") console.log(await backup(at("folder"), at("backups"), at("withdrawals"), at("head"), new Date(at("delete-by")), new Date()));
    else if (argv[0] === "expire") {
      const { deleted, unknown } = expire(at("backups"), new Date());
      for (const name of deleted) console.log(`deleted: ${name}`);
      for (const name of unknown) console.log(`no end date, left alone: ${name}`);
      return unknown.length ? 1 : 0;
    } else throw new Error("Usage: pilot-records.ts withdraw|backup|expire|restore|check (see the top of the file)");
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
