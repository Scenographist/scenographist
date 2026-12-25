/**
 * Withdrawing a studio from the pilot study, and restoring a backup without bringing anyone back (#579).
 * Contract: docs/pilot-study-procedure.md, "Handling the records".
 *
 * A folder holds `ledger.json` and `files/<studio>/`. The list of withdrawals is kept somewhere else, outside
 * the backups, and only grows. The owner keeps its newest digest, so an older copy of the list is refused too.
 *
 *   node --import tsx scripts/intelligence/pilot-records.ts withdraw --folder <dir> --withdrawals <file> --head <digest|none> --studio <id>
 *   node --import tsx scripts/intelligence/pilot-records.ts restore  --backup <dir> --folder <new dir> --withdrawals <file> --head <digest>
 *   node --import tsx scripts/intelligence/pilot-records.ts check    --folder <dir> --withdrawals <file> --head <digest>
 */
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

/** Reads the list, only if it is the newest one. `none` means that nobody has ever withdrawn. */
export async function readWithdrawals(path: string, head: string): Promise<Withdrawals> {
  if (!existsSync(path)) {
    if (head !== "none") throw new Error("The list of withdrawals is missing");
    return { version: 1, withdrawn: [] };
  }
  const list = listSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  if (await hashRecord(list) !== head) throw new Error("This is not the newest list of withdrawals");
  return list;
}

const replace = (path: string, value: unknown) => { writeFileSync(`${path}.next`, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 }); renameSync(`${path}.next`, path); };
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
  ]);
}

function clean(folder: string, list: Withdrawals, asOf: Date) {
  const path = join(folder, "ledger.json");
  replace(path, applyWithdrawals(JSON.parse(readFileSync(path, "utf8")), list, asOf));
  for (const { studio } of list.withdrawn) removeFiles(folder, studio);
  const left = leftovers(folder, list);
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
    clean(folder, next, at);
  } catch (error) {
    throw new Error(`The withdrawal is listed (new head ${newest}) but not finished: ${error instanceof Error ? error.message : error}`);
  }
  return newest;
}

/** Copies a backup into a new folder without the studios that have withdrawn since. Nothing appears at `folder` until it is clean. */
export async function restore(backup: string, folder: string, path: string, head: string, asOf: Date) {
  const list = await readWithdrawals(path, head);
  if (existsSync(folder)) throw new Error("The folder to restore into already exists");
  const partial = `${folder}.partial`;
  mkdirSync(partial, { mode: 0o700 });
  try {
    const gone = new Set(list.withdrawn.map((w) => w.studio));
    writeFileSync(join(partial, "ledger.json"), JSON.stringify(applyWithdrawals(JSON.parse(readFileSync(join(backup, "ledger.json"), "utf8")), list, asOf), null, 2), { mode: 0o600 });
    if (existsSync(join(backup, "files"))) for (const name of readdirSync(join(backup, "files"))) if (!gone.has(name)) cpSync(join(backup, "files", name), join(partial, "files", name), { recursive: true, verbatimSymlinks: true });
    const left = leftovers(partial, list);
    if (left.length) throw new Error(`The backup would bring back: ${left.join(", ")}`);
    renameSync(partial, folder);
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    throw error;
  }
}

export async function main(argv: string[]): Promise<number> {
  const at = (name: string) => { const i = argv.indexOf(`--${name}`); if (i < 0 || !argv[i + 1]) throw new Error(`Missing --${name}`); return argv[i + 1]; };
  try {
    if (argv[0] === "withdraw") console.log(await withdraw(at("folder"), at("withdrawals"), at("head"), at("studio"), new Date()));
    else if (argv[0] === "restore") await restore(at("backup"), at("folder"), at("withdrawals"), at("head"), new Date());
    else if (argv[0] === "check") {
      const left = leftovers(at("folder"), await readWithdrawals(at("withdrawals"), at("head")));
      for (const line of left) console.log(line);
      return left.length ? 1 : 0;
    } else throw new Error("Usage: pilot-records.ts withdraw|restore|check (see the top of the file)");
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
