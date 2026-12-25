// SCENO-INT-14 (#594): closed check of a GPU and visual receipt.
//
// Recomputes the device class from the reported names, each metric's pass,
// the comparison status and every claim. Refuses unknown or missing fields, a
// threshold other than the pinned one, a GPU claim from a CPU or software run,
// any claim from a fixture, an observed record without provenance, a metric
// outside its possible range, a missing kernel, mismatched take digests and a
// missing not-run area. A device name and provenance text are self-reports, so
// at most they give physicalDeviceReported; physicalDeviceEvidence stays false
// until something attests the device. This check never sees the images:
// verify.ts recomputes the metrics from their bytes. releaseAuthorized is always false: a receipt never authorises release.
import { classifyDevice, DEVICE_CLASSES } from './classify.mjs';
import { METRICS, REQUIRED_NOT_RUN, VISUAL_TOLERANCES } from './tolerances.mjs';

export const SCHEMA = 'scenographist.gpu-visual/2';
export const KERNEL_IDS = ['world-to-view', 'near-clip', 'perspective-project', 'coverage', 'depth-test', 'perspective-correct-interpolation', 'texture-nearest', 'lambert-point-lights', 'proxy-hatch', 'sample-accumulate', 'id-pass', 'display-encode'];
const HEX64 = /^[0-9a-f]{64}$/;
const HEX40 = /^[0-9a-f]{40}$/;
const ZONED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
/** A real calendar date and clock time with a zone. Date.parse alone turns 30 February into 2 March. */
export function realTimestamp(s) {
  if (typeof s !== 'string' || !ZONED.test(s)) return false;
  const [Y, M, D, h, m, sec] = s.match(/\d+/g).map(Number);
  const t = new Date(Date.UTC(Y, M - 1, D, h, m, sec));
  const zone = s.match(/[+-](\d{2}):(\d{2})$/);
  return Y >= 2000 && t.getUTCFullYear() === Y && t.getUTCMonth() === M - 1 && t.getUTCDate() === D && t.getUTCHours() === h && t.getUTCMinutes() === m && t.getUTCSeconds() === sec &&
    (!zone || (Number(zone[1]) <= 14 && Number(zone[2]) <= 59));
}
const TOP = ['schema', 'domain', 'revision', 'dirtyFiles', 'checker', 'observation', 'provenance', 'execution', 'device', 'workload', 'comparison', 'claims', 'releaseAuthorized', 'notRun'];

const exactKeys = (obj, keys, where, problems) => {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return problems.push({ code: 'not-object', where }), false;
  for (const k of Object.keys(obj)) if (!keys.includes(k)) problems.push({ code: 'unknown-field', where: `${where}.${k}` });
  for (const k of keys) if (!(k in obj)) problems.push({ code: 'missing-field', where: `${where}.${k}` });
  return true;
};
const str = (v) => typeof v === 'string' && v.length > 0;

/** The claims that follow from the record. Nothing else may be claimed. */
export function claimsOf({ execution, deviceClass, observation, comparisonStatus }) {
  // A fixture is a rehearsal of the record: its comparison status stands, but it is not evidence of anything.
  const observed = observation === 'observed';
  const gpuExecution = observed && execution?.executed === 'gpu' && execution?.label === 'gpu' && execution?.fallback === false;
  const visualParity = observed && comparisonStatus === 'accepted';
  return {
    gpuExecution,
    visualParity,
    softwareDeviceEvidence: gpuExecution && deviceClass === 'software' && visualParity,
    physicalDeviceReported: gpuExecution && deviceClass === 'physical' && visualParity,
    physicalDeviceEvidence: false,
  };
}

/**
 * Largest value each metric can take. The mask metric divides by the reference
 * foreground, so it can exceed 1 when the candidate covers far more than the
 * reference; it can never exceed the pixel count.
 */
export const metricMax = (name, pixels) => ({ 'silhouette-iou': 1, 'mask-disagreement-outside-edge-band': pixels, 'interior-material-mean-abs-levels': 255 })[name];

export function metricPass(m) {
  return typeof m.value === 'number' && Number.isFinite(m.value) && (m.comparator === '>=' ? m.value >= m.tolerance : m.value <= m.tolerance);
}

export function validateGpuVisualReceipt(doc) {
  const problems = [];
  const p = (code, where) => problems.push({ code, where });
  if (!exactKeys(doc, TOP, 'receipt', problems)) return problems;
  if (doc.schema !== SCHEMA) p('schema', 'schema');
  if (doc.domain !== 'gpu-visual') p('domain', 'domain');
  if (doc.revision !== null && !HEX40.test(doc.revision)) p('bad-revision', 'revision');
  if (!Array.isArray(doc.dirtyFiles) || doc.dirtyFiles.some((f) => typeof f !== 'string')) p('bad-dirty-files', 'dirtyFiles');
  if (!Array.isArray(doc.checker) || !doc.checker.length) p('empty-digests', 'checker');
  else doc.checker.forEach((d, i) => {
    if (exactKeys(d, ['path', 'sha256'], `checker[${i}]`, problems)) {
      if (!str(d.path) || d.path.startsWith('/') || d.path.includes('..')) p('bad-path', `checker[${i}]`);
      if (!HEX64.test(d.sha256)) p('bad-digest', `checker[${i}]`);
    }
  });

  if (!['fixture', 'observed'].includes(doc.observation)) p('observation', 'observation');
  if (doc.observation === 'fixture' && doc.provenance !== null) p('fixture-with-provenance', 'provenance');
  if (doc.observation === 'observed') {
    if (exactKeys(doc.provenance, ['runner', 'runId', 'collectedAt', 'collector', 'authorisedBy'], 'provenance', problems)) {
      for (const k of ['runner', 'runId', 'collector', 'authorisedBy']) if (!str(doc.provenance[k])) p('provenance-incomplete', `provenance.${k}`);
      if (!realTimestamp(doc.provenance.collectedAt)) p('provenance-incomplete', 'provenance.collectedAt');
    }
  }

  const e = doc.execution;
  if (exactKeys(e, ['requested', 'executed', 'label', 'fallback', 'renderer', 'reason'], 'execution', problems)) {
    if (!['gpu', 'cpu'].includes(e.requested)) p('execution', 'execution.requested');
    if (!['gpu', 'cpu-reference'].includes(e.executed)) p('execution', 'execution.executed');
    if (e.executed === 'cpu-reference' && e.label !== 'cpu') p('cpu-labelled-gpu', 'execution.label');
    if (e.executed === 'gpu' && !str(e.renderer)) p('gpu-without-renderer', 'execution.renderer');
    if (typeof e.fallback !== 'boolean') p('execution', 'execution.fallback');
    if (e.requested === 'gpu' && e.executed === 'cpu-reference' && !e.fallback) p('execution', 'execution.fallback');
    if (e.executed === 'gpu' && e.label !== 'gpu') p('execution', 'execution.label');
    if (e.fallback && (e.requested !== 'gpu' || e.executed !== 'cpu-reference')) p('execution', 'execution.fallback');
  }
  const d = doc.device;
  if (exactKeys(d, ['adapter', 'device', 'driver', 'deviceClass', 'reasons', 'selfReported'], 'device', problems)) {
    if (!DEVICE_CLASSES.includes(d.deviceClass)) p('device-class', 'device.deviceClass');
    const derived = classifyDevice({ executed: e?.executed, adapter: d.adapter, device: d.device, driver: d.driver });
    if (d.deviceClass !== derived.deviceClass) p('device-class-mismatch', `device.deviceClass:${d.deviceClass}≠${derived.deviceClass}`);
    else if (JSON.stringify(d.reasons) !== JSON.stringify(derived.reasons)) p('device-reasons-mismatch', 'device.reasons');
    if (d.selfReported !== true) p('device-not-self-reported', 'device.selfReported');
  }

  const w = doc.workload;
  if (exactKeys(w, ['recipe', 'profile', 'width', 'height', 'frames', 'takeDigest', 'camera', 'kernels', 'outputSha256'], 'workload', problems)) {
    for (const k of ['width', 'height', 'frames']) if (!Number.isInteger(w[k]) || w[k] < 1) p('bad-workload', `workload.${k}`);
    if (!HEX64.test(w.takeDigest ?? '')) p('bad-digest', 'workload.takeDigest');
    if (!HEX64.test(w.outputSha256 ?? '')) p('bad-digest', 'workload.outputSha256');
    if (!Array.isArray(w.kernels) || KERNEL_IDS.some((k) => !w.kernels.includes(k)) || w.kernels.some((k) => !KERNEL_IDS.includes(k)))
      p('kernel-set', 'workload.kernels');
  }

  const c = doc.comparison;
  let status = null;
  if (c === null) status = 'not-run';
  else if (exactKeys(c, ['status', 'blockers', 'decoder', 'tolerances', 'referenceSha256', 'candidateSha256', 'referenceTakeDigest', 'candidateTakeDigest', 'metrics'], 'comparison', problems)) {
    const t = c.tolerances ?? {};
    for (const [k, v] of Object.entries(VISUAL_TOLERANCES)) if (t[k] !== v) p('tolerance-changed', `comparison.tolerances.${k}`);
    for (const k of Object.keys(t)) if (!(k in VISUAL_TOLERANCES)) p('unknown-field', `comparison.tolerances.${k}`);
    if (!Array.isArray(c.blockers)) p('bad-blockers', 'comparison.blockers');
    for (const k of ['referenceSha256', 'candidateSha256', 'referenceTakeDigest', 'candidateTakeDigest']) if (!HEX64.test(c[k] ?? '')) p('bad-digest', `comparison.${k}`);
    if (w && c.candidateSha256 !== w.outputSha256) p('candidate-not-workload-output', 'comparison.candidateSha256');
    if (w && (c.referenceTakeDigest !== w.takeDigest || c.candidateTakeDigest !== w.takeDigest)) p('take-digest-mismatch', 'comparison');
    const metrics = Array.isArray(c.metrics) ? c.metrics : [];
    if (c.blockers?.length) {
      if (c.status !== 'blocked') p('status-mismatch', 'comparison.status');
      if (metrics.length) p('metrics-on-blocked', 'comparison.metrics');
      status = 'blocked';
    } else {
      if (!str(c.decoder)) p('no-decoder', 'comparison.decoder');
      if (metrics.length !== METRICS.length) p('metric-set', 'comparison.metrics');
      METRICS.forEach((want, i) => {
        const m = metrics[i];
        if (!m || !exactKeys(m, ['name', 'value', 'tolerance', 'comparator', 'pass'], `comparison.metrics[${i}]`, problems)) return;
        if (m.name !== want.name || m.comparator !== want.comparator) p('metric-set', `comparison.metrics[${i}]`);
        if (m.tolerance !== want.tolerance) p('tolerance-changed', `comparison.metrics[${i}].tolerance`);
        if (typeof m.value !== 'number' || !Number.isFinite(m.value)) p('non-finite-metric', `comparison.metrics[${i}].value`);
        else if (m.value < 0 || m.value > metricMax(want.name, w?.width * w?.height)) p('metric-range', `comparison.metrics[${i}].value`);
        if (m.pass !== metricPass(m)) p('metric-pass-mismatch', `comparison.metrics[${i}]`);
      });
      status = metrics.length === METRICS.length && metrics.every((m, i) => m?.tolerance === METRICS[i].tolerance && metricPass(m)) ? 'accepted' : 'rejected';
      if (c.status !== status) p('status-mismatch', 'comparison.status');
    }
  }

  const want = claimsOf({ execution: e, deviceClass: d?.deviceClass, observation: doc.observation, comparisonStatus: status });
  if (exactKeys(doc.claims, Object.keys(want), 'claims', problems))
    for (const [k, v] of Object.entries(want)) if (doc.claims[k] !== v) p('claim-mismatch', `claims.${k}`);
  if (doc.releaseAuthorized !== false) p('release-authorised', 'releaseAuthorized');

  const areas = Array.isArray(doc.notRun) ? doc.notRun : (p('bad-not-run', 'notRun'), []);
  areas.forEach((n, i) => {
    if (exactKeys(n, ['area', 'reason'], `notRun[${i}]`, problems) && (!str(n.reason) || n.reason.length < 10)) p('not-run-without-reason', `notRun[${i}]`);
  });
  const required = [...REQUIRED_NOT_RUN];
  if (status === 'not-run') required.push('visual-comparison');
  for (const area of required)
    if (!areas.some((n) => n?.area === area)) p('missing-not-run', area);
  return problems;
}
