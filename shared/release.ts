/** Public attribution contract: construct explicit fields; never spread Env. */
export const RELEASE_CONTRACT='scenographist.release/v1';
export const API_CONTRACT='scenographist.api/v1';
export const CAPABILITY_VERSION='scenographist.capabilities/v1';
export interface ReleaseRecord {component:'frontend'|'api';artifactId:string|null;revision:string|null;builtAt:string|null;apiContract:string|null;capabilityContract:string|null}
const revision=(value:unknown)=>typeof value==='string' && /^[0-9a-f]{40}$/i.test(value)?value.toLowerCase():null;
const date=(value:unknown)=>typeof value==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value))?value:null;
export function publicRelease(value:unknown,component:ReleaseRecord['component']):ReleaseRecord {
  const v=value && typeof value==='object'?value as Record<string,unknown>:{};
  const contract=(v:unknown)=>typeof v==='string' && /^scenographist\.[a-z-]+\/v\d+$/.test(v)?v:null;
  return {component,artifactId:typeof v.artifactId==='string' && /^[A-Za-z0-9._:-]{1,100}$/.test(v.artifactId)?v.artifactId:null,
    revision:revision(v.revision),builtAt:date(v.builtAt),apiContract:contract(v.apiContract),capabilityContract:contract(v.capabilityContract)};
}
export function releasePair(frontend:ReleaseRecord,api:ReleaseRecord){
  const mismatch = (frontend.apiContract && api.apiContract && frontend.apiContract!==api.apiContract)?'api_contract_mismatch'
    :(frontend.capabilityContract && api.capabilityContract && frontend.capabilityContract!==api.capabilityContract)?'capability_contract_mismatch'
    :(api.apiContract && api.apiContract!==API_CONTRACT)?'api_contract_unsupported'
    :(api.capabilityContract && api.capabilityContract!==CAPABILITY_VERSION)?'capability_contract_unsupported':null;
  const missing = !frontend.artifactId || !api.artifactId || !frontend.revision || !api.revision || !frontend.builtAt || !api.builtAt
    || !frontend.apiContract || !api.apiContract || !frontend.capabilityContract || !api.capabilityContract;
  return {state:mismatch?'incompatible' as const:missing?'unknown' as const:'compatible' as const,
    reason:mismatch??(missing?'attribution_unknown':'contracts_match'),frontend,api};
}
export function releaseBuild(component:ReleaseRecord['component'],source:unknown,builtAt:string):ReleaseRecord {
  return {component,artifactId:revision(source),revision:revision(source),builtAt:date(builtAt),apiContract:API_CONTRACT,capabilityContract:CAPABILITY_VERSION};
}

// A response stamp relates independent API checks to the build that answered.
export const API_BUILD_HEADER = "X-Scenographist-Api-Build";
export function apiBuildStamp(release: ReleaseRecord, servingVersion?: unknown) {
  if (!release.artifactId || !release.revision || !release.builtAt) return null;
  const version = typeof servingVersion === "string" && /^[0-9a-f-]{36}$/i.test(servingVersion)
    ? servingVersion : "unknown";
  return [release.artifactId, release.revision, release.builtAt, version].join("@");
}
