import { apiBuildStamp, publicRelease, RELEASE_CONTRACT, API_CONTRACT, CAPABILITY_VERSION } from '../../shared/release';
import type { Env } from '../env';
declare const SCENOGRAPHIST_API_RELEASE: unknown;
export function apiRelease(env:Env){
  const release=publicRelease(typeof SCENOGRAPHIST_API_RELEASE==='undefined'?{apiContract:API_CONTRACT,capabilityContract:CAPABILITY_VERSION}:SCENOGRAPHIST_API_RELEASE,'api');
  const metadata=env.CF_VERSION_METADATA;
  // Serving Worker version is distinct from source revision or traffic split.
  const servingVersion=metadata && /^[0-9a-f-]{36}$/i.test(metadata.id)
    ? {id:metadata.id,createdAt:publicRelease({builtAt:metadata.timestamp},'api').builtAt}:null;
  return {contract:RELEASE_CONTRACT,release,servingVersion,checkedAt:new Date().toISOString()};
}

export function servingApiBuild(env: Env) {
  const { release, servingVersion } = apiRelease(env);
  return apiBuildStamp(release, servingVersion?.id);
}
