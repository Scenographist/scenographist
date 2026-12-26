/**
 * #454: Worker, node and CI code holds no model-hub token and downloads no
 * weights or dataset at run time. Names only: it cannot see an address built
 * at run time, which the isolated recipe and the egress policy cover.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../../', import.meta.url);
const HUB = /\b(?:HF_TOKEN|HUGGING_?FACE_(?:HUB_)?TOKEN|REPLICATE_API_TOKEN|KAGGLE_KEY|WANDB_API_KEY)\b|\b(?:huggingface\.co|hf\.co|civitai\.com|modelscope\.cn|kaggle\.com|download\.pytorch\.org\/models)\b|\b(?:from_pretrained|snapshot_download|hf_hub_download|load_dataset|load_state_dict_from_url)\s*\(|\btorch\.hub\b/i;
export const hubFindings = (source) => source.split('\n').flatMap((line, i) => (HUB.test(line) ? [i + 1] : []));
/** This check and the denylist it resembles name the hosts they refuse. gpu/ and server/ are the legacy code #453 removes. */
const NAMES_THEM = ['scripts/ci/model-files.test.mjs', 'scripts/ci/dependency-policy.mjs', 'scripts/ci/dependency-policy.test.mjs', 'native/cloud/bundle.ts'];

test('no hub token and no run-time download of weights or data in Worker, node or CI code', () => {
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', 'worker', 'native', 'shared', 'scripts', '.github', 'wrangler.toml', 'package.json'], { cwd: root, encoding: 'utf8' })
    .split('\n').filter((f) => /\.(?:[cm]?[jt]sx?|py|sh|ya?ml|toml|json)$/.test(f) && !NAMES_THEM.includes(f));
  assert.ok(files.length > 300, 'the scan reads the repository');
  assert.deepEqual(files.flatMap((f) => hubFindings(readFileSync(new URL(f, root), 'utf8')).map((line) => `${f}:${line}`)), []);
});

test('the scan finds each way in', () => {
  for (const line of ['env.HF_TOKEN', 'HUGGING_FACE_TOKEN=x', "fetch('https://huggingface.co/org/model')", 'Model.from_pretrained("x")', 'torch.hub.load("x")', 'curl https://civitai.com/api'])
    assert.deepEqual(hubFindings(`ok\n${line}`), [2], line);
  assert.deepEqual(hubFindings('const model = load(weights)'), []);
});
