import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RELEASE_CONTRACT, releaseBuild, type ReleaseRecord } from '../../shared/release';
/** Pages supplies the frontend source commit. For other builds require a clean Git worktree;
 * uncommitted sources must never masquerade as the HEAD commit. */
export function buildRelease(component:ReleaseRecord['component'],root=process.cwd(),input=process.env,clock=()=>new Date().toISOString()){
  let source: string | undefined = component === "frontend" ? input.CF_PAGES_COMMIT_SHA : undefined;
  if(!source) try {
    if(!execFileSync('git',['status','--porcelain','--untracked-files=normal'],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim())
      source=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
  } catch { /* non-Git builds have explicit unknown attribution */ }
  return releaseBuild(component,source,clock());
}
export const apiReleaseDefine=(root=process.cwd(), record = buildRelease('api',root)) =>
  ['--define', `SCENOGRAPHIST_API_RELEASE:${JSON.stringify(record)}`];


// Keep the exact API declaration alongside the private build output, outside
// the static asset directory.
export function writeApiBuildRecord(root: string, release: ReleaseRecord) {
  const directory = join(root, "dist");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "api-release.json"),
    JSON.stringify({ contract: RELEASE_CONTRACT, release }) + "\n", { mode: 0o600 });
}
