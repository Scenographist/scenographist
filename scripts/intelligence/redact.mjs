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
/** A value under a credential-named key that still needs replacing: anything but null, '', a whole mark, or the verdict `pass: true` or `pass: false`. */
const hidesSecret = (x, key) => x !== null && x !== '' && !(typeof x === 'string' && isMark(x)) && !(key === 'pass' && typeof x === 'boolean');

// Where a credential may start. An escape that is written out ends in a letter
// or a digit ("\\n", "\\u001b", "%20", the "m" of a colour code), so what follows
// it looks like the middle of a word; it is a start as well. Every part is
// bounded, so looking back stays linear.
const BACKSLASH = '(?:\\\\|%(?:25){0,4}5[cC])';
const ESCAPED = [
  `${BACKSLASH}(?:[abefnrtv]|[0-7]{1,3}|x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4})`,
  '%(?:25){0,4}[0-9a-fA-F]{2}',
  `(?:\\x1b|%(?:25){0,4}1[bB]|${BACKSLASH}(?:e|0?33|x1[bB]|u001[bB]))(?:\\[|%(?:25){0,4}5[bB])[0-9;:?]{0,32}[A-Za-z]`,
  '\\[[0-9;:]{0,32}[mK]',
].join('|');
/** Not inside a word of letters and digits; "_" may come before. */
const START = `(?:(?<![A-Za-z0-9])|(?<=${ESCAPED}))`;
/** A word boundary, or right after a written-out escape. */
const WORD = `(?:\\b|(?<=${ESCAPED}))`;
const shape = (source) => new RegExp(START + source, 'g');

// A cookie header's pairs: to the closing quote when the value is quoted, and
// to the end of the line when it is not (a cookie value may hold quotes). The
// value must start with a "name=" or a "name;", so prose after "cookie:" stays;
// one that starts with a mark, or an e-mail address that becomes one, is read
// on, so a mark cannot hide a pair.
const COOKIES = (() => {
  const pairs = (char) => `(?=(?:\\[REDACTED:|${char('\\s=;')}{0,512};|${char('\\s=;@')}{1,64}@)${char('=')}{0,512}=|${char('\\s=;')}{1,512}=)`;
  const body = (stop) => pairs((not) => `(?:(?!${stop})[^\\r\\n${not}])`) + `(?:(?!${stop})[^\\r\\n])+`;
  const quoted = [['\\\\"', '\\\\"'], ["\\\\'", "\\\\'"], ['(?<!\\\\)"', '(?<!\\\\)"'], ["(?<!\\\\)'", "(?<!\\\\)'"]].map(([open, close]) => `(?<=${open})${body(close)}`);
  const bare = `(?![\\s\\\\"'])(?<!["'])${body('[\\r\\n]')}(?:\\r?\\n[ \\t]+[^\\r\\n]+)*`;
  return new RegExp(`((?:${WORD}cookie(?:\\\\?["'])?[ \\t]{0,8}:|HTTP_COOKIE[ \\t]{0,8}[:=])[ \\t]{0,64}(?:\\\\?["'])?)(?:${[...quoted, bare].join('|')})`, 'gi');
})();

// Cookies in other spellings: "cookie =", "=>" and "->", longer names, and the
// flags -b and --cookie. A bare value must start with a "name=", because
// "cookie = parse(h);" is code. Other commands have a -b too: there a bare one
// counts only after "curl" on its line, or at the start of a line, where a
// copied curl command goes on. Its value goes to the end of the line, so this
// must stay last in PATTERNS: redactString runs it when the others are done.
const COOKIE_VALUES = (() => {
  const starts = (stop, first) => {
    const char = (not) => `(?:(?!${stop})[^\\r\\n${not}])`;
    return `(?=(?:\\[REDACTED:|${char('\\s=;@')}{1,64}@)${char('=')}{0,512}=|${first(char)})`;
  };
  const body = (stop, first) => `${starts(stop, first)}(?:(?!${stop})[^\\r\\n])+`;
  const name = (char) => `${char('\\s=;')}{1,512}[ \\t]{0,8}=`;
  const quoted = [['\\\\"', '\\\\"'], ["\\\\'", "\\\\'"], ['(?<!\\\\)"', '(?<!\\\\)"'], ["(?<!\\\\)'", "(?<!\\\\)'"]]
    .map(([open, close]) => `(?<=${open}[ \\t]{0,8})(?![ \\t])${body(close, (char) => `${char('\\s=;')}{0,512};${char('=')}{0,512}=|${name(char)}`)}`);
  const code = (char) => `${name(char)}(?![=>])`;
  const bare = `(?![\\s\\\\"'])(?<!["'][ \\t]{0,8})${body('[\\r\\n]', code)}`;
  const names = `${WORD}(?:[A-Za-z0-9]{1,32}[-_]|[A-Za-z0-9]{1,32}(?=C))?cookies?2?(?:[-_]?(?:header|string|str))?(?:\\\\?["'])?[ \\t]{0,8}(?::|=>?|->)`;
  const flag = '(?<![\\w-])-[A-Za-z0-9#]{0,8}b';
  const next = '(?:[ \\t]{0,64}\\\\\\r?\\n)?';
  const flags = `(?:(?<![\\w-])--cookie(?=[ \\t=\\\\])=?|${flag}(?=${next}[ \\t]{0,64}(?:\\$?["']|\\\\["'])|(?=${next}[ \\t]{0,64}${starts('[\\r\\n]', code)})(?<=(?:\\bcurl\\b[^\\r\\n]{0,1000}|(?:^|[\\r\\n])[ \\t]{0,64})${flag})))${next}`;
  return new RegExp(`((?:${names}|CURLOPT_COOKIE[ \\t]{0,8},|${flags})[ \\t]{0,64}(?:\\$?\\\\?["'][ \\t]{0,8})?)(?:${[...quoted, bare].join('|')})`, 'gi');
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
  const name = '[A-Za-z0-9_.-]{0,64}(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|signing[_-]?key|encryption[_-]?key|client[_-]?secret|credential)s?';
  return new RegExp(`\\b(${name}(?:\\\\?["'])?\\s{0,64}[:=]\\s{0,64}(?:\\\\?["'])?)(?:${[...quoted, bare].join('|')})`, 'gi');
})();

// The same assignments in spellings ASSIGNMENTS does not read. They are rare and
// hard to read safely, so the value goes to its matching quote, or else to the
// next space, whatever it holds.
const [MULTILINE, ENCODED, FLAGS] = (() => {
  const mark = '\\[REDACTED:[a-z0-9-]{1,32}\\]';
  const plain = '\\\\?["\']';
  // Escaped more than once, a \u escape, a backtick, an HTML entity or percent-encoded (once or more).
  const odd = '(?:\\\\{2,16}["\']|\\\\{0,16}(?:`|u002[27])|&(?:quot|apos|#39|#x27|#34|#x22);|%(?:25){0,4}2[27])';
  const oddSeparator = '(?:=>|:=|[\uff1a\uff1d]|\\\\{1,16}u003[ad]|&#(?:58|61|x3a|x3d);|%(?:25){0,4}3[ad])';
  const words = 'password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|signing[_-]?key|encryption[_-]?key|credential';
  const prefix = '[A-Za-z0-9_.%-]{0,64}';
  const name = `${prefix}(?:${words})s?`;
  const space = '\\s{0,64}';
  // "pass", "auth" and "session_id" are ordinary words too: only with "=" and a value that has a digit.
  const more = `(?:${prefix}(?:passphrase|passcode)s?(?:${plain}|${odd})?${space}(?:[:=]|${oddSeparator})|(?:[A-Za-z0-9]{1,32}[_-]){0,4}(?:pass|auth|session[_-]?id)${space}=(?=${space}\\S{0,255}[0-9]))`;
  const quoted = (open) => `(?<open>${open})(?!${mark}(?:\\k<open>|[\\r\\n]|$))(?:(?!(?<!\\\\)\\k<open>)[\\s\\S]){4,}`;
  const bare = `(?!${odd}|${plain}|\\s|${mark}(?:[\\s"',;&)\\]}\\\\]|$))\\S{4,}`;
  const any = `(?:${quoted(`${odd}|${plain}`)}|${bare})`;
  const block = `[|>][+-]?[ \\t]{0,64}(?:\\r?\\n[ \\t]+[^\\s][^\\r\\n]*)+`;
  const lines = `(?<open>["'])(?=[^"'\\r\\n]*\\r?\\n)(?:(?!(?<!\\\\)\\k<open>)[\\s\\S])+(?=\\k<open>(?:[\\s,;:&|)\\]}>]|$))`;
  return [
    `(\\b${name}(?:${plain})?[ \\t]{0,64}[:=][ \\t]{0,64})(?:${block}|${lines})`,
    `(${WORD}(?:${name}(?:${odd}${space}(?:[:=]|${oddSeparator})|(?:${plain})?${space}(?:${oddSeparator}|[:=](?=${space}${odd})))|${more})${space})${any}`,
    `(?:(?<![\\w-])|(?<=${ESCAPED}))(--?${name}[ \\t]{1,8}(?=[^\\s]{0,255}[0-9])(?!-)|(?:-u|--user)[ =]{1,4}["']?[^\\s:"']{1,256}:)${any}`,
  ].map((source) => new RegExp(source, 'gi'));
})();

/** Hides "user:password" in a run of text without spaces, to its last "@". "host:8080/" is a port, not a password. Null: nothing to hide. */
function hideUserinfo(run) {
  const at = run.lastIndexOf('@');
  if (at < 0) return null;
  for (const m of run.slice(0, at).matchAll(/[a-z][a-z0-9+.-]{0,31}:\/\//gi)) {
    const start = m.index + m[0].length;
    const userinfo = run.slice(start, at);
    if (isMark(userinfo)) return null;
    const [host] = /^[^/?#:@]*/.exec(userinfo);
    if (userinfo[host.length] === ':' && !/^:[0-9]{1,5}[/?#]/.test(userinfo.slice(host.length, host.length + 7))) return run.slice(0, start) + MARK('url-credentials') + run.slice(at);
  }
  return null;
}

/**
 * Ordered: specific shapes first, then header and URL credentials, then
 * generic "name = value" assignments, then e-mail addresses, then cookies in
 * other spellings. Every quantifier
 * is bounded or anchored to a fixed prefix (a value is taken to its end: a cap
 * would leave the rest of a long one in clear), so a 256 KiB string is scanned in
 * linear time (redact.test.mjs measures it).
 */
export const PATTERNS = Object.freeze([
  { kind: 'private-key', re: /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----|[\s\S]*)/g },
  { kind: 'github-token', re: shape('(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})') },
  { kind: 'aws-access-key', re: shape('(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA|AIPA)[A-Z0-9]{16}(?![A-Za-z0-9])') },
  { kind: 'slack-token', re: shape('(?:xox[abposr]|xapp)-[A-Za-z0-9-]{10,}') },
  { kind: 'api-key', re: shape('sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}') },
  { kind: 'stripe-key', re: shape('(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}') },
  { kind: 'webhook-secret', re: shape('whsec_[A-Za-z0-9+/=_-]{16,}') },
  { kind: 'gitlab-token', re: shape('glpat-[A-Za-z0-9_.-]{16,}') },
  { kind: 'cloudflare-token', re: shape('cf(?:ut|at|k)_(?=[A-Za-z_-]{0,255}[0-9])[A-Za-z0-9_-]{20,}') },
  { kind: 'google-api-key', re: shape('AIza[0-9A-Za-z_-]{35}') },
  { kind: 'npm-token', re: shape('npm_[A-Za-z0-9]{36}') },
  // This app's own: an API token, and a connected app's access and refresh tokens (worker/routes/tokens.ts, worker/services/oauth.ts).
  { kind: 'app-token', re: shape('sg[tor]_[A-Za-z0-9_-]{20,}') },
  { kind: 'jwt', re: shape('eyJ[A-Za-z0-9_-]{16,}(?:\\.[A-Za-z0-9_-]+){0,4}') },
  {
    kind: 'cookie-header',
    re: COOKIES,
    keep: 1,
  },
  // The signature of a signed storage URL is the credential.
  { kind: 'url-signature', re: new RegExp(`((?:[?&;]|\\\\u0026|%3F|%26)(?:sig|signature|x-(?:amz|goog)-signature)(?:=|%3D))${NOT_MARK}[^\\s"'&]{4,}`, 'gi'), keep: 1 },
  {
    kind: 'authorization-header',
    re: new RegExp(`${WORD}((?:proxy-)?authorization["']?\\s{0,8}[:=]\\s{0,8}["']?(?:bearer|basic|token|digest)\\s{1,8})${NOT_MARK}[^\\s"',;]+`, 'gi'),
    keep: 1,
  },
  // Any other scheme, or none, may hold several values (Digest, AWS4): all of it goes, to the closing quote or the end of the line.
  {
    kind: 'authorization-value',
    re: new RegExp(`${WORD}${/((?:proxy-)?authorization\\{0,16}["']?\s{0,8}[:=]\s{0,8}\\{0,16}["']?)(?!\s|\\{0,16}["'])(?!(?:bearer|basic|token|digest)\s{1,8}\[REDACTED:[a-z0-9-]{1,32}\](?:\s|$|\\{0,16}["'](?:[\s,;:)}\]]|$)))(?!\[REDACTED:[a-z0-9-]{1,32}\](?:["'\\\r\n]|$))(?=[^\r\n]{0,512}(?:[0-9]|\[REDACTED:))(?:(?<=["'])(?:(?!(?<=["'])["']|\\{0,16}["']\s{0,8}(?:[,}\]\r\n]|$))[^\r\n])+|(?<!["'])[^\r\n]+)/.source}`, 'gi'),
    keep: 1,
  },
  // A bare "Bearer <token>". A token has a digit; prose after the word does not.
  { kind: 'bearer-token', re: new RegExp(`${WORD}(bearer(?:\\s|\\+|%(?:25){0,4}20|${BACKSLASH}{1,4}[nrt]){1,8})${NOT_MARK}(?=[A-Za-z._~+/=-]{0,255}[0-9])[A-Za-z0-9._~+/=-]{20,}`, 'gi'), keep: 1 },
  // Read run by run: a password may hold "/" or "@" unescaped, and looking for the last "@" from every "://" is not linear.
  { kind: 'url-credentials', re: /[^\s"'<>]+/g, replace: hideUserinfo },
  { kind: 'multiline-assignment', re: MULTILINE, keep: 1 },
  { kind: 'encoded-assignment', re: ENCODED, keep: 1 },
  { kind: 'flag-value', re: FLAGS, keep: 1 },
  {
    kind: 'assignment',
    re: ASSIGNMENTS,
    keep: 1,
  },
  { kind: 'email', re: /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}\b/g },
  { kind: 'cookie-value', re: COOKIE_VALUES, keep: 1 },
]);

// Keys whose value is replaced whole, whatever its type: the last snake_case
// word(s) name a credential (githubToken, api_key, secret_key, client_secret,
// pwd, auth), so token_count, password_policy and author are left alone.
// A number, array or object under such a key is replaced too (review on #659).
const SENSITIVE_KEY = /(?:^|_)(?:passwords?|passwd|passphrases?|pass|pwd|secret|secret_?keys?|token|auth|api_?keys?|access_?keys?|authorization|cookies?|private_?keys?|signing_?keys?|encryption_?keys?|credentials?|session_?ids?)$/;
const snake = (key) => key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[-.\s]+/g, '_').toLowerCase();

export const isSensitiveKey = (key) => SENSITIVE_KEY.test(snake(key));

/**
 * Redacts one string. Returns { text, redactions: { kind: count } }. A mark left
 * by a later pattern can show an earlier one that its value goes on, so it reads
 * again until nothing changes: assertNoSecrets then agrees with it.
 *
 * The last pattern, cookie-value, takes the rest of a line, and with it a name
 * that another one needs. So it starts on the text the others have finished: a
 * secret that they hide is gone by then, and no mark brings one back.
 */
export function redactString(text) {
  const redactions = {};
  let out = text;
  for (const patterns of [PATTERNS.slice(0, -1), PATTERNS]) {
    for (let pass = 0; pass < 5; pass++) {
      const before = out;
      for (const { kind, re, keep, replace } of patterns) {
        out = out.replace(re, (...m) => {
          const own = replace?.(m[0]);
          if (own === null) return m[0];
          redactions[kind] = (redactions[kind] ?? 0) + 1;
          return own ?? (keep ? m[keep] : '') + (m.at(-1)?.open ?? '') + MARK(kind);
        });
      }
      if (out === before) break;
    }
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
        if (isSensitiveKey(k) && hidesSecret(x, k)) {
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
        if (isSensitiveKey(k) && hidesSecret(x, k)) residue('sensitive-field', `${path}.${k}`);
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
