// The supervisor's side of checkpoint-authority.mjs (SCENO-INT-31, #611).
//
// Each checkpoint has two witnesses. The authority holds the marks under another account. This side keeps only the
// number and digest of the newest entry it has seen. A store put back, with or without this side's files, no longer
// matches the authority. An authority put back no longer holds what this side has seen.
// Contract: docs/intelligence/checkpoint-authority.md.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { FileCheckpoint } from './generation-sync.mjs';
import { canonicalJson } from './schemas.mjs';

const SCHEMA = 'sceno.intelligence.checkpoint-seen/v1';
const HEX64 = /^[0-9a-f]{64}$/;

export class CheckpointAuthorityError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
const requireThat = (ok, code) => { if (!ok) throw new CheckpointAuthorityError(code); };

/** One named checkpoint: the read() and write() that the stores expect. */
class AuthorityCheckpoint {
  #name;
  #ask;
  #seenFile;
  #last = null;

  constructor(name, ask, seenFile) {
    this.#name = name;
    this.#ask = ask;
    this.#seenFile = seenFile;
  }

  #seen() {
    const doc = this.#seenFile.read();
    if (doc === null) return { seq: 0, head: null };
    requireThat(doc.schema === SCHEMA && Number.isSafeInteger(doc.seq) && doc.seq > 0 && HEX64.test(doc.head), 'invalid-seen');
    return { seq: doc.seq, head: doc.head };
  }

  #exchange(request, before) {
    const { seq, head, mark } = this.#ask({ name: this.#name, ...request });
    this.#last = { seq, head };
    if (seq > before.seq) this.#seenFile.write({ schema: SCHEMA, seq, head });
    return mark === null ? null : JSON.parse(mark);
  }

  read() {
    const seen = this.#seen();
    return this.#exchange({ op: 'read', seen }, seen);
  }

  /** Follows the last read. If someone else wrote in between, it is refused and nothing changes. */
  write(value) {
    if (!this.#last) this.read();
    this.#exchange({ op: 'write', seen: this.#last, mark: canonicalJson(value) }, this.#last);
  }
}

export class CheckpointAuthority {
  #command;
  #allowSameAccount;

  /**
   * `command` starts the installed program under its own account, for example
   *   ['/usr/bin/sudo', '-n', '-u', 'sceno-checkpoint', '/usr/bin/node', '/opt/sceno/checkpoint-authority.mjs', 'request', '/var/lib/sceno-checkpoint']
   * `allowSameAccount` is for tests of the protocol. It gives no protection from anything that runs as this account.
   */
  constructor({ command, allowSameAccount = false }) {
    requireThat(Array.isArray(command) && command.length > 0 && command.every((part) => typeof part === 'string' && part), 'authority-command');
    this.#command = [...command];
    this.#allowSameAccount = allowSameAccount === true;
  }

  #ask = (request) => {
    const [program, ...args] = this.#command;
    const out = spawnSync(program, args, { input: JSON.stringify(request), cwd: '/', env: { PATH: '/usr/bin:/bin', LANG: 'C' }, timeout: 20_000, maxBuffer: 64 * 1024, encoding: 'utf8' });
    let answer = null;
    try { answer = JSON.parse(out.stdout); } catch { /* reported below */ }
    if (answer?.ok === false && typeof answer.code === 'string') throw new CheckpointAuthorityError(answer.code);
    requireThat(out.status === 0 && answer?.ok === true && Number.isSafeInteger(answer.seq) && answer.seq >= 0 &&
      (answer.seq === 0 ? answer.head === null && answer.mark === null : HEX64.test(answer.head) && typeof answer.mark === 'string'), 'authority-unavailable');
    requireThat(this.#allowSameAccount || (Number.isSafeInteger(answer.uid) && answer.uid !== process.getuid()), 'authority-same-account');
    return answer;
  };

  /** `seenDirectory` is private to the supervisor and outside the stores. */
  checkpoint(name, seenDirectory) {
    return new AuthorityCheckpoint(name, this.#ask, new FileCheckpoint(join(seenDirectory, `${name}.seen.json`)));
  }
}
