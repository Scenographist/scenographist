import { execFileSync } from 'node:child_process';
import { releaseBuild, type ReleaseRecord } from '../../shared/release';
/** Pages supplies its source commit. Else require a clean Git worktree;
 * uncommitted sources must never masquerade as the HEAD commit. */
export function buildRelease(component:ReleaseRecord['component'],root=process.cwd(),input=process.env,clock=()=>new Date().toISOString()){
  let source:string|undefined=input.CF_PAGES_COMMIT_SHA;
  if(!source) try {
    if(!execFileSync('git',['status','--porcelain','--untracked-files=normal'],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim())
      source=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
  } catch { /* non-Git builds have explicit unknown attribution */ }
  return releaseBuild(component,source,clock());
}
export const apiReleaseDefine=(root=process.cwd())=>['--define',`SCENOGRAPHIST_API_RELEASE:${JSON.stringify(buildRelease('api',root))}`];
