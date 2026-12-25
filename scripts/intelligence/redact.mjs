// Secret and personal-data redaction before persistence (SCENO-INT-07, #587).
//
// redactValue() walks a parsed JSON value and replaces every match with
// "[REDACTED:<kind>]", counting each kind. A string under a key named like a
// credential (password, token, secret, api key, authorization, cookie,
// private key, credential) is replaced whole. assertNoSecrets() scans again
// and throws if any pattern survives. writeRedactedJsonl() runs both and only
// then writes, through a temporary file renamed into place, so nothing
// unredacted reaches disk and a failed write leaves no partial file.
//
// Pattern redaction is a backstop, not a guarantee: a secret with no known
// shape under a neutral key is not caught (docs/intelligence/bounded-input.md).
// Inputs should already exclude raw logs (#584).

import { randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeSync } from 'node:fs';
import { dirname, basename, join } from 'node:path';
import { limits, parseJsonl } from './bounded-input.mjs';

export const SCHEMA = 'sceno.intelligence.redaction/v1';
// Kinds are [a-z0-9-]{1,32}, the form #583's free-text fields accept (Session 01, 19 December 2026).
export const MARK = (kind) => `[REDACTED:${kind}]`;
// Already redacted means exactly one whole mark, followed by a delimiter or the end.
// A value that only starts with a mark ("[REDACTED:x]hunter22") is still redacted.
const IS_MARK = /^\[REDACTED:[a-z0-9-]{1,32}\]$/;
const NOT_MARK = '(?!\\[REDACTED:[a-z0-9-]{1,32}\\](?:[\\s"\',;&@]|$))';
const isMark = (s) => IS_MARK.test(s);
/** A value under a credential-named key that still needs replacing: anything but null, '' or a whole mark. */
const hidesSecret = (x) => x !== null && x !== '' && !(typeof x === 'string' && isMark(x));

// A cookie header's pairs: to the closing quote when the value is quoted, and
// to the end of the line when it is not (a cookie value may hold quotes). The
// value must start with a "name=" or a "name;", so prose after "cookie:" stays;
// one that starts with a mark, or an e-mail address that becomes one, is read
// on, so a mark cannot hide a pair.
const COOKIES = (() => {
  const pairs = (char) => `(?=(?:\\[REDACTED:|${char('\\s=;')}{0,512};|${char('\\s=;@')}{1,64}@)${char('=')}{0,512}=|${char('\\s=;')}{1,512}=)`;
  const body = (stop) => pairs((not) => `(?:(?!${stop})[^\\r\\n${not}])`) + `(?:(?!${stop})[^\\r\\n])+`;
  const quoted = [['\\\\"', '\\\\"'], ["\\\\'", "\\\\'"], ['(?<!\\\\)"', '(?<!\\\\)"'], ["(?<!\\\\)'", "(?<!\\\\)'"]].map(([open, close]) => `(?<=${open})${body(close)}`);
  const bare = `(?![\\s\\\\"'])(?<!["'])${body('[\\r\\n]')}`;
  return new RegExp(`((?:\\bcookie(?:\\\\?["'])?[ \\t]{0,8}:|HTTP_COOKIE[ \\t]{0,8}[:=])[ \\t]{0,64}(?:\\\\?["'])?)(?:${[...quoted, bare].join('|')})`, 'gi');
})();

// A credential's value in text. A quoted one goes to its closing quote. A bare
// one goes to the next space, and past a "," ";" "&" or quote inside it, unless
// what follows shows that the value is over: a space, the end, or another
// "name=" (a query string, a list of settings).
const ASSIGNMENTS = (() => {
  const mark = '\\[REDACTED:[a-z0-9-]{1,32}\\]';
  const quotes = [['\\\\"', '\\\\"'], ["\\\\'", "\\\\'"], ['(?<!\\\\)"', '(?<!\\\\)"'], ["(?<!\\\\)'", "(?<!\\\\)'"]];
  const quoted = quotes.map(([open, close]) => `(?<=${open})(?!${mark}(?:${close}|[\\r\\n]|$))(?:(?!${close})[^\\r\\n]){4,}`);
  const end = `(?:\\s|$|[,;&](?:[\\s"'\\\\]|$|[A-Za-z0-9_.%-]{1,64}[=:])|\\\\?["'](?:[\\s,;:&|)\\]}>]|$))`;
  const bare = `(?<!["'])(?!\\s|\\\\?["'])(?!${mark}${end})(?:(?!${end})\\S){4,}`;
  const name = '[A-Za-z0-9_.-]{0,64}(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|credential)s?';
  return new RegExp(`\\b(${name}(?:\\\\?["'])?\\s{0,8}[:=]\\s{0,8}(?:\\\\?["'])?)(?:${[...quoted, bare].join('|')})`, 'gi');
})();

/**
 * Ordered: specific shapes first, then header and URL credentials, then
 * generic "name = value" assignments, then e-mail addresses. Every quantifier
 * is bounded or anchored to a fixed prefix (a value is taken to its end: a cap
 * would leave the rest of a long one in clear), so a 256 KiB string is scanned in
 * linear time (redact.test.mjs measures it).
 */
export const PATTERNS = Object.freeze([
  { kind: 'private-key', re: /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----(?:[\s\S]{0,16384}?-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----|[\s\S]{0,16384})/g },
  { kind: 'github-token', re: /(?<![A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{22,255})/g },
  { kind: 'aws-access-key', re: /(?<![A-Za-z0-9])(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA|AIPA)[A-Z0-9]{16}(?![A-Za-z0-9])/g },
  { kind: 'slack-token', re: /(?<![A-Za-z0-9])(?:xox[abposr]|xapp)-[A-Za-z0-9-]{10,255}/g },
  { kind: 'api-key', re: /(?<![A-Za-z0-9])sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,255}\b/g },
  { kind: 'stripe-key', re: /(?<![A-Za-z0-9])(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,255}/g },
  { kind: 'webhook-secret', re: /(?<![A-Za-z0-9])whsec_[A-Za-z0-9+/=_-]{16,255}/g },
  { kind: 'gitlab-token', re: /(?<![A-Za-z0-9])glpat-[A-Za-z0-9_.-]{16,255}/g },
  { kind: 'cloudflare-token', re: /(?<![A-Za-z0-9])cf(?:ut|at|k)_(?=[A-Za-z_-]{0,255}[0-9])[A-Za-z0-9_-]{20,255}/g },
  { kind: 'google-api-key', re: /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{35}/g },
  { kind: 'npm-token', re: /(?<![A-Za-z0-9])npm_[A-Za-z0-9]{36}/g },
  { kind: 'jwt', re: /(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]{8,4096}\.eyJ[A-Za-z0-9_-]{8,8192}\.[A-Za-z0-9_-]{8,4096}/g },
  {
    kind: 'cookie-header',
    re: COOKIES,
    keep: 1,
  },
  // The signature of a signed storage URL is the credential.
  { kind: 'url-signature', re: new RegExp(`((?:[?&;]|\\\\u0026|%3F|%26)(?:sig|signature|x-(?:amz|goog)-signature)(?:=|%3D))${NOT_MARK}[^\\s"'&]{4,}`, 'gi'), keep: 1 },
  {
    kind: 'authorization-header',
    re: new RegExp(`\\b((?:proxy-)?authorization["']?\\s{0,8}[:=]\\s{0,8}["']?(?:bearer|basic|token|digest)\\s{1,8})${NOT_MARK}[^\\s"',;]+`, 'gi'),
    keep: 1,
  },
  // A bare "Bearer <token>". A token has a digit; prose after the word does not.
  { kind: 'bearer-token', re: new RegExp(`\\b(bearer\\s{1,8})${NOT_MARK}(?=[A-Za-z._~+/=-]{0,255}[0-9])[A-Za-z0-9._~+/=-]{20,}`, 'gi'), keep: 1 },
  { kind: 'url-credentials', re: new RegExp(`\\b([a-z][a-z0-9+.-]{0,31}://)${NOT_MARK}[^\\s/:@]{1,256}:[^\\s/@]{1,256}@`, 'gi'), keep: 1, suffix: '@' },
  {
    kind: 'assignment',
    re: ASSIGNMENTS,
    keep: 1,
  },
  { kind: 'email', re: /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}\b/g },
]);

// Keys whose value is replaced whole, whatever its type: the last snake_case
// word(s) name a credential (githubToken, api_key, secret_key, client_secret,
// pwd, auth), so token_count, password_policy and author are left alone.
// A number, array or object under such a key is replaced too (review on #659).
const SENSITIVE_KEY = /(?:^|_)(?:passwords?|passwd|passphrases?|pass|pwd|secret|secret_?keys?|token|auth|api_?keys?|access_?keys?|authorization|cookie|private_?keys?|credentials?|session_?ids?)$/;
const snake = (key) => key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[-.\s]+/g, '_').toLowerCase();

export const isSensitiveKey = (key) => SENSITIVE_KEY.test(snake(key));

/** Redacts one string. Returns { text, redactions: { kind: count } }. */
export function redactString(text) {
  const redactions = {};
  let out = text;
  for (const { kind, re, keep, suffix = '' } of PATTERNS) {
    out = out.replace(re, (...m) => {
      redactions[kind] = (redactions[kind] ?? 0) + 1;
      return (keep ? m[keep] : '') + MARK(kind) + suffix;
    });
  }
  return { text: out, redactions };
}

const add = (into, from) => {
  for (const [k, n] of Object.entries(from)) into[k] = (into[k] ?? 0) + n;
};

/**
 * Redacts a parsed JSON value: every string value, every key (a key that is
 * itself a secret is renamed to its mark), and whole values under credential
 * key names. Returns { value, redactions }. The input is not modified.
 */
export function redactValue(value, opts = {}) {
  const lim = limits(opts.limits);
  const redactions = {};
  const walk = (v, depth) => {
    if (depth > lim.depth) throw new RangeError('redactValue: too deep');
    if (typeof v === 'string') {
      const r = redactString(v);
      add(redactions, r.redactions);
      return r.text;
    }
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
    if (v && typeof v === 'object') {
      const out = {};
      for (const [k, x] of Object.entries(v)) {
        const rk = redactString(k);
        add(redactions, rk.redactions);
        let key = rk.text;
        if (Object.hasOwn(out, key)) key = `${key}#${Object.keys(out).length}`;
        let value;
        if (isSensitiveKey(k) && hidesSecret(x)) {
          redactions['sensitive-field'] = (redactions['sensitive-field'] ?? 0) + 1;
          value = MARK('sensitive-field');
        } else value = walk(x, depth + 1);
        Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
      }
      return out;
    }
    return v;
  };
  return { value: walk(value, 1), redactions };
}

/**
 * Throws (code "secret-residue", with the JSON path and kind but not the text)
 * if redacting value again would change anything: a pattern still matches
 * outside a whole mark, or a credential-named key holds anything but a mark.
 */
export function assertNoSecrets(value) {
  const residue = (kind, path) => {
    const error = new Error(`secret-residue (${kind} at ${path})`);
    error.code = 'secret-residue';
    error.kind = kind;
    error.path = path;
    throw error;
  };
  const check = (s, path) => {
    const { redactions } = redactString(s);
    const kind = Object.keys(redactions)[0];
    if (kind) residue(kind, path);
  };
  const walk = (v, path) => {
    if (typeof v === 'string') check(v, path);
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
    else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        check(k, `${path}.<key>`);
        if (isSensitiveKey(k) && hidesSecret(x)) residue('sensitive-field', `${path}.${k}`);
        walk(x, `${path}.${k}`);
      }
    }
  };
  walk(value, '$');
}

/**
 * Redacts each record, checks the result, and serialises it as JSONL.
 * Returns { text, redactions, records } without writing anything.
 */
export function prepareJsonl(records, opts = {}) {
  if (!Array.isArray(records)) throw new TypeError('prepareJsonl: records must be an array');
  const redactions = {};
  const out = records.map((record, i) => {
    if (record === null || typeof record !== 'object' || Array.isArray(record)) throw new TypeError(`prepareJsonl: record ${i + 1} is not an object`);
    const r = redactValue(record, opts);
    add(redactions, r.redactions);
    assertNoSecrets(r.value);
    return r.value;
  });
  const text = out.map((r) => JSON.stringify(r)).join('\n') + (out.length ? '\n' : '');
  // What is written must read back under the same limits.
  parseJsonl(text, { limits: opts.limits });
  return { text, redactions: sortKeys(redactions), records: out };
}

const sortKeys = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));

/**
 * Writes redacted JSONL to path: temporary file in the same directory, fsync,
 * rename. Mode 0600. Returns { bytes, redactions }. Throws before writing if
 * redaction or the residue check fails.
 */
export function writeRedactedJsonl(path, records, opts = {}) {
  const { text, redactions } = prepareJsonl(records, opts);
  const tmp = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString('hex')}.tmp`);
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    // One writeSync may stop short, on a full disk for one, without an error; the next one then throws.
    const bytes = Buffer.from(text);
    for (let at = 0; at < bytes.length; ) at += writeSync(fd, bytes, at);
    fsyncSync(fd);
    closeSync(fd);
    renameSync(tmp, path);
    // Make the rename itself durable. Some platforms cannot open a directory to fsync it; the write has already succeeded there.
    try {
      const dirFd = openSync(dirname(path), 'r');
      try {
        fsyncSync(dirFd);
      } finally {
        closeSync(dirFd);
      }
    } catch {
      /* directory fsync unsupported */
    }
  } catch (error) {
    try {
      closeSync(fd);
    } catch {
      /* already closed */
    }
    rmSync(tmp, { force: true });
    throw error;
  }
  return { bytes: Buffer.byteLength(text), redactions };
}
