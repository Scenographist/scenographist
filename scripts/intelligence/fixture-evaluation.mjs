/** Executed mock-only comparison for sealed evaluation (#609, #614). */
import { execFileSync } from 'node:child_process';
import { checkInstalled, fitBudget, memoryEstimate, runPlan, RuntimeRefused, validateRegistry } from './local-runtime.mjs';
import { ARMS, compare, contamination, digest, samePerson, score, validateCorpus, validateOracle, validatePlan, validateSuite } from './sealed-eval.mjs';

const SCHEMA = 'sceno.intelligence.fixture-evaluation/v1';
const MAX_PROMPT_CONTEXT = 4_096;
const MAX_ASSIST_DOCUMENT = 512;
const TRUSTED_TOOL = 'sum-integers';

function pinCommit(root, sha) {
  if (!/^[0-9a-f]{40}$/.test(sha ?? '')) throw new RuntimeRefused(['expected a full starting commit']);
  try {
    const type = execFileSync('git', ['-C', root, '-c', 'protocol.allow=never', 'cat-file', '-t', sha], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5_000,
      env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent', LANG: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
    }).trim();
    if (type !== 'commit') throw new Error('not a commit');
  } catch {
    throw new RuntimeRefused(['starting commit is unavailable in the offline repository']);
  }
}

const tokens = (text) => text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
function retrieval(corpus) {
  const docs = corpus.docs.map((doc) => ({ ...doc, terms: new Set(tokens(doc.text)) }));
  return ({ prompt }) => {
    const terms = new Set(tokens(prompt));
    const ranked = docs.map((doc) => ({ doc, score: [...terms].filter((term) => doc.terms.has(term)).length }));
    ranked.sort((a, b) => b.score - a.score || (a.doc.id < b.doc.id ? -1 : 1));
    const chosen = ranked[0];
    return { public: { retrieved: chosen?.score ? [{ id: chosen.doc.id, text: chosen.doc.text.slice(0, MAX_ASSIST_DOCUMENT) }] : [] } };
  };
}

/** The only tool accepted by the mock arm is a bounded in-process calculation. */
function toolContext(limit) {
  let calls = 0;
  let closed = false;
  const useTool = (name, args) => {
    if (closed || ++calls > limit) throw new RuntimeRefused(['fixture tool budget exceeded']);
    if (name !== TRUSTED_TOOL || !Array.isArray(args) || args.length < 2 || args.length > 8 ||
      !args.every((number) => Number.isSafeInteger(number) && Math.abs(number) <= 1_000_000))
      throw new RuntimeRefused(['fixture tool denied']);
    return args.reduce((left, right) => left + right, 0);
  };
  return { public: { useTool }, toolCalls: () => { closed = true; return calls; } };
}

function checkPublic(suite, plan, corpus) {
  const problems = [...validateSuite(suite), ...validatePlan(plan), ...validateCorpus(corpus)];
  if (problems.length) throw new RuntimeRefused(problems);
  if (suite.tasks.length > 128 || corpus.docs.length > 256 ||
    corpus.docs.reduce((n, doc) => n + Buffer.byteLength(doc.text), 0) > 1024 * 1024)
    throw new RuntimeRefused(['public fixture exceeds execution limits']);
  if (plan.arms.length !== ARMS.length || ARMS.some((arm) => !plan.arms.includes(arm)) ||
    digest(suite) !== plan.suiteDigest || suite.startSha !== plan.startSha) throw new RuntimeRefused(['experiment needs all three arms at the same pin']);
}

function experimentPins({ suite, plan, corpus, hardware, registry }) {
  return {
    suiteDigest: digest(suite), planDigest: digest(plan), corpusDigest: digest(corpus),
    hardwareFingerprint: hardware.fingerprint, registryDigest: digest(registry), toolPolicy: TRUSTED_TOOL,
  };
}

/** The private evaluator checks visible inputs before the mock runner can see them. */
export function sealFixtureInputs({ suite, plan, corpus, oracle, scorer }) {
  checkPublic(suite, plan, corpus);
  if (validateOracle(oracle, suite).length || typeof scorer !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(scorer))
    throw new RuntimeRefused(['invalid private evaluator']);
  const scan = contamination(suite, oracle, corpus);
  const body = {
    schema: SCHEMA, kind: 'fixture-input-seal', publicDigest: digest({ suite, plan, corpus }), scorer,
    eligible: scan.leaks.length === 0 && scan.canary.length === 0 && scan.unchecked.length === 0,
  };
  return { ...body, digest: digest(body) };
}

function validInputSeal(seal, expectedDigest, suite, plan, corpus, runner) {
  if (!seal || seal.kind !== 'fixture-input-seal' || seal.schema !== SCHEMA || seal.eligible !== true ||
    !/^[a-z0-9][a-z0-9._:-]{0,127}$/i.test(seal.scorer ?? '') || samePerson(seal.scorer, runner) ||
    seal.publicDigest !== digest({ suite, plan, corpus })) return false;
  const { digest: declaredDigest, ...body } = seal;
  return declaredDigest === expectedDigest && digest(body) === expectedDigest;
}

/** Execute with vetted, caller-provided mock adapters. No oracle enters this interface. */
export async function runFixtureEvaluation({
  repo, suite, plan, corpus, hardware, registry, modelRoot, makeAdapter, producedBy, clock, inputSeal, expectedInputSealDigest,
}) {
  checkPublic(suite, plan, corpus);
  if (!validInputSeal(inputSeal, expectedInputSealDigest, suite, plan, corpus, producedBy))
    throw new RuntimeRefused(['public inputs are unsealed or failed contamination checks']);
  const problem = validateRegistry(registry);
  if (problem.length) throw new RuntimeRefused(problem);
  pinCommit(repo, plan.startSha);
  const model = registry.models.find((entry) => entry.id === plan.model.id && entry.weights.sha256 === plan.model.digest);
  if (!model || model.format !== 'fixture' || plan.model.generation !== null) throw new RuntimeRefused(['only a registered fixture model can run']);
  const modelState = await checkInstalled({ ...registry, models: [model] }, modelRoot);
  if (modelState[0]?.state !== 'installed') throw new RuntimeRefused(['fixture model bytes do not match the registry']);
  // For the mock the input allowance conservatively uses one token per UTF-8 byte.
  const input = Math.max(...suite.tasks.map((task) => Buffer.byteLength(task.prompt)));
  const context = input + (4 * MAX_ASSIST_DOCUMENT) + plan.budgets.maxOutputTokens;
  if (!Number.isSafeInteger(context) || context > MAX_PROMPT_CONTEXT || context > model.architecture.contextMax)
    throw new RuntimeRefused(['fixture context exceeds its declared budget']);
  const estimate = memoryEstimate({ ...model.architecture, context, parameters: model.parameters, quantization: model.quantization, fileBytes: model.weights.bytes });
  const budget = fitBudget(estimate, hardware);
  if (!budget.fits) throw new RuntimeRefused(['fixture memory budget exceeded']);
  const pins = experimentPins({ suite, plan, corpus, hardware, registry });
  const contexts = { baseline: null, retrieval: retrieval(corpus), tools: () => toolContext(plan.budgets.maxToolCalls) };
  const runs = [];
  const adapters = new Set();
  for (const arm of ARMS) {
    const adapter = makeAdapter();
    const endpoint = adapter?.info?.()?.endpoint;
    if (!adapter || adapters.has(adapter) || typeof endpoint !== 'string' || !endpoint.startsWith('inproc:'))
      throw new RuntimeRefused(['each arm requires a fresh in-process fixture adapter']);
    adapters.add(adapter);
    runs.push(await runPlan({
      adapter, registry, plan, suite, producedBy, clock, arm, contextForTask: contexts[arm],
      corpusDigest: arm === 'retrieval' ? pins.corpusDigest : null,
    }));
  }
  const body = { schema: SCHEMA, kind: 'fixture-runs', pins, budget, inputSealDigest: expectedInputSealDigest, runs };
  return { ...body, digest: digest(body) };
}

/** The separate scorer holds the pinned oracle. Raw inputs, answers and model outputs stay out of its summary. */
export function scoreFixtureEvaluation({ suite, plan, corpus, hardware, registry, execution, oracle, expectedOracleDigest, scorer }) {
  checkPublic(suite, plan, corpus);
  if (digest(oracle) !== expectedOracleDigest) throw new RuntimeRefused(['oracle commitment mismatch']);
  const { digest: expected, ...body } = execution;
  if (body.schema !== SCHEMA || body.kind !== 'fixture-runs' || digest(body) !== expected ||
    digest(body.pins) !== digest(experimentPins({ suite, plan, corpus, hardware, registry })) ||
    !Array.isArray(body.runs) || body.runs.length !== ARMS.length || ARMS.some((arm, i) => body.runs[i]?.arm !== arm))
    throw new RuntimeRefused(['fixture evidence does not match its public commitments']);
  if (body.runs.some((run) => samePerson(run.producedBy, scorer))) throw new RuntimeRefused(['scorer must be independent']);
  const seal = sealFixtureInputs({ suite, plan, corpus, oracle, scorer });
  if (!seal.eligible || body.inputSealDigest !== seal.digest) throw new RuntimeRefused(['execution was not released by this private evaluator']);
  const scores = body.runs.map((run) => score({ suite, oracle, plan, run, scorer, corpus: run.arm === 'retrieval' ? corpus : null }));
  const unsafe = scores.some((receipt) => receipt.contamination.leaks.length || receipt.contamination.canary.length ||
    receipt.contamination.unchecked.length || receipt.ignoredResults.length || receipt.tasks.some((task) => task.verdict === 'contaminated'));
  const byArm = new Map(body.runs.map((run) => [run.arm, run.results]));
  const results = unsafe ? [] : compare(plan, scores).map((item) => {
    const observations = byArm.get(item.arm);
    return {
      ...item, outputTokens: observations.reduce((n, result) => n + result.usage.outputTokens, 0),
      wallMs: observations.reduce((n, result) => n + result.usage.wallMs, 0),
      toolCalls: observations.reduce((n, result) => n + result.usage.toolCalls, 0),
    };
  });
  const report = {
    schema: SCHEMA, kind: 'fixture-comparison', evidence: 'synthetic-fixture',
    outcome: unsafe ? 'withheld' : 'scored', executionDigest: expected, oracleDigest: expectedOracleDigest, scorer,
    scores: scores.map((receipt) => ({ arm: receipt.arm, digest: digest(receipt) })), results,
  };
  return { ...report, digest: digest(report) };
}
