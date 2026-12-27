# Bounded input and redaction (SCENO-INT-07)

Issue: [#587](https://github.com/Scenographist/scenographist/issues/587). Code: `scripts/intelligence/bounded-input.mjs` and `scripts/intelligence/redact.mjs`. Tests: `node --test scripts/intelligence/bounded-input.test.mjs scripts/intelligence/redact.test.mjs`.

Every byte that the intelligence tooling reads from a CI artifact, a log or another session passes through this layer before anything else looks at it. It turns bytes into plain JSON values or file contents that stayed within fixed limits. It also redacts secrets and personal data before anything is persisted.

It does not decide whether a record is *valid*: the closed schemas of SCENO-INT-03 ([#583](https://github.com/Scenographist/scenographist/issues/583)) run on its output. It does not decide whether an artifact is *trusted*: the manifest and digest binding of SCENO-INT-06 ([#642](https://github.com/Scenographist/scenographist/pull/642)) does that. The collector of SCENO-INT-15 ([#595](https://github.com/Scenographist/scenographist/issues/595)) is its first intended caller.

This is evidence tooling only. It changes no production gate, has no npm dependency, makes no network call and reads no token.

## Contract

| | |
| --- | --- |
| Contract versions | `sceno.intelligence.bounded-input/v1`, `sceno.intelligence.redaction/v1` (exported as `SCHEMA`) |
| Fixture format | `sceno.intelligence.bounded-input.cases/v1` (`scripts/intelligence/fixtures/bounded-input/jsonl-cases.json`) |
| Runtime | Node 22 (`zlib.crc32`, `String.prototype.isWellFormed`), as in `ci.yml` |

### Functions

| Function | In | Out |
| --- | --- | --- |
| `readBounded(source, maxBytes)` | Node Readable, web ReadableStream or async iterable | one `Buffer`; stops reading and destroys or cancels the source as soon as the total would pass `maxBytes` |
| `decodeUtf8(bytes)` | bytes | string |
| `parseJson(text)` | one JSON text | value |
| `parseJsonl(bytesOrText)` | JSONL | array of objects |
| `gunzipBounded(bytes)` | gzip, one or more members, at most `streamBytes` of input | `Buffer`; refused if any input is left unconsumed (trailing text or zero padding) or if the output `isExecutable` |
| `readZip(bytes)` | a zip held in memory (a GitHub artifact download) | `[{ path, size, crc32, data }]`, sorted by path, directories dropped; nothing is written to disk |
| `safePath(path)` | string | boolean |
| `isExecutable(bytes)` | bytes | boolean |
| `limits(overrides)` | `{ name: number }` | the defaults with some limits tightened |
| `redactString(text)`, `redactValue(value)` | string or JSON value | `{ text \| value, redactions: { kind: count } }` |
| `assertNoSecrets(value)` | JSON value | throws `secret-residue` if redacting again would change anything |
| `prepareJsonl(records)` | array of objects | `{ text, redactions, records }`: redacted, checked, and read back through `parseJsonl` |
| `writeRedactedJsonl(path, records)` | path, array of objects | `{ bytes, redactions }`; temporary file, fsync, rename; mode 0600 |

### Limits

Callers may tighten any limit (`{ limits: { depth: 8 } }`) but never loosen one. A value above the default, or one that is not a positive safe integer, is refused with `bad-limit`.

| Limit | Default | Applies to |
| --- | --- | --- |
| `streamBytes` | 64 MiB | `readBounded`, `decodeUtf8`, `parseJsonl`, `readZip` input |
| `lineBytes` | 1 MiB | one JSONL line |
| `lines` | 100 000 | JSONL lines |
| `depth` | 32 | JSON nesting (the top value is depth 1) |
| `keys` | 1 000 | keys in one object |
| `items` | 100 000 | items in one array |
| `stringChars` | 262 144 | one string or key, in UTF-16 units |
| `path` / `segments` | 512 / 16 | `safePath` |
| `gzipBytes` | 256 MiB | gunzip output |
| `ratio` | 100 | gunzip output ÷ input; zip entry declared size ÷ compressed size |
| `zipEntries` | 10 000 | entries in one zip, directories included |
| `zipEntryBytes` | 256 MiB | one zip entry, declared |
| `zipTotalBytes` | 1 GiB | all zip entries, declared |

### Error codes

Every refusal is a `BoundedInputError` with a `code` from `CODES` and an `at` object holding positions only: `line`, `column`, `entry` (1-based central-directory index), `offset` or `limit`. **Neither the message nor `at` ever contains input text**, so a secret in refused input cannot leak through an error or a log (tested).

| Code | Meaning |
| --- | --- |
| `bad-limit` | a limit override is unknown, not a positive safe integer, or looser than the default |
| `too-large` | a byte or size limit was passed |
| `line-too-long`, `too-many-lines` | JSONL size limits |
| `invalid-utf8` | an invalid, overlong, surrogate or truncated UTF-8 sequence; `offset` is its first byte |
| `bom` | a UTF-8 byte-order mark |
| `lone-surrogate` | a `\uD800`-style escape with no partner |
| `cr-line-ending` | a CR anywhere outside a string (CRLF files included) |
| `blank-line` | an empty or whitespace-only JSONL line |
| `json-syntax` | anything RFC 8259 does not allow, and two values on one line |
| `not-object` | a JSONL line that is not an object |
| `duplicate-key` | the same key twice in one object (`JSON.parse` silently keeps the last) |
| `forbidden-key` | `__proto__`, `constructor` or `prototype` |
| `too-deep`, `too-many-keys`, `too-many-items`, `string-too-long` | structure limits |
| `unsafe-number` | a non-finite number, or an integer outside ±(2^53 − 1), which would lose precision |
| `control-character` | inside a string: C0 controls except tab and LF, DEL, C1 controls (including the 8-bit CSI used by ANSI sequences), ESC, the bidirectional marks U+200E/F, U+202A–202E and U+2066–2069, the line and paragraph separators U+2028/U+2029, zero-width space U+200B and U+FEFF. The zero-width joiners U+200C/U+200D are allowed, because emoji sequences and several scripts need them |
| `gzip-format` | not gzip, or any bytes after the last member, zero padding included; `offset` is where zlib stopped |
| `ratio` | output larger than `ratio` × input |
| `zip-format` | the archive does not add up: no end record, a central record that does not match its local header, data running into the central directory, entries in the wrong place |
| `zip-encrypted`, `zip-method`, `zip-zip64` | encryption (traditional or strong), a method other than stored or deflate, zip64 |
| `zip-symlink` | a symlink, device, FIFO or socket entry |
| `zip-duplicate` | the same name twice, compared case-insensitively |
| `zip-overlap` | entries whose data overlap (the overlapping-file zip bomb) |
| `zip-size-mismatch`, `zip-crc` | inflated bytes differ from the declared size or CRC-32 |
| `too-many-entries` | more than `zipEntries` |
| `unsafe-path` | a name that `safePath` refuses |
| `path-collision` | a file whose name is also a directory of another entry |
| `executable` | a zip entry with an execute bit, or a zip entry or gunzip output that starts like ELF, PE, Mach-O, WebAssembly or a `#!` script |

`redact.mjs` adds one code, `secret-residue`, with `kind` and a JSON `path` such as `$.steps[2].env`.

### Paths

`safePath` is the rule of `safePath` in `scripts/intelligence/manifest.mjs` (#642, `503c306`): one to 16 segments of 1–128 characters from `A–Z a–z 0–9 . _ @ + -`, joined by `/`, at most 512 characters in all. No segment may be `.` or `..`, start with `-`, or be a Windows device name before its first `.` (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`, in any case). That refuses absolute paths, `..`, backslashes, drive letters, empty segments, spaces, control characters and every non-ASCII name. Because only ASCII is allowed, zip names are read as Latin-1 without any risk of a UTF-8 lookalike. #642 merged first, so `safePath` here calls `safePath` from `manifest.mjs` and keeps only the option to tighten the length and depth limits. There is one copy of the segment rule.

### Redaction

`[REDACTED:<kind>]` replaces each match, with `kind` matching `[a-z0-9-]{1,32}`.

How records with marks are handled downstream is up to #583 ([#663](https://github.com/Scenographist/scenographist/pull/663), `docs/intelligence/schemas.md`):
- `validate()` takes values already parsed by `parseJsonl`, never text, so duplicate keys and unsafe numbers are refused here before it runs;
- free-text fields accept whole marks. In v1 the only one is a test title (`test-events` `/events/*/titlePath/*`). A broken mark there is `MALFORMED_REDACTION`;
- a mark in any other string (an id, digest, revision, path, name, run id, repository, enum or time) is `REDACTED_STRUCTURED_FIELD`, and the record is quarantined rather than stored with a hole;
- a title's assertion id is the digest of the title as stored, so the writer computes it after redaction.

Per-kind counts are returned alongside the records (the `redactions` sidecar). No record schema has a count field.

Who may see unredacted input is #582's rule ([#662](https://github.com/Scenographist/scenographist/pull/662), `docs/intelligence/threat-model.md`, "Who may read unredacted input": rules I-11, R-18, P-06, P-07 and T-16), not this module's: only the collector, in memory, before this redaction runs. Nothing unredacted is persisted. Rules R-03 and R-04 require records built from this output to state `context.handling.redaction: "applied"`.

The kinds, in the order they are applied:

| Kind | Shape |
| --- | --- |
| `private-key` | a PEM `-----BEGIN … PRIVATE KEY-----` block (without an END line, everything after BEGIN) |
| `github-token` | `ghp_ gho_ ghu_ ghs_ ghr_`, `github_pat_` |
| `aws-access-key` | `AKIA ASIA AGPA AIDA AROA ANPA ANVA AIPA` + 16 |
| `slack-token` | `xoxa- xoxb- xoxp- xoxo- xoxs- xoxr- xapp-` |
| `api-key` | `sk-`, `sk-ant-`, `sk-proj-` + 20 or more |
| `stripe-key` | `sk_live_ sk_test_ rk_… pk_…` |
| `webhook-secret` | `whsec_` + 16 or more |
| `gitlab-token` | `glpat-` + 16 or more |
| `cloudflare-token` | `cfut_ cfat_ cfk_` + 20 or more with a digit among them |
| `google-api-key` | `AIza` + 35 |
| `npm-token` | `npm_` + 36 |
| `app-token` | this app's own `sgt_ sgo_ sgr_` + 20 or more |
| `jwt` | `eyJ` + 16 or more, with the parts that follow it after a `.` |
| `cookie-header` | the `name=value` pairs after `Cookie:`, `Set-Cookie:` or `HTTP_COOKIE=`, to the closing quote if quoted, otherwise to the end of the line and of any folded lines after it |
| `cookie-value` | the same pairs in other spellings: after `cookie =`, `cookie =>`, `cookie ->`, `Cookies:`, `Cookie2:`, `cookieHeader =`, `sessionCookie =`, `CURLOPT_COOKIE,`, and after `--cookie` or curl's `-b` (`-sb` and `-bname=` too), also on the next line after a `\`. To the closing quote if quoted, otherwise to the end of the line. It starts only on text that the other patterns have finished, so it never uncovers what they hide |
| `url-signature` | the value of `sig`, `signature`, `X-Amz-Signature` or `X-Goog-Signature` in a URL query, also where the `&`, `?` or `=` is written `\u0026`, `%26`, `%3F` or `%3D` |
| `authorization-header` | the value after `Authorization:` / `Proxy-Authorization:` with `Bearer`, `Basic`, `Token` or `Digest` (the header name is kept) |
| `authorization-value` | any other `Authorization:` value with a digit in it (Digest, AWS4, a custom scheme or none), to the closing quote or the end of the line |
| `bearer-token` | the value after a bare `Bearer`: 20 characters or more with a digit among them. The space may be written `%20`, `+` or `\n` |
| `url-credentials` | the `user:password` in a URL, to the last `@` before a space or quote (the scheme and host are kept) |
| `assignment` | the value in `…password=`, `…secret:`, `…token=`, `…api_key=`, `…access_key=`, `…private_key=`, `…signing_key=`, `…encryption_key=`, `…client_secret=`, `…credential=` (4 characters or more). A quoted value is taken to its closing quote, or to the end of the line without one. A bare value is taken to the next space, also past a `,`, `;`, `&` or quote inside it. A `,`, `;` or `&` ends it only when a space, the end, a quote, a backslash or another `name=` or `name:` follows; a quote ends it only when a space, the end or closing punctuation follows |
| `multiline-assignment` | the same names, with a quoted value that runs over several lines, or a YAML `\|` or `>` block |
| `encoded-assignment` | the same names and `passphrase`, `passcode`, with a quote or separator that is percent-encoded, an HTML entity, a `\u` escape or escaped more than once; in backticks; or after `=>` or `:=`. Also `pass=`, `auth=` and `session_id=` when the value has a digit |
| `flag-value` | the value after `--password` and the other names when it has a digit, and the password in `-u user:password` |
| `email` | an e-mail address |
| `sensitive-field` | the whole value, of any type (string, number, boolean, array or object), of a key whose last words name a credential: `password`, `passwd`, `passphrase`, `pass`, `pwd`, `secret`, `secretKey`, `token`, `auth`, `apiKey`/`api_key`, `accessKey`, `authorization`, `cookie`, `privateKey`, `signingKey`, `encryptionKey`, `credential(s)`, `sessionId`, and the plurals of `password`, `passphrase`, `apiKey`, `accessKey`, `privateKey`, `signingKey`, `encryptionKey`, `secretKey`, `cookie` and `sessionId`. `null` and `''` are kept, and so is `true` or `false` under a key named exactly `pass`, which is a test result. `tokenCount`, `token_count`, `tokens`, `passwordPolicy` and `author` are not matched |

A shape is found beside an underscore too (`PREFIX_ghp_…`), but not inside a longer word (`task-…`). An escape that is written out is not part of a word: a credential right after `\n`, `\t`, `\u001b[31m`, `[31m`, `[K`, `%20`, `%2520`, `%5Cn` or `%1B%5B31m` is found, by the shapes above and by the `Cookie`, `Authorization`, `Bearer`, flag and assignment rules (tested). So a word that starts with `sk-` right after such characters goes too: `C:\ask-the-question-about-things-here` loses all but its first letter. Before 26 December 2026 it was not, so a store written earlier may hold one: recheck it or collect again.

Keys are redacted as well as values. A value counts as already redacted only if it is exactly one mark followed by a delimiter or the end of the string. A value that merely starts with a mark, such as `[REDACTED:x]hunter22`, is redacted again (tested; this closed a bypass found during development). Redaction is deterministic and idempotent. No pattern caps a secret's length, and the worst-case strings at the 256 KiB limit run in linear time, about a second or less each (tested).

**Not recognised, so not redacted** (examples, not every spelling there is; tested, so that the list stays true): a value under a neutral name, also when the credential's name is itself a value (`{"name":"PASSWORD","value":"…"}`, `{"name":"Cookie","value":"…"}`, `["--password","…"]`); `the password is …` in a sentence; `mysql -p…`; base64 or another encoding of a whole assignment; an OAuth `?code=`; a value shorter than 4 characters; a `Cookie:` with no `name=` in it, percent-encoded, with a colour code between the word and the colon, with a hidden character in the word, or with a full-width colon; cookies as an object, a call or a cookie file (`cookies = {"sid":"…"}`, `cookies['sid'] = '…'`, `res.cookie('sid', '…')`, a line with tabs, a `cookie: |` block), `-b=sid=…`; `cookie = a; sid=…` without quotes, which reads like code; an unquoted `-b sid=…` that is not at the start of a line and has no `curl` in the 1,000 characters before it on the line; a percent-encoded `Authorization:` header other than `Bearer`; a token right after another terminal code whose escape character is gone (`[2J`). After `password=abcd,` a following `name=value` is read as the next setting, so a password that itself contains `,name=` keeps that tail. For these, refuse the text or keep it out: raw logs are not an input (#584).

## Failure handling

- **Fail closed.** Any refusal throws before a value is returned. Nothing is returned partially. `readZip` checks every entry name, size and offset before it inflates anything, and inflation stops at the declared size.
- **Nothing unredacted reaches disk.** `writeRedactedJsonl` redacts, runs `assertNoSecrets`, re-reads its own output through `parseJsonl`, and only then writes a temporary file in the same directory. It fsyncs the file, renames it into place, then fsyncs the directory where the platform allows, so the rename survives a crash. If any step fails, the temporary file is removed and the target is not created (tested).
- **Errors are safe to log.** They carry codes and positions only.

## Limitations and unknowns

- **A bare value can end early.** In `password=correct horse`, `password=ab&cd=ef`, `password=ab,cd:ef`, `password=ab;"cd"` and `password=ab",cd`, nothing tells the rest of the value from ordinary text, so only the part before it is redacted. A value shorter than 4 characters stays. Inside parsed JSON, the whole value of a credential-named key is replaced instead.
- **JSON inside plain text is read as text.** In a `.log` or `.txt`, a value that holds an escaped quote inside escaped JSON can end at that quote, JSON escaped three times is not recognised, and a redacted line may no longer be valid JSON. `.json` and `.jsonl` files are parsed first and are not affected.
- **A very long value.** One unbroken value of about 4 MB or more in a `.log` or `.txt` exceeds what the pattern engine can hold. The collector then records the file as `unreadable` and does not store it.
- **Pattern redaction is a backstop.** A secret with no known shape, under a key that does not name a credential, is not caught. High-entropy detection is not attempted, because it would also redact the SHA-1 and SHA-256 values this tooling exists to record. Producers should not emit raw logs in the first place (#584).
- **Emails are redacted wherever they appear**, including in fields where an owner might want them. No allowlist exists yet.
- **Zip64 is refused.** The zip format needs zip64 only past 4 GiB or 65 535 entries, which is far beyond the limits here. Whether GitHub's artifact zips ever use it below that is unverified. If a real artifact needs it, that is a deliberate change to this contract.
- **`readZip` holds the archive in memory**, up to `streamBytes` (64 MiB). Streaming extraction to disk is left to the collector (#595). It should still call `safePath` and `isExecutable` on each entry.
- **Executable detection is by magic number and mode bits.** A text file that happens to start with `MZ` or `#!` is refused (a documented false positive). HTML or SVG with script is not detected. Nothing here renders content.
- **Checked against #583 by local composition only.** On 19 December 2026, `prepareJsonl` output was run through `validate()` from #663 at f3b4d0e, with synthetic secrets and no change to either branch. A token in a test title became `[REDACTED:github-token]`. The record validated once its assertion id was recomputed after redaction; before that it failed with `ID_DIGEST_MISMATCH`, as #583 specifies. A token in `file` gave `REDACTED_STRUCTURED_FIELD`. This is not yet a test in either suite, because neither PR has merged.
- **Mutation check, run locally.** Removing each guard in turn turned at least one test red, except `assertNoSecrets` inside `prepareJsonl`. That one is defence in depth, because redaction already removes everything the residue check would catch. It is tested directly instead.

## Rollback

The change is additive: two modules, their tests and fixtures, this document, and one `node --test scripts/intelligence/*.test.mjs` step in the `workflow-lint` job of `ci.yml`, beside the `scripts/ci` tests. Most later modules in `scripts/intelligence/` and the intelligence Worker have since come to use them, so a rollback has to revert those first (search for `bounded-input.mjs` and `redact.mjs`). If #642 merged first and added the same step, remove only the files listed above and leave the step in place.
