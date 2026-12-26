// Whether one real model may run in one local runtime on this machine (SCENO-INT-34, #614).
//
// An admission names exactly what was approved: the weights and the runtime program by SHA-256, the licence and who
// read it, the endpoint, the machine, the context size, the purpose and an end date. It is a request until its
// digest is approved through the owner's own channel (`isApproved`), as for a permission in team.mjs. The document
// alone establishes no trust, and nothing here signs, downloads or starts anything.
//
// The only purpose is `qualification`: measuring the model. Agent sessions still refuse every real model.
// Contract: docs/intelligence/model-admission.md.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { checkInstalled, endpointProblem, fitBudget, memoryEstimate, validateRegistry } from './local-runtime.mjs';
import { recordDigest } from './schemas.mjs';
import { samePerson } from './sealed-eval.mjs';

export const SCHEMA = 'sceno.intelligence.model-admission/v1';
export const PURPOSES = Object.freeze(['qualification']);
export const MAX_DAYS = 90;
const HEX64 = /^[0-9a-f]{64}$/;
const LIBRARY = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const REPOSITORY = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
const closed = (value, keys) => Boolean(value) && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const time = (value) => (typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value ? Date.parse(value) : null);
const text = (value, pattern) => typeof value === 'string' && pattern.test(value);

/** What is wrong with the document itself. */
export function validateAdmission(a) {
  if (!closed(a, ['schema', 'repository', 'model', 'license', 'runtime', 'machine', 'purpose', 'requestedBy', 'approver', 'approvedAt', 'expiresAt'])) return ['admission: fields are not exactly the admission/v1 fields'];
  const out = [];
  if (a.schema !== SCHEMA || !text(a.repository, REPOSITORY)) out.push('admission: schema or repository');
  if (!closed(a.model, ['id', 'sha256']) || !text(a.model.id, ID) || !text(a.model.sha256, HEX64)) out.push('admission: model needs an id and the SHA-256 of its weights');
  if (!closed(a.license, ['spdx', 'textSha256', 'reviewedBy']) || !text(a.license.spdx, /^[A-Za-z0-9.+-]{1,64}$/) || !text(a.license.textSha256, HEX64) || !text(a.license.reviewedBy, ID)) out.push('admission: license needs an SPDX id, the SHA-256 of its text and who read it');
  const r = a.runtime;
  if (!closed(r, ['name', 'version', 'sha256', 'libraries', 'endpoint']) || !text(r.name, ID) || !text(r.version, ID) || !text(r.sha256, HEX64) || typeof r.endpoint !== 'string' || r.endpoint.startsWith('inproc:') || endpointProblem(r.endpoint)) out.push('admission: runtime needs a name, version, the SHA-256 of its program and a loopback endpoint');
  // A normal build keeps nearly all its code in libraries next to a small program.
  else if (!r.libraries || typeof r.libraries !== 'object' || Array.isArray(r.libraries) || Object.keys(r.libraries).length > 64 || !Object.entries(r.libraries).every(([name, sha256]) => LIBRARY.test(name) && name !== 'runtime' && text(sha256, HEX64))) out.push('admission: runtime libraries are the names and SHA-256 of the files next to the program that it loads');
  const m = a.machine;
  if (!closed(m, ['fingerprint', 'device', 'context']) || !text(m.fingerprint, HEX64) || !text(m.device, /^(?:cpu|gpu:\d{1,2})$/) || !Number.isSafeInteger(m.context) || m.context < 1) out.push('admission: machine needs its fingerprint, a device and a context size');
  if (!PURPOSES.includes(a.purpose)) out.push('admission: the only purpose is qualification');
  if (![a.requestedBy, a.approver].every((name) => text(name, ID))) out.push('admission: requestedBy and approver');
  else if (samePerson(a.requestedBy, a.approver)) out.push('admission: whoever asked cannot approve');
  const from = time(a.approvedAt);
  const to = time(a.expiresAt);
  if (from === null || to === null || to <= from || to - from > MAX_DAYS * 86_400_000) out.push(`admission: it must end within ${MAX_DAYS} days of its approval`);
  return out;
}

/** SHA-256 of a regular file, or null when it is missing, a link or not a file. */
export async function fileDigest(path) {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!(await handle.stat()).isFile()) return null;
    const hash = createHash('sha256');
    for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk);
    return hash.digest('hex');
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

/**
 * Reads the files once, then returns `{ blockers(), admitted(model, info) }`. Both answer again on every call, so an
 * approval taken back, an expiry or the kill switch counts at once.
 *   admission, licenseText   the document, and the licence text it names
 *   registry, weightsRoot    the closed registry and the directory with the weights
 *   runtimePath              the runtime's program on disk
 *   hardware                 discoverHardware() on this machine
 *   isApproved               (digest) => boolean, from the owner's own channel
 *   killSwitch               () => true while engaged
 */
export async function modelAdmission({ admission, licenseText, registry, weightsRoot, runtimePath, hardware, repository, isApproved = () => false, killSwitch = () => true, now = Date.now }) {
  const invalid = [...(admission ? validateAdmission(admission) : ['admission: none was supplied']), ...validateRegistry(registry)];
  const fixed = [...invalid];
  const entry = invalid.length ? null : registry.models.find((m) => m.id === admission.model.id && m.weights.sha256 === admission.model.sha256);
  if (!invalid.length) {
    const { license, runtime, machine } = admission;
    if (admission.repository !== repository) fixed.push('admission: it is for another repository');
    if (!entry) fixed.push('model: the id and weights are not a registry entry');
    else {
      if (entry.format === 'fixture') fixed.push('model: the fixture needs no admission');
      if (entry.license.spdx !== license.spdx || entry.license.reviewedBy !== license.reviewedBy) fixed.push('license: the registry names another licence or reviewer');
      const [installed] = await checkInstalled({ ...registry, models: [entry] }, weightsRoot);
      if (installed.state !== 'installed') fixed.push(`weights: ${installed.state}`);
      if (machine.context > entry.architecture.contextMax) fixed.push('memory: the context is larger than the model supports');
      else {
        const { layers, kvHeads, headDim } = entry.architecture;
        const fit = fitBudget(memoryEstimate({ parameters: entry.parameters, quantization: entry.quantization, layers, kvHeads, headDim, context: machine.context, fileBytes: entry.weights.bytes }), hardware, { device: machine.device });
        if (!fit.fits) fixed.push(`memory: ${fit.reason}`);
      }
    }
    if (createHash('sha256').update(licenseText ?? '').digest('hex') !== license.textSha256) fixed.push('license: this is not the text that was read');
    if (await fileDigest(runtimePath) !== runtime.sha256) fixed.push('runtime: the program is missing or is not the approved one');
    for (const [name, sha256] of Object.entries(runtime.libraries)) if (await fileDigest(join(dirname(runtimePath), name)) !== sha256) fixed.push(`runtime: ${name} is missing or is not the approved one`);
    if (hardware.fingerprint !== machine.fingerprint) fixed.push('machine: the admission is for other hardware');
  }
  const digest = admission ? recordDigest(admission) : null;
  const blockers = () => {
    const out = [...fixed];
    if (!invalid.length) {
      const at = now();
      if (!(at >= Date.parse(admission.approvedAt))) out.push('admission: its approval date is in the future');
      if (!(at < Date.parse(admission.expiresAt))) out.push('admission: it has expired');
      let approved = false;
      try { approved = isApproved(digest) === true; } catch { /* an approval that cannot be read is none */ }
      if (!approved) out.push('approval: the owner has not approved this exact admission');
    }
    let stopped = true;
    try { stopped = killSwitch() !== false; } catch { /* a switch that cannot be read counts as engaged */ }
    if (stopped) out.push('kill switch: engaged, or not readable');
    return out;
  };
  return {
    digest, blockers,
    admitted(model, info) {
      const out = blockers();
      if (out.length) return out;
      const { runtime } = admission;
      if (model.id !== entry.id || model.weights.sha256 !== entry.weights.sha256) out.push('model: not the admitted one');
      if (info.name !== runtime.name || info.version !== runtime.version || info.endpoint !== runtime.endpoint) out.push('runtime: not the admitted name, version or endpoint');
      return out;
    },
  };
}
