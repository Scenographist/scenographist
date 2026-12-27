// SCENO-INT-07 (#587): redaction before persistence.
// Secret-shaped values are assembled here from parts, so no token-shaped literal is committed
// (secret scanning would flag one, and a real-looking token in the tree is itself a finding).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseJsonl } from './bounded-input.mjs';
import { MARK, PATTERNS, assertNoSecrets, isSensitiveKey, prepareJsonl, redactString, redactValue, writeRedactedJsonl } from './redact.mjs';

const fixture = (name) => readFileSync(new URL(`./fixtures/bounded-input/${name}`, import.meta.url), 'utf8');
// Deterministic filler: hex of a fixed hash, so values look random but never change.
const filler = (seed, n, alphabet = 'base62') => {
  let out = '';
  for (let k = 0; out.length < n; k++) out += createHash('sha256').update(`${seed}:${k}`).digest(alphabet === 'hex' ? 'hex' : 'base64url').replace(/[-_]/g, '');
  return out.slice(0, n);
};
const SECRETS = {
  GITHUB: ['gh', 'p_', filler('gh', 36)].join(''),
  AWS: ['AK', 'IA', filler('aws', 16).toUpperCase().replace(/[^A-Z0-9]/g, 'Q')].join(''),
  BEARER: filler('bearer', 40),
  PASSWORD: filler('pw', 18),
  OPAQUE: filler('opaque', 24),
  ANTHROPIC: ['sk', '-ant-', filler('ant', 48)].join(''),
  JWT: ['ey', 'J', filler('h', 20), '.ey', 'J', filler('p', 40), '.', filler('s', 43)].join(''),
  PEM_BODY: filler('pem', 64),
};
const fill = (text) => text.replace(/\{\{([A-Z_]+)\}\}/g, (_, k) => SECRETS[k]);

test('the secrets fixture redacts to the expected file exactly, and the residue check passes', () => {
  const records = parseJsonl(fill(fixture('secrets.template.jsonl')));
  const { text, redactions } = prepareJsonl(records);
  assert.equal(text, fixture('secrets.expected.jsonl'));
  for (const s of Object.values(SECRETS)) assert.ok(!text.includes(s), 'a secret survived');
  assert.deepEqual(redactions, {
    'api-key': 1,
    'authorization-header': 1,
    'aws-access-key': 1,
    email: 1,
    'github-token': 2,
    jwt: 1,
    'private-key': 1,
    'sensitive-field': 2,
    'url-credentials': 1,
  });
});

test('the clean fixture passes through unchanged: hashes, ids, counters and ordinary prose are not secrets', () => {
  const text = fixture('clean.jsonl');
  const out = prepareJsonl(parseJsonl(text));
  assert.equal(out.text, text);
  assert.deepEqual(out.redactions, {});
});

test('redaction is deterministic and idempotent', () => {
  const records = parseJsonl(fill(fixture('secrets.template.jsonl')));
  const once = prepareJsonl(records);
  assert.equal(prepareJsonl(records).text, once.text);
  const twice = prepareJsonl(once.records);
  assert.equal(twice.text, once.text);
  assert.deepEqual(twice.redactions, {});
});

test('credential-named keys are recognised across naming styles, and look-alikes are not', () => {
  for (const k of ['password', 'apiKey', 'api_key', 'API-KEY', 'clientSecret', 'Authorization', 'set-cookie', 'privateKey', 'signingKey', 'encryption_key', 'cookies', 'credentials', 'githubToken', 'session_id', 'secret_key', 'awsSecretAccessKey', 'pass', 'pwd', 'auth', 'basicAuth', 'passphrase', 'keyPassphrase'])
    assert.ok(isSensitiveKey(k), k);
  for (const k of ['tokens', 'tokenCount', 'token_count', 'secretSanta', 'keyboard', 'monkey', 'passwordPolicy', 'author', 'cookieConsent']) assert.equal(isSensitiveKey(k), false, k);
});

test('any value under a credential-named key is replaced, whatever its type; null and empty strings stay (review on #659)', () => {
  const pw = filler('review', 14);
  // The record from the #659 review: each value reached disk before the fix.
  const record = { password: 98765432, token: [pw], credentials: { user: 'svc', pass: pw }, secret_key: pw, pwd: pw, auth: pw };
  assert.throws(() => assertNoSecrets(record), (e) => e.code === 'secret-residue' && e.kind === 'sensitive-field');
  const { text, redactions } = prepareJsonl([record]);
  assert.ok(!text.includes(pw) && !text.includes('98765432'), text);
  assert.equal(text, '{"password":"[REDACTED:sensitive-field]","token":"[REDACTED:sensitive-field]","credentials":"[REDACTED:sensitive-field]","secret_key":"[REDACTED:sensitive-field]","pwd":"[REDACTED:sensitive-field]","auth":"[REDACTED:sensitive-field]"}\n');
  assert.deepEqual(redactions, { 'sensitive-field': 6 });
  assert.deepEqual(redactValue({ token: null, password: '', cookie: false }).value, { token: null, password: '', cookie: '[REDACTED:sensitive-field]' });
  // Non-credential keys keep structured values.
  assert.deepEqual(redactValue({ token_count: 3, passwordPolicy: { minLength: 12 }, author: 'a' }).value, { token_count: 3, passwordPolicy: { minLength: 12 }, author: 'a' });
});

test('redactValue does not modify its input and keeps colliding keys apart', () => {
  const input = { [SECRETS.GITHUB]: 1, [SECRETS.GITHUB.replace(/.$/, 'Z')]: 2 };
  const frozen = structuredClone(input);
  const { value } = redactValue(input);
  assert.deepEqual(input, frozen);
  assert.deepEqual(Object.values(value), [1, 2]);
  assert.equal(Object.keys(value).length, 2);
});

test('assertNoSecrets fails closed with the kind and JSON path, never the secret', () => {
  for (const [value, kind, path] of [
    [{ a: [`x ${SECRETS.GITHUB}`] }, 'github-token', '$.a[0]'],
    [{ b: { password: 'hunter22' } }, 'sensitive-field', '$.b.password'],
    [{ [SECRETS.AWS]: 1 }, 'aws-access-key', '$.<key>'],
  ]) {
    assert.throws(
      () => assertNoSecrets(value),
      (e) => e.code === 'secret-residue' && e.kind === kind && e.path === path && !e.message.includes('hunter22') && !e.message.includes(SECRETS.GITHUB),
    );
  }
  assert.doesNotThrow(() => assertNoSecrets({ a: MARK('github-token'), password: MARK('sensitive-field') }));
});

test('a credential in text is redacted to its end, and what follows it stays', () => {
  const [a, b] = [filler('v1', 10), filler('v2', 10)];
  const M = '[REDACTED:assignment]';
  for (const [text, want] of [
    [`DB_PASSWORD=${a}&${b}`, `DB_PASSWORD=${M}`],
    [`DB_PASSWORD=${a};${b},${a}'${b} next`, `DB_PASSWORD=${M} next`],
    [`password="${a} ${b} 42" next`, `password="${M}" next`],
    [`secret: 'ab ${b}', x: 1`, `secret: '${M}', x: 1`],
    [`password="it's ${b}" next`, `password="${M}" next`],
    [`password="a\\"${b}" next`, `password="${M}" next`],
    [`{\\"token\\": \\"${a} ${b}\\", \\"x\\": 1}`, `{\\"token\\": \\"${M}\\", \\"x\\": 1}`],
    [`{'token': '${a} ${b}', 'x': 1}`, `{'token': '${M}', 'x': 1}`],
    [`password=\\${a}`, `password=${M}`],
    [`password=[REDACTED:x]&${a}`, `password=${M}`],
    [`password="[REDACTED:x] ${a}"`, `password="${M}"`],
    [`password=${SECRETS.GITHUB}&${a}`, `password=${M}`],
    [`password="${a}"tail`, `password="${M}"tail`],
    // Where the value is over.
    [`?access_token=${a}&next=1&z=2`, `?access_token=${M}&next=1&z=2`],
    [`password=${a}, user=bob; host:x`, `password=${M}, user=bob; host:x`],
    [`password=${a},user=bob`, `password=${M},user=bob`],
    [`{"env":"PASSWORD=${a}","x":1}`, `{"env":"PASSWORD=${M}","x":1}`],
    [`sh -c 'TOKEN=${a}' && ls`, `sh -c 'TOKEN=${M}' && ls`],
    [`password="${a} ${b}`, `password="${M}`],
    [`password="${a} ${b}\nnext "line"`, `password="${M}\nnext "line"`],
    [`password=${a},"q":1`, `password=${M},"q":1`],
    [`password=${a},\\"q\\":1`, `password=${M},\\"q\\":1`],
    [`password=${a},user:bob`, `password=${M},user:bob`],
    [`token=${a}&a%20b=1`, `token=${M}&a%20b=1`],
    [`password=${a},`, `password=${M},`],
    [`(password=${a}"`, `(password=${M}"`],
    [`\\"password=${a}\\", x`, `\\"password=${M}\\", x`],
    [`{\\'token\\': \\'${a} ${b}\\', x: 1}`, `{\\'token\\': \\'${M}\\', x: 1}`],
    [`password='a\\'${b}' next`, `password='${M}' next`],
    // Shorter than 4 characters.
    ['password=abc', 'password=abc'],
    ['password="abc" x', 'password="abc" x'],
    [`{"token":"","name":"kept value"}`, `{"token":"","name":"kept value"}`],
  ]) {
    const { text: out } = redactString(text);
    assert.equal(out, want);
    assert.deepEqual(redactString(out), { text: out, redactions: {} }, 'a second pass finds nothing');
  }
});

test('no part of a credential survives a spelling that is hard to read', () => {
  const [a, b] = [`${filler('p1', 10)}1`, `${filler('p2', 10)}2`];
  const [A, E, F, H, U] = ['assignment', 'encoded-assignment', 'flag-value', 'authorization-value', 'url-credentials'].map(MARK);
  const M = MARK('multiline-assignment');
  for (const [text, want] of [
    // Encoded, escaped more than once, or quoted in another way.
    [`password=&quot;${a} ${b}&quot; next`, `password=${A}; next`],
    [`&quot;password&quot;:&quot;${a}&quot;`, `&quot;password&quot;:&quot;${E}&quot;`],
    [`%22password%22%3A%22${a}%20${b}%22`, `%22password%22%3A%22${E}%22`],
    [`password%253D${a}`, `password%253D${E}`],
    [`"password\\u0022:\\u0022${a} ${b}\\u0022"`, `"password\\u0022:\\u0022${E}\\u0022"`],
    [`{\\\\\\"token\\\\\\":\\\\\\"${a} ${b}\\\\\\"}`, `{\\\\\\"token\\\\\\":\\\\\\"${E}\\\\\\"}`],
    [`password=\`${a} ${b}\` next`, `password=${A} next`],
    [`:password=>"${a} ${b}", x`, `:password=${A}", x`],
    [`password := ${a}`, `password := ${E}`],
    [`password\uff1a${a}`, `password\uff1a${E}`],
    // Names with more than one meaning, and flags.
    [`KEY_PASSPHRASE=${a}`, `KEY_PASSPHRASE=${E}`],
    [`pass=${a} session_id=${b}`, `pass=${E} session_id=${E}`],
    [`login --password ${a} --verbose`, `login --password ${F} --verbose`],
    [`curl -u user:${a} https://h.test`, `curl -u user:${F} https://h.test`],
    [`password${' '.repeat(12)}= ${a}`, `password${' '.repeat(12)}= ${A}`],
    // Over several lines.
    [`password="${a}\n${b}" next`, `password="${M}" next`],
    [`password: |\n  ${a}\n  ${b}\nnext: 1`, `password: ${M}\nnext: 1`],
    [`Cookie: sid=${a};\r\n id=${b}\r\nHost: h`, 'Cookie: [REDACTED:cookie-header]\r\nHost: h'],
    // Any Authorization scheme, to the end.
    [`Authorization: ${a}\nnext`, `Authorization: ${H}\nnext`],
    [`Authorization: AWS4-HMAC-SHA256 Credential=${a}/x, Signature=${b}`, `Authorization: ${H}`],
    [`Authorization: Digest username="u", response="${a}"\nnext`, `Authorization: ${H}\nnext`],
    [`{"authorization":"Bearer ${a},${b}","x":1}`, `{"authorization":"${H}","x":1}`],
    // A password holds "/" or "@", or has no user name.
    [`postgres://u:${a}@${b}@h.test/db next`, `postgres://${U}@h.test/db next`],
    [`postgres://u:${a}/${b}@h.test/db`, `postgres://${U}@h.test/db`],
    [`redis://:${a}@h.test`, `redis://${U}@h.test`],
    [`https://h.test/x?u=https://u:${a}@h.test`, `https://h.test/x?u=https://${U}@h.test`],
    // Longer than any cap there used to be.
    [`${['gh', 'p_'].join('')}${a.repeat(60)} ok`, '[REDACTED:github-token] ok'],
    [`${['xo', 'xb-'].join('')}${a.repeat(60)} ok`, '[REDACTED:slack-token] ok'],
    [`${['ey', 'J'].join('')}${a.repeat(600)}.${['ey', 'J'].join('')}${b.repeat(900)}.${a} ok`, '[REDACTED:jwt] ok'],
    [`https://u:${a.repeat(60)}@h.test`, `https://${U}@h.test`],
    [`${['-----BEGIN ', 'PRIVATE KEY-----'].join('')}\n${a.repeat(4000)}\n${['-----END ', 'PRIVATE KEY-----'].join('')} ok`, '[REDACTED:private-key] ok'],
    // Not credentials.
    ...['https://h.test:8080/a@b', 'https://h.test/a:b@c', 'authorization: only the owner may open it', 'pass = every check', 'auth=required', 'two passwords => refused'.replace('passwords', 'pages'), 'run --token-count 12', 'password: |', 'npx @scope/x@1.2.3'].map((same) => [same, same]),
  ]) {
    const { text: out } = redactString(text);
    assert.equal(out, want);
    assert.deepEqual(redactString(out), { text: out, redactions: {} }, 'a second pass finds nothing');
  }
});

test('what redaction does not recognise is written down, not claimed', () => {
  const a = `${filler('k', 10)}1`;
  for (const text of [`the password is ${a}`, `mysql -p${a}`, Buffer.from(`password=${a}`).toString('base64'), `https://h.test/cb?code=${a}`, 'password=abc', `Authorization%3A%20Basic%20${a}`, `Cookie%3A%20sid%3D${a}`, `Cookie: ${a}`, `\u001b[32mCookie\u001b[0m: sid=${a}`, `cookies = {"sid":"${a}"}`, `Coo\u200bkie: sid=${a}`, `Cookie\uff1a sid=${a}`, `cookie = plain; sid=${a}`, `other -b sid=${a}`, `curl -b=sid=${a}`, `cookies['sid'] = '${a}'`, `res.cookie('sid', '${a}')`, `h.test\tFALSE\t/\tTRUE\t0\tsid\t${a}`, `cookie: |\n  sid=${a}`, `x[2J${['gh', 'p_', filler('gh', 36)].join('')}`])
    assert.equal(redactString(text).text, text);
  for (const value of [{ name: 'PASSWORD', value: a }, ['--password', a], { name: 'Cookie', value: `sid=${a}` }]) assert.deepEqual(redactValue(value).value, value);
});

test('cookie headers and signed URLs lose the credential and nothing outside it', () => {
  const [a, b] = [filler('c1', 20), filler('c2', 20)];
  const slackApp = ['xa', 'pp-1-', filler('xapp', 30)].join('');
  for (const [text, want] of [
    [`Cookie: session=${a}; id="${b}"\nnext line`, 'Cookie: [REDACTED:cookie-header]\nnext line'],
    [`set-cookie: sid=${a}; Path=/; HttpOnly`, 'set-cookie: [REDACTED:cookie-header]'],
    [`{"cookie": "sid=${a}", "x": "a=b"}`, '{"cookie": "[REDACTED:cookie-header]", "x": "a=b"}'],
    [`Cookie: [REDACTED:x] session=${a}`, 'Cookie: [REDACTED:cookie-header]'],
    [`https://h.test/z?sp=r&sig=${a}%3D&se=1 ok`, 'https://h.test/z?sp=r&sig=[REDACTED:url-signature]&se=1 ok'],
    [`https://h.test/z?X-Amz-Signature=${a}`, 'https://h.test/z?X-Amz-Signature=[REDACTED:url-signature]'],
    [`https://h.test/z?a=1\\u0026sig=${a}`, 'https://h.test/z?a=1\\u0026sig=[REDACTED:url-signature]'],
    [`next=https%3A%2F%2Fh.test%3Fsig%3D${a} ok`, 'next=https%3A%2F%2Fh.test%3Fsig%3D[REDACTED:url-signature] ok'],
    [`https://h.test/z?signature=${a}&X-Goog-Signature=${b}`, 'https://h.test/z?signature=[REDACTED:url-signature]&X-Goog-Signature=[REDACTED:url-signature]'],
    [`HTTP_COOKIE=sid=${a}; t=${b}`, 'HTTP_COOKIE=[REDACTED:cookie-header]'],
    [`Cookie: "sid=it's${a}" kept`, 'Cookie: "[REDACTED:cookie-header]" kept'],
    [`{\\"cookie\\": \\"sid=${a}\\", \\"x\\": 1}`, '{\\"cookie\\": \\"[REDACTED:cookie-header]\\", \\"x\\": 1}'],
    [`{"cookie":"theme=\\"dark\\"; sid=${a}","x":1}`, '{"cookie":"[REDACTED:cookie-header]","x":1}'],
    [`-H 'Cookie: sid=${a}'`, '-H \'Cookie: [REDACTED:cookie-header]'],
    [`{'cookie': 'sid=${a}', 'x': 1}`, "{'cookie': '[REDACTED:cookie-header]', 'x': 1}"],
    [`{\\'cookie\\': \\'sid=${a}\\', \\'x\\': 1}`, "{\\'cookie\\': \\'[REDACTED:cookie-header]\\', \\'x\\': 1}"],
    [`Cookie: user@example.test sid=${a}`, 'Cookie: [REDACTED:cookie-header]'],
    ['https://h.test/z?sig=a@b.co%3D&x=1', 'https://h.test/z?sig=[REDACTED:url-signature]&x=1'],
    [`q=a%26sig=${a} ok`, 'q=a%26sig=[REDACTED:url-signature] ok'],
    ['xsig=1234567890', 'xsig=1234567890'],
    [`Cookie: plain; sid=${a}`, 'Cookie: [REDACTED:cookie-header]'],
    // Spaces around the signs, "=" for ":", the old header name, and curl's own flags.
    [`Cookie :  sid = ${a} ; t = ${b}`, 'Cookie :  [REDACTED:cookie-value]'],
    [`Cookie2: sid=${a}`, 'Cookie2: [REDACTED:cookie-value]'],
    [`document.cookie = "sid=${a}; t=${b}"; go()`, 'document.cookie = "[REDACTED:cookie-value]"; go()'],
    [`Cookie => sid=${a}`, 'Cookie => [REDACTED:cookie-value]'],
    [`curl -b 'sid=${a}; t=${b}' https://h.test`, "curl -b '[REDACTED:cookie-value]' https://h.test"],
    [`curl --cookie "sid=${a}" https://h.test`, 'curl --cookie "[REDACTED:cookie-value]" https://h.test'],
    [`curl --cookie=sid=${a}`, 'curl --cookie=[REDACTED:cookie-value]'],
    [`curl -sb 'sid=${a}' https://h.test`, "curl -sb '[REDACTED:cookie-value]' https://h.test"],
    [`curl https://h.test -bsid=${a}`, 'curl https://h.test -b[REDACTED:cookie-value]'],
    [`curl 'https://h.test' \\\n  -b sid=${a}`, "curl 'https://h.test' \\\n  -b [REDACTED:cookie-value]"],
    [`Cookies: sid=${a}`, 'Cookies: [REDACTED:cookie-value]'],
    [`const cookieHeader = "sid=${a}";`, 'const cookieHeader = "[REDACTED:cookie-value]";'],
    [`Cookie -> sid=${a}`, 'Cookie -> [REDACTED:cookie-value]'],
    // The value on the next line, a digit in the flags, a space inside the quote, longer names.
    [`curl -b \\\n 'sid=${a}'`, "curl -b \\\n '[REDACTED:cookie-value]'"],
    [`curl -4b sid=${a}`, 'curl -4b [REDACTED:cookie-value]'],
    [`-b ' sid=${a}'`, "-b ' [REDACTED:cookie-value]'"],
    [`curl -b $'sid=${a}' u`, "curl -b $'[REDACTED:cookie-value]' u"],
    [`sessionCookie = 'sid=${a}'; session_cookie = "sid=${b}"`, 'sessionCookie = \'[REDACTED:cookie-value]\'; session_cookie = "[REDACTED:cookie-value]"'],
    [`setopt(c, CURLOPT_COOKIE, "sid=${a}")`, 'setopt(c, CURLOPT_COOKIE, "[REDACTED:cookie-value]")'],
    // These run last, so a bare value to the end of the line does not hide the start of another secret.
    [`curl u -b sid=1 -d password="first\n${a}"`, 'curl u -b [REDACTED:cookie-value]'],
    [`login(cookies=dict(a=1), password=\n "${a}")`, 'login(cookies=[REDACTED:cookie-value]\n "[REDACTED:assignment]")'],
    [`curl -b sid=1 -H "Authorization:\n ${a}"`, 'curl -b [REDACTED:cookie-value]\n [REDACTED:authorization-value]'],
    // Nor when the first line of the secret holds the other quote, which takes the other patterns two passes.
    [`curl u -b sid=abc -d password="it's line one\n${a}"`, 'curl u -b [REDACTED:cookie-value]'],
    [`docker run -e COOKIE=sid=1 -e PASSWORD="it's one\n${a}" app`, 'docker run -e COOKIE=[REDACTED:cookie-value]'],
    [`login(cookies=dict(a=1), password="it's one\n${a}")`, 'login(cookies=[REDACTED:cookie-value]'],
    [`cookieStr = "sid=${a}"`, 'cookieStr = "[REDACTED:cookie-value]"'],
    [`curl -#b 'sid=${a}' u`, "curl -#b '[REDACTED:cookie-value]' u"],
    // Longer than any cap: nothing of it stays, and nothing is left to find.
    [`Cookie: ${'k=v; '.repeat(3000)}\nok`, 'Cookie: [REDACTED:cookie-header]\nok'],
    [`Cookie: sid=${'q'.repeat(9000)}`, 'Cookie: [REDACTED:cookie-header]'],
    [`https://h.test/z?sig=${'q'.repeat(9000)}&a=1`, 'https://h.test/z?sig=[REDACTED:url-signature]&a=1'],
    [`password=${'q'.repeat(9000)} ok`, 'password=[REDACTED:assignment] ok'],
    [`Authorization: Basic ${'q'.repeat(9000)}`, 'Authorization: Basic [REDACTED:authorization-header]'],
    [`Bearer 1${'q'.repeat(9000)}`, 'Bearer [REDACTED:bearer-token]'],
    [['cf', 'at_', a, b].join(''), '[REDACTED:cloudflare-token]'],
    [['cf', 'k_', a, b].join(''), '[REDACTED:cloudflare-token]'],
    [slackApp, '[REDACTED:slack-token]'],
    // Not credentials.
    ['cookie: consent banner', 'cookie: consent banner'],
    ['cookie: banner is hidden when consent=true', 'cookie: banner is hidden when consent=true'],
    ['Cookie:\nPATH=/usr/bin', 'Cookie:\nPATH=/usr/bin'],
    ['curl -b jar.txt https://h.test', 'curl -b jar.txt https://h.test'],
    ['git checkout -b fix-cookie', 'git checkout -b fix-cookie'],
    ['git checkout -b feature=one', 'git checkout -b feature=one'],
    ['mount -b a=b; rm c=d', 'mount -b a=b; rm c=d'],
    ['const cookie = parse(h); const a = 1;', 'const cookie = parse(h); const a = 1;'],
    ['cookie => cookie.name === id', 'cookie => cookie.name === id'],
    ['const cookies = list.map(c => c.id); a = 1', 'const cookies = list.map(c => c.id); a = 1'],
    ['cookies = 3 of 4 loaded, retries=2', 'cookies = 3 of 4 loaded, retries=2'],
    ['cfat_configuration_settings_default_value', 'cfat_configuration_settings_default_value'],
    ['a signature = b, design=1', 'a signature = b, design=1'],
  ]) {
    const { text: out } = redactString(text);
    assert.equal(out, want);
    assert.deepEqual(redactString(out), { text: out, redactions: {} }, 'a second pass finds nothing');
  }
});

test('every pattern has a positive case in the fixture or here, and each kind is named once', () => {
  const kinds = PATTERNS.map((p) => p.kind);
  assert.equal(new Set(kinds).size, kinds.length);
  for (const kind of [...kinds, 'sensitive-field']) assert.match(MARK(kind), /^\[REDACTED:[a-z0-9-]{1,32}\]$/, kind);
  const extra = {
    'slack-token': ['xo', 'xb-', filler('sl', 24)].join(''),
    'stripe-key': ['sk', '_live_', filler('st', 24)].join(''),
    'google-api-key': ['AI', 'za', filler('g', 35)].join(''),
    'webhook-secret': ['wh', 'sec_', filler('wh', 32)].join(''),
    'gitlab-token': ['gl', 'pat-', filler('gl', 20)].join(''),
    'cloudflare-token': ['cf', 'ut_', filler('cf', 40)].join(''),
    'cookie-header': `Cookie: session=${filler('ck', 24)}; theme=dark`,
    'cookie-value': `curl -b "session=${filler('cv', 24)}"`,
    'url-signature': `https://x.blob.core.windows.net/a.zip?se=2026&sig=${filler('sig', 40)}&sp=r`,
    'npm-token': ['np', 'm_', filler('n', 36)].join(''),
    'bearer-token': `Bearer ${SECRETS.BEARER}`,
    assignment: `DB_PASSWORD=${filler('db', 12)}`,
    'multiline-assignment': `password="${filler('m1', 12)}\n${filler('m2', 12)}"`,
    'app-token': ['sg', 'o_', filler('app', 43)].join(''),
    'encoded-assignment': `password%3D${filler('en', 12)}`,
    'flag-value': `--password 1${filler('fl', 12)}`,
    'authorization-value': `Authorization: ApiKey 1${filler('av', 12)}\n`,
  };
  for (const [kind, sample] of Object.entries(extra)) assert.deepEqual(redactString(`value ${sample} end`).redactions, { [kind]: 1 }, kind);
  const covered = new Set([...Object.keys(extra), ...Object.keys(prepareJsonl(parseJsonl(fill(fixture('secrets.template.jsonl')))).redactions)]);
  for (const kind of kinds) assert.ok(covered.has(kind), `no positive case for ${kind}`);
});

test('known shapes are caught beside an underscore, without an END line, and under plural names', () => {
  const pem = (n) => ['-----BEGIN ', 'PRIVATE KEY-----\n', SECRETS.PEM_BODY, '\n', 'log line '.repeat(n)].join('');
  for (const [text, secret, kind] of [
    [`PREFIX_${SECRETS.GITHUB}_suffix`, SECRETS.GITHUB, 'github-token'],
    [`key_${SECRETS.AWS}_1`, SECRETS.AWS, 'aws-access-key'],
    [['xo', 'xb-', '1234567890-', SECRETS.OPAQUE, '_x'].join(''), SECRETS.OPAQUE, 'slack-token'],
    [['x_', 'sk', '_live_', SECRETS.OPAQUE].join(''), SECRETS.OPAQUE, 'stripe-key'],
    [['x_', 'np', 'm_', SECRETS.BEARER.slice(0, 36)].join(''), SECRETS.BEARER.slice(0, 36), 'npm-token'],
    [['x_', 'AI', 'za', SECRETS.BEARER.slice(0, 35)].join(''), SECRETS.BEARER.slice(0, 35), 'google-api-key'],
    [`x_${SECRETS.ANTHROPIC}`, SECRETS.ANTHROPIC, 'api-key'],
    // A token that wraps a JWT behind an underscore.
    [['gh', 's_123456_', SECRETS.JWT].join(''), SECRETS.JWT, 'jwt'],
    [pem(4000), SECRETS.PEM_BODY, 'private-key'],
    [pem(1), SECRETS.PEM_BODY, 'private-key'],
    [`sent Bearer ${SECRETS.BEARER} to it`, SECRETS.BEARER, 'bearer-token'],
  ]) {
    const r = redactString(text);
    assert.ok(!r.text.includes(secret), kind);
    assert.equal(r.redactions[kind], 1, kind);
    assert.equal(redactString(r.text).text, r.text, `${kind}: redacting again changes nothing`);
  }
  for (const key of ['passwords', 'apiKeys', 'private_keys']) assert.equal(redactValue({ [key]: ['hunter22'] }).value[key], MARK('sensitive-field'), key);
  // Words, not secrets.
  for (const text of ['the bearer authentication-scheme-is-not-supported', 'task-queue-dispatcher-runs-in-order', 'a Bearer token is needed', 'icon@home'])
    assert.equal(redactString(text).text, text);
  assert.equal(isSensitiveKey('tokens'), false, 'a count, in usage records');
});

test('a credential right after a written-out escape is caught: a line break, a percent code or a colour code', () => {
  const v = SECRETS.BEARER;
  const cases = [
    [SECRETS.GITHUB, 'github-token'],
    [SECRETS.AWS, 'aws-access-key'],
    [['xo', 'xb-', v].join(''), 'slack-token'],
    [SECRETS.ANTHROPIC, 'api-key'],
    [['sk', '_live_', v].join(''), 'stripe-key'],
    [['wh', 'sec_', v].join(''), 'webhook-secret'],
    [['gl', 'pat-', v].join(''), 'gitlab-token'],
    [['cf', 'ut_', v, '1'].join(''), 'cloudflare-token'],
    [['AI', 'za', v.slice(0, 35)].join(''), 'google-api-key'],
    [['np', 'm_', v.slice(0, 36)].join(''), 'npm-token'],
    [['sg', 't_', v].join(''), 'app-token'],
    [['sg', 'r_', v].join(''), 'app-token'],
    [SECRETS.JWT, 'jwt'],
    [`Cookie: session=${v}`, 'cookie-header'],
    [`Authorization: Basic ${v}`, 'authorization-header'],
    [`Authorization: ${v}1`, 'authorization-value'],
    [`Bearer ${v}1`, 'bearer-token'],
    [`--password ${v}1`, 'flag-value'],
    [`-u bob:${v}`, 'flag-value'],
    [`password=${v}`, 'assignment'],
    [`signing_key=${v}`, 'assignment'],
    [`encryption_key=${v}`, 'assignment'],
    [`--signing-key ${v}1`, 'flag-value'],
    [`--encryption-key ${v}1`, 'flag-value'],
    [`pass=${v}1`, 'encoded-assignment'],
    [`auth=${v}1`, 'encoded-assignment'],
    [`session_id=${v}1`, 'encoded-assignment'],
    [`passphrase=${v}1`, 'encoded-assignment'],
  ];
  const escapes = ['\\n', '\\\\n', '\\t', '\\r\\n', '\\u000a', '\\u001b[31m', '\\x1b[1;31m', '\\033[0m', '\\e[K', '\u001b[31m', '[31m', '%20', '%3D', '%0A', '%2520', '%5Cn', '%255Cn', '%1B%5B31m', '[K', '[m', '\\x1b[38:5:196m', '[38:5:196m', '\\x1b[38:5:4H'];
  for (const escape of escapes) {
    for (const [credential, kind] of cases) {
      const secret = credential.split(/[ =:]/).at(-1);
      const r = redactString(`x${escape}${credential} end`);
      const label = `${kind} after ${JSON.stringify(escape)}`;
      assert.ok(!r.text.includes(secret.slice(0, 16)), label);
      assert.equal(r.redactions[kind], 1, label);
      assert.deepEqual(redactString(r.text), { text: r.text, redactions: {} }, `${label}: a second pass finds nothing`);
      assert.throws(() => assertNoSecrets({ note: `x${escape}${credential}` }), { code: 'secret-residue' }, label);
    }
  }
  for (const text of [`Bearer%20${v}1`, `Bearer\\n${v}1`, `Bearer\\\\n${v}1`, `Bearer%5Cn${v}1`, `Bearer+${v}1`, `Authorization%3A%20Bearer%20${v}1`]) assert.deepEqual(redactString(text).redactions, { 'bearer-token': 1 }, text.slice(0, 24));
  // Ordinary words after the same characters stay.
  for (const text of ['C:\\new\\task-queue-dispatcher-runs-in-order', '[ask-the-question-about-the-whole-scene]', '100%25 of the desk-lamp-fixtures-are-in-order', 'x\\nBearer authentication-scheme-is-not-supported', 'x\\nthe cookie: none'])
    assert.deepEqual(redactString(text), { text, redactions: {} });
});

test('a full disk is an error, not a shorter file', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'redact-full-'));
  try {
    const path = join(dir, 'out.jsonl');
    const code = `process.on('SIGXFSZ', () => {});
      const { writeRedactedJsonl } = await import(process.env.MODULE);
      const at = process.env.AT;
      writeRedactedJsonl(at, [{ a: 'kept' }]);
      try { writeRedactedJsonl(at, Array.from({ length: 4000 }, () => ({ a: 'x'.repeat(200) }))); console.log('no error'); } catch (e) { console.log(e.code); }`;
    const r = spawnSync('sh', ['-c', 'ulimit -f 128; exec "$NODE" --input-type=module -'], { encoding: 'utf8', input: code, env: { NODE: process.execPath, MODULE: new URL('./redact.mjs', import.meta.url).href, AT: path } });
    assert.equal(r.stdout, 'EFBIG\n', r.stderr);
    assert.equal(readFileSync(path, 'utf8'), '{"a":"kept"}\n');
    assert.deepEqual(readdirSync(dir), ['out.jsonl'], 'no partial file');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('worst-case strings at the 256 KiB string limit are scanned in linear time', () => {
  const n = 256 * 1024;
  const inputs = [
    'a'.repeat(n - 1) + '@',
    'a@'.repeat(n / 2),
    'password='.repeat(Math.floor(n / 9)),
    'bearer '.repeat(Math.floor(n / 7)),
    `bearer ${'a'.repeat(n - 7)}`,
    ['-----BEGIN ', 'PRIVATE KEY-----'].join('').repeat(Math.floor(n / 27)),
    '-----BEGIN RSA PRIVATE KEY-----' + 'A'.repeat(n - 40),
    'eyJ' + 'a'.repeat(n - 10) + '.',
    'https://' + 'u:'.repeat((n - 8) / 2),
    'x'.repeat(n),
    'cookie:'.repeat(Math.floor(n / 7)),
    `cookie:${' a'.repeat((n - 8) / 2)}`,
    'cookie: [REDACTED:'.repeat(Math.floor(n / 18)),
    'cookie:a;'.repeat(Math.floor(n / 9)),
    'cookie = a '.repeat(Math.floor(n / 11)),
    `cookie=${'a        '.repeat((n - 8) / 9)}`,
    '-b '.repeat(Math.floor(n / 3)),
    `curl${' -b a'.repeat((n - 4) / 5)}`,
    `x${' -b a=1'.repeat((n - 1) / 7)}`,
    'curl '.repeat(Math.floor(n / 5)),
    ...['-bbbbbbbb ', '-b "a=b" ', 'curl -b a=1\n', '-b \\\n'].map((s) => s.repeat(Math.floor(n / s.length))),
    `token=${'a,'.repeat((n - 6) / 2)}`,
    'token=a&'.repeat(Math.floor(n / 8)),
    'token="'.repeat(Math.floor(n / 7)),
    '?sig='.repeat(Math.floor(n / 5)),
    '&signature=aaaaaaa'.repeat(Math.floor(n / 18)),
    ...['a://b:c', 'a://', 'eyJ.', 'a.', '%25', 'password="\n', 'password: |\n a\n', 'password%22', 'password=\`', '--password ', '-u a:', 'authorization: a', 'pass=', 'a_', '\\\\', 'Cookie: a=b;\n ', '\\n', '\\u001b[', '[1;', '[31m', '%2525', '%255C', '%1B%5B', '\\nauthorization:' + '\\'.repeat(16), '\\n--password '].map((s) => s.repeat(Math.floor(n / s.length))),
  ];
  // Processor time: other programs on a busy machine do not count.
  const time = (s) => {
    const started = process.cpuUsage();
    redactString(s);
    const { user, system } = process.cpuUsage(started);
    return (user + system) / 1000;
  };
  for (const s of inputs) {
    const ms = time(s);
    if (ms < 1000) continue;
    // A slow machine is over a second too. There, the time itself must be
    // linear: a quarter of the text takes a quarter of the time, where a
    // quadratic scan takes a sixteenth.
    const quarter = s.slice(0, s.length / 4);
    const full = Math.min(ms, time(s), time(s));
    const part = Math.min(time(quarter), time(quarter), time(quarter));
    assert.ok(full < 8 * part, `${full.toFixed(0)} ms for ${s.slice(0, 12)}…, ${part.toFixed(0)} ms for a quarter of it`);
  }
});

test('writeRedactedJsonl writes only redacted text, atomically, mode 0600, and writes nothing when the check fails', () => {
  const dir = mkdtempSync(join(tmpdir(), 'int07-'));
  try {
    const path = join(dir, 'events.jsonl');
    const records = parseJsonl(fill(fixture('secrets.template.jsonl')));
    const { bytes, redactions } = writeRedactedJsonl(path, records);
    const written = readFileSync(path, 'utf8');
    assert.equal(written, fixture('secrets.expected.jsonl'));
    assert.equal(bytes, Buffer.byteLength(written));
    assert.equal(redactions['github-token'], 2);
    if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.deepEqual(readdirSync(dir), ['events.jsonl']);

    const refused = join(dir, 'refused.jsonl');
    assert.throws(() => writeRedactedJsonl(refused, [{ ok: 1 }, 'not an object']), TypeError);
    assert.throws(() => writeRedactedJsonl(refused, [{ a: '\u001b[2K' }]), (e) => e.code === 'control-character');
    assert.ok(!existsSync(refused));
    assert.deepEqual(readdirSync(dir), ['events.jsonl']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a value that only starts with a mark is not treated as redacted (marker-prefix bypass)', () => {
  const pw = filler('bypass', 14);
  const inputs = [
    { password: `[REDACTED:sensitive-field]${pw}` },
    { env: `PASSWORD=[REDACTED:assignment]${pw}` },
    { url: `https://[REDACTED:x]u:${pw}@host.example.test/` },
    { header: `Authorization: Bearer [REDACTED:x]${pw}` },
  ];
  for (const input of inputs) {
    assert.throws(() => assertNoSecrets(input), (e) => e.code === 'secret-residue' && !e.message.includes(pw), JSON.stringify(Object.keys(input)));
    const { text } = prepareJsonl([input]);
    assert.ok(!text.includes(pw), text);
  }
  // A whole mark followed by a delimiter is already redacted and is left as it is.
  assert.equal(prepareJsonl([{ env: 'PASSWORD=[REDACTED:assignment] next' }]).text, '{"env":"PASSWORD=[REDACTED:assignment] next"}\n');
});

test('a test result named "pass" is kept only while it is true or false', () => {
  const report = { cases: [{ name: 'ifc', pass: true }, { name: 'dxf', pass: false }] };
  assert.deepEqual(redactValue(report), { value: report, redactions: {} });
  assert.doesNotThrow(() => assertNoSecrets(report));
  for (const [key, value] of [['pass', 'true'], ['pass', 98765432], ['pass', [true]], ['pass', { ok: true }], ['Pass', true], ['userPass', true], ['password', true], ['token', false]]) {
    assert.deepEqual(redactValue({ [key]: value }).value, { [key]: '[REDACTED:sensitive-field]' }, `${key}: ${JSON.stringify(value)}`);
    assert.throws(() => assertNoSecrets({ [key]: value }), { code: 'secret-residue' });
  }
});
