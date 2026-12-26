/**
 * HTTP adapter for a model runtime on this machine (SCENO-INT-34, #614).
 *
 * Speaks the llama.cpp server's `/health` and non-streaming `/completion`
 * (tools/server/README.md) to a loopback IP or a unix socket. It starts no
 * process and downloads nothing. It loads fixture models only, unless it is
 * given the check of an approved admission (model-admission.mjs).
 */
import http from 'node:http';
import { RuntimeRefused, endpointProblem, modelProblems } from './local-runtime.mjs';

export const LIMITS = { responseBytes: 1024 * 1024, requestBytes: 1024 * 1024, loadTimeoutMs: 5_000 };
const NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function target(endpoint) {
  if (endpoint.startsWith('unix:')) return { socketPath: endpoint.slice('unix:'.length) };
  const url = new URL(endpoint);
  return { host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port) };
}

/**
 * One JSON request. node:http is used directly because it follows no redirect
 * and, with its own agent, reads no proxy setting.
 */
function request(where, method, path, body, signal) {
  return new Promise((resolve, reject) => {
    const refuse = (problem) => reject(new RuntimeRefused([problem]));
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    if (payload && payload.length > LIMITS.requestBytes) return refuse('runtime request is too large');
    const agent = new http.Agent({ keepAlive: false, maxSockets: 1 });
    const req = http.request({ ...where, method, path, agent, signal,
      headers: { accept: 'application/json', ...(payload && { 'content-type': 'application/json', 'content-length': payload.length }) } }, (res) => {
      const stop = (problem) => { refuse(problem); req.destroy(); };
      if (res.statusCode !== 200) return stop(`runtime answered ${res.statusCode}`);
      if (!/^application\/json\b/i.test(res.headers['content-type'] ?? '')) return stop('runtime answer is not JSON');
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > LIMITS.responseBytes) return stop('runtime answer is too large');
        chunks.push(chunk);
      });
      res.on('error', () => refuse('runtime connection failed'));
      res.on('end', () => {
        try {
          resolve(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))));
        } catch {
          refuse('runtime answer is not JSON');
        }
      });
    });
    req.on('error', () => refuse(signal?.aborted ? 'runtime request was cancelled' : 'runtime connection failed'));
    req.end(payload);
  });
}

/**
 * An adapter for runPlan() and runBenchmark(). `name` and `version` are what
 * the operator states about the server; the protocol gives no proof of either.
 */
export function loopbackAdapter({ endpoint, name, version, admitted = null }) {
  const problem = endpointProblem(endpoint) ?? (endpoint.startsWith('inproc:') ? 'endpoint is in-process, not a server' : null);
  if (problem) throw new RuntimeRefused([`runtime endpoint: ${problem}`]);
  if (!NAME.test(name ?? '') || !NAME.test(version ?? '')) throw new RuntimeRefused(['runtime name or version']);
  const where = target(endpoint);
  let loaded = null;
  return {
    info: () => ({ name, version, endpoint }),
    async load(model) {
      loaded = null;
      const problems = modelProblems(model, { name, version, endpoint }, admitted);
      if (problems.length) throw new RuntimeRefused(problems);
      const health = await request(where, 'GET', '/health', undefined, AbortSignal.timeout(LIMITS.loadTimeoutMs));
      if (health?.status !== 'ok') throw new RuntimeRefused(['runtime is not ready']);
      loaded = model.id;
    },
    async generate({ prompt, seed, maxTokens, temperature, assistance = null, signal }) {
      if (!loaded) throw new RuntimeRefused(['no model loaded']);
      if (temperature !== 0) throw new RuntimeRefused(['temperature must be 0 so outputs can be compared']);
      if (assistance !== null) throw new RuntimeRefused(['retrieval and tools are not supported by this adapter']);
      const answer = await request(where, 'POST', '/completion', {
        prompt, n_predict: maxTokens, temperature: 0, seed, stream: false, return_tokens: true,
        // Prompt caching can change results between repeats.
        cache_prompt: false,
      }, signal);
      if (typeof answer?.content !== 'string' || !Array.isArray(answer.tokens)) throw new RuntimeRefused(['runtime answer has no content or tokens']);
      // Every budget and rate is counted from these, so a server that ignores
      // `return_tokens` and sends an empty list must not pass as zero tokens.
      if (!answer.tokens.every((id) => Number.isSafeInteger(id) && id >= 0)) throw new RuntimeRefused(['runtime answer has tokens that are not token IDs']);
      if (answer.content !== '' && answer.tokens.length === 0) throw new RuntimeRefused(['runtime answered with text but no tokens']);
      if (answer.model !== loaded) throw new RuntimeRefused(['runtime answered with another model']);
      if (answer.truncated !== false) throw new RuntimeRefused(['runtime truncated the context']);
      // What the server says about itself: the writing speed without the time it took to read the prompt.
      const speed = answer.timings?.predicted_per_second;
      return { text: answer.content, outputTokens: answer.tokens.length, ...(Number.isFinite(speed) && speed > 0 && { reportedTokensPerSecond: speed }) };
    },
    async unload() { loaded = null; },
  };
}
