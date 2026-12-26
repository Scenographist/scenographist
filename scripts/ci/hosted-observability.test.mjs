/**
 * #450: logs, metrics and alerts stay in our own R2 and D1. No code, workflow
 * or package may send them to a hosted observability service. To judge a new
 * service, add its host and package names here; do not add an exception.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../../', import.meta.url);
const HOSTS = ['sentry.io', 'datadoghq.com', 'datadoghq.eu', 'newrelic.com', 'nr-data.net', 'honeycomb.io', 'grafana.net', 'logtail.com', 'betterstack.com', 'axiom.co', 'logz.io', 'loggly.com', 'papertrailapp.com',
  'splunkcloud.com', 'sumologic.com', 'dynatrace.com', 'elastic-cloud.com', 'bugsnag.com', 'rollbar.com', 'logrocket.com', 'logrocket.io', 'posthog.com', 'fullstory.com', 'highlight.io', 'lightstep.com', 'pagerduty.com', 'opsgenie.com'];
const PACKAGES = /^(?:@sentry\/|@datadog\/|dd-trace$|newrelic$|@newrelic\/|@honeycombio\/|@grafana\/|@logtail\/|@axiomhq\/|@splunk\/|@dynatrace\/|@elastic\/apm|elastic-apm-node$|@bugsnag\/|rollbar$|logrocket$|posthog-|@fullstory\/|@highlight-run\/|lightstep-tracer$|@pagerduty\/)/;
const host = new RegExp(`(?:^|[^\\w-])(?:[\\w-]+\\.)*(?:${HOSTS.map(h => h.replaceAll('.', '\\.')).join('|')})(?![\\w-]|\\.\\w)`, 'i');
export const hostFindings = (source) => source.split('\n').flatMap((line, i) => (host.test(line) ? [i + 1] : []));
export const packageFindings = (lock) => Object.keys(lock.packages).map((path) => path.split('node_modules/').at(-1)).filter((name) => PACKAGES.test(name));

test('no hosted observability host in Worker, client, node, script or workflow code', () => {
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', 'worker', 'client', 'native', 'shared', 'scripts', '.github', 'wrangler.toml', 'intelligence-worker'], { cwd: root, encoding: 'utf8' })
    .split('\n').filter((f) => /\.(?:[cm]?[jt]sx?|py|sh|ya?ml|toml|json|html)$/.test(f) && f !== 'scripts/ci/hosted-observability.test.mjs');
  assert.ok(files.length > 600, 'the scan reads the repository');
  assert.deepEqual(files.flatMap((f) => hostFindings(readFileSync(new URL(f, root), 'utf8')).map((line) => `${f}:${line}`)), []);
});

test('no hosted observability package in the lockfile', () => {
  assert.deepEqual(packageFindings(JSON.parse(readFileSync(new URL('package-lock.json', root), 'utf8'))), []);
});

test('the check finds a host and a package, and nothing that only looks like one', () => {
  for (const line of ["fetch('https://o1.ingest.sentry.io/api')", 'url = "https://http-intake.logs.datadoghq.com"', 'https://api.honeycomb.io/1/events', 'host: logs-prod.grafana.net'])
    assert.deepEqual(hostFindings(`ok\n${line}`), [2], line);
  for (const line of ['https://notsentry.io', 'https://sentry.io.example.test', 'const sentry = 1', 'https://mydatadoghq.com']) assert.deepEqual(hostFindings(line), [], line);
  assert.deepEqual(packageFindings({ packages: { '': {}, 'node_modules/@sentry/browser': {}, 'node_modules/a/node_modules/dd-trace': {}, 'node_modules/sentry-like': {}, 'node_modules/rollbar': {} } }), ['@sentry/browser', 'dd-trace', 'rollbar']);
});
