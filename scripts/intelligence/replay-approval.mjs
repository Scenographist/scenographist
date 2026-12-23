// Offline signing of dead-letter replay approvals (SCENO-INT-21, #601; owner
// decision of 2026-12-22). For the owner, at a terminal, on their own computer.
//
//   node scripts/intelligence/replay-approval.mjs keygen --key <file outside the repository>
//   node scripts/intelligence/replay-approval.mjs public --key <file>
//   node scripts/intelligence/replay-approval.mjs sign --key <file> --batch <id> --kind <kind> --seq <n> --reason <text> [--correct]
//
// It uses no network and no Cloudflare account. `sign` prints one SQL
// statement for the D1 console; running it is the owner's step. The private
// key is stored encrypted under a passphrase, is never printed, and never
// goes to the Worker, Cloudflare or this repository.
// Contract: docs/intelligence/queue-dlq.md, "Owner-approved replay".
//
// No npm packages: node: built-ins only.

import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, isAbsolute, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Must equal APPROVAL_SCHEME in intelligence-worker/src/approvals.ts; a test compares the two. */
export const APPROVAL_SCHEME = 'sceno.intelligence.dlq-replay-approval/v2';
/** Must equal APPROVAL_DATABASE in approvals.ts; the same test compares the two. */
export const APPROVAL_DATABASE = 'sceno-intel-metadata';
/** Long, because the encrypted file's key derivation is cheap to attack offline (PBKDF2, 2,048 rounds: node:crypto offers no choice). */
export const MIN_PASSPHRASE = 20;
/** Must equal APPROVAL_MAX_AGE_SECONDS in approvals.ts; a test compares the two. */
export const APPROVAL_DAYS = 7;

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const KEY_MODULE = 'intelligence-worker/src/approvals.ts';

export class ApprovalError extends Error {}
const refuse = (message) => {
  throw new ApprovalError(message);
};

/** The text the owner signs. The same as approvalText() in the Worker. */
export const approvalText = (a) => JSON.stringify([APPROVAL_SCHEME, APPROVAL_DATABASE, a.batchId, a.kind, a.seq, a.approvedAt, a.reason]);

/** Refuses what the table or the Worker would refuse, and anything that could make the printed SQL unclear. */
export function checkFields(a) {
  if (!/^[0-9a-f]{64}$/.test(a.batchId ?? '')) refuse('--batch is the 64-character batch id');
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(a.kind ?? '') || a.kind === 'kill-switch') refuse('--kind is an ingestion kind such as test-events');
  if (!Number.isSafeInteger(a.seq) || a.seq < 1) refuse('--seq is the seq of the dead letter, a whole number from 1');
  if (typeof a.reason !== 'string' || a.reason.trim() === '' || [...a.reason].length > 200) refuse('--reason is 1 to 200 characters');
  if (/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(a.reason)) refuse('--reason has a control or invisible character');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(a.approvedAt ?? '')) refuse('the approval time is not a UTC time');
  return a;
}

const publicText = (key) => createPublicKey(key).export({ format: 'jwk' }).x;

/** Signs an approval and checks the result against the public key. */
export function signApproval(privateKey, a) {
  if (privateKey.asymmetricKeyType !== 'ed25519') refuse('the key is not an Ed25519 key');
  const text = Buffer.from(approvalText(checkFields(a)));
  const signature = sign(null, text, privateKey);
  if (!verify(null, text, createPublicKey(privateKey), signature)) refuse('the signature does not verify');
  return signature.toString('base64url');
}

const quote = (s) => `'${s.replaceAll("'", "''")}'`;

/** The statement for the D1 console: a new approval, or the correction of one that was not sent. */
export function approvalSql(a, signature, { correct = false } = {}) {
  if (correct)
    return `UPDATE dlq_replays SET approved_at = ${quote(a.approvedAt)}, reason = ${quote(a.reason)}, signature = ${quote(signature)} WHERE batch_id = ${quote(a.batchId)} AND kind = ${quote(a.kind)} AND seq = ${a.seq} AND sent_at IS NULL;`;
  return `INSERT INTO dlq_replays (batch_id, kind, seq, approved_by, approved_at, reason, signature) VALUES (${[quote(a.batchId), quote(a.kind), a.seq, quote('owner'), quote(a.approvedAt), quote(a.reason), quote(signature)].join(', ')});`;
}

/** The key the Worker's source pins: its text, null when none is set. Throws when the line cannot be found. */
export function pinnedKey(source = readFileSync(join(repoRoot, KEY_MODULE), 'utf8')) {
  const m = /^export const OWNER_APPROVAL_PUBLIC_KEY: string \| null = (?:null|'([A-Za-z0-9_-]{43})');$/m.exec(source);
  if (!m) refuse(`${KEY_MODULE} does not declare OWNER_APPROVAL_PUBLIC_KEY as expected`);
  return m[1] ?? null;
}

/** The key file's real path; refused inside the repository, symbolic links resolved. */
function keyPath(file) {
  if (!file) refuse('--key names the private key file');
  const path = resolve(file);
  if (!existsSync(dirname(path))) refuse(`the folder of ${path} does not exist`);
  const real = existsSync(path) ? realpathSync(path) : join(realpathSync(dirname(path)), basename(path));
  const inside = relative(realpathSync(repoRoot), real);
  if (inside === '' || (inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside))) refuse('the private key never goes in the repository; choose a file outside it');
  return real;
}

/** Asks at the terminal; `hidden` does not echo. Refused without one: approving is interactive (rule R-14). */
export function askTerminal(question, { hidden = false } = {}) {
  if (!process.stdin.isTTY || !process.stderr.isTTY) return Promise.reject(new ApprovalError('run this at a terminal; approving a replay is interactive'));
  process.stderr.write(question);
  const output = new Writable({ write: (chunk, _encoding, done) => (hidden ? done() : process.stderr.write(chunk, done)) });
  const rl = createInterface({ input: process.stdin, output, terminal: true });
  return new Promise((done, fail) => {
    rl.once('SIGINT', () => {
      rl.close();
      fail(new ApprovalError('stopped'));
    });
    rl.question('', (answer) => {
      rl.close();
      if (hidden) process.stderr.write('\n');
      done(answer);
    });
  });
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = {};
  const allowed = { keygen: ['key'], public: ['key'], sign: ['key', 'batch', 'kind', 'seq', 'reason', 'correct'] }[command];
  if (!allowed) refuse('usage: replay-approval.mjs keygen|public|sign --key <file> ... (see the top of the script)');
  for (let i = 0; i < rest.length; i++) {
    const name = rest[i].startsWith('--') ? rest[i].slice(2) : '';
    if (!allowed.includes(name) || Object.hasOwn(options, name)) refuse(`unexpected ${rest[i]}`);
    if (name === 'correct') options.correct = true;
    else if (++i < rest.length) options[name] = rest[i];
    else refuse(`--${name} needs a value`);
  }
  return { command, options };
}

/** Runs one command. Returns the text for stdout; notes go to `note`. Tests replace the prompts, the clock and the pinned key. */
export async function run(argv, { ask = askTerminal, note = (t) => process.stderr.write(`${t}\n`), now = () => new Date(), pinned = pinnedKey } = {}) {
  const { command, options } = parseArgs(argv);
  const path = keyPath(options.key);
  if (command === 'keygen') {
    if (existsSync(path)) refuse(`${path} exists; it is not overwritten`);
    const passphrase = await ask(`Passphrase for the new key (at least ${MIN_PASSPHRASE} characters): `, { hidden: true });
    if (passphrase.length < MIN_PASSPHRASE) refuse(`the passphrase needs at least ${MIN_PASSPHRASE} characters`);
    if ((await ask('The same passphrase again: ', { hidden: true })) !== passphrase) refuse('the passphrases differ');
    const { privateKey } = generateKeyPairSync('ed25519');
    // wx: created now or not at all. 0600: readable by the owner's account only.
    writeFileSync(path, privateKey.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase }), { flag: 'wx', mode: 0o600 });
    note(`Private key written to ${path}. Keep it offline and backed up. The public key, for OWNER_APPROVAL_PUBLIC_KEY in ${KEY_MODULE}:`);
    return `${publicText(privateKey)}\n`;
  }
  if (!existsSync(path)) refuse(`${path} does not exist`);
  let approval = null;
  if (command === 'sign') {
    approval = checkFields({ batchId: options.batch, kind: options.kind, seq: /^\d{1,15}$/.test(options.seq ?? '') ? Number(options.seq) : Number.NaN, approvedAt: now().toISOString(), reason: options.reason });
    if (pinned() === null) refuse(`the Worker has no approval key yet: set OWNER_APPROVAL_PUBLIC_KEY in ${KEY_MODULE} first`);
  }
  const pem = readFileSync(path, 'utf8');
  if (!pem.startsWith('-----BEGIN ENCRYPTED PRIVATE KEY-----')) refuse('the key file is not an encrypted private key made by keygen');
  const passphrase = await ask('Passphrase: ', { hidden: true });
  let privateKey;
  try {
    privateKey = createPrivateKey({ key: pem, passphrase });
  } catch {
    refuse('the key could not be opened: wrong passphrase, or a damaged file');
  }
  if (command === 'public') return `${publicText(privateKey)}\n`;
  if (publicText(privateKey) !== pinned()) refuse('this is not the key the Worker pins; the Worker would refuse the approval');
  note(['Replay this dead letter:', `  batch   ${approval.batchId}`, `  kind    ${approval.kind}`, `  seq     ${approval.seq}`, `  reason  ${approval.reason}`, `  time    ${approval.approvedAt} (valid for ${APPROVAL_DAYS} days)`].join('\n'));
  if ((await ask('Type "approve" to sign: ')) !== 'approve') refuse('not signed');
  const signature = signApproval(privateKey, approval);
  note('Signed. Run this in the D1 console of sceno-intel-metadata:');
  return `${approvalSql(approval, signature, { correct: options.correct === true })}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  run(process.argv.slice(2)).then(
    (text) => process.stdout.write(text),
    (error) => {
      process.stderr.write(`replay-approval: ${error instanceof ApprovalError ? error.message : `failed (${error.code ?? error.name})`}\n`);
      process.exitCode = 1;
    },
  );
}
