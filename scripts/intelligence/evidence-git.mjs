/** Read exact Git objects for offline evidence. */
import { execFileSync } from 'node:child_process';

const SHA = /^[0-9a-f]{40}$/;

export function gitEvidence(root, args) {
  return execFileSync('git', ['-C', root, '-c', 'protocol.allow=never', ...args], {
    env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

export function exactCommit(root, sha) {
  if (typeof sha !== 'string' || !SHA.test(sha) || gitEvidence(root, ['cat-file', '-t', sha]).toString().trim() !== 'commit')
    throw new Error('a full commit SHA is required');
  return sha;
}

/** Returns the ordered first-parent fix commits; visited history is bounded. */
export function fixCommits(root, before, after) {
  exactCommit(root, before);
  exactCommit(root, after);
  const history = gitEvidence(root, ['rev-list', '--first-parent', '--max-count=65', after, '--']).toString().trim().split('\n');
  const at = history.indexOf(before);
  if (at <= 0) throw new Error('reproduction commit is outside the bounded fix lineage');
  return history.slice(0, at).reverse();
}
