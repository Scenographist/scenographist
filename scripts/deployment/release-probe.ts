import { API_BUILD_HEADER, apiBuildStamp, publicRelease, releasePair, RELEASE_CONTRACT } from "../../shared/release";

/** A sealed build declaration is local input; never obtain the expectation from the target under test. */
export function expectedRelease(value: unknown, component: "frontend" | "api") {
  if (!value || typeof value !== "object" || (value as { component?: unknown }).component !== component)
    throw new Error("Expected a release record for the declared component");
  const record = publicRelease(value, component);
  if (Object.values(record).some((field) => field === null)) throw new Error("Incomplete expected release");
  return record;
}

/** Independent GETs traverse the Pages API proxy when used on Pages. */
export async function probeReleasePair(base: URL, read: typeof fetch = fetch) {
  const get = async (path: string) => {
    try {
      const response = await read(new URL(path, base), {
        method: "GET", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) {
        await response.body?.cancel();
        return null;
      }
      const reader = response.body?.getReader();
      if (!reader) return null;
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          bytes += part.value.byteLength;
          if (bytes > 16 * 1024) { await reader.cancel(); return null; }
          chunks.push(part.value);
        }
      } finally { reader.releaseLock(); }
      const buffer = new Uint8Array(bytes);
      let offset = 0;
      for (const part of chunks) { buffer.set(part, offset); offset += part.byteLength; }
      return {
        stamp: response.headers.get(API_BUILD_HEADER),
        body: JSON.parse(new TextDecoder().decode(buffer)),
      };
    } catch { return null; }
  };
  const [front, back, inventory] = await Promise.all([get("/release.json"), get("/api/release"), get("/api/capabilities")]);
  const record = (body: typeof front, component: "frontend" | "api") =>
    publicRelease(body?.body?.contract === RELEASE_CONTRACT && body.body.release?.component === component
      ? body.body.release : null, component);
  const frontend = record(front, "frontend");
  const api = record(back, "api");
  const pair = releasePair(frontend, api);
  const capabilities = inventory?.body;
  const capabilityMatch = typeof capabilities?.contract === "string" && capabilities.contract === api.capabilityContract;
  const checkedAt = publicRelease({ builtAt: capabilities?.checkedAt }, "api").builtAt;
  const rawVersion = back?.body?.servingVersion;
  const servingVersion = typeof rawVersion?.id === "string" && /^[0-9a-f-]{36}$/i.test(rawVersion.id)
    ? { id: rawVersion.id, createdAt: publicRelease({ builtAt: rawVersion.createdAt }, "api").builtAt }
    : null;
  const stamp = apiBuildStamp(api, servingVersion?.id);
  const observedStamps = [back?.stamp, inventory?.stamp];
  const stampMismatch = observedStamps.some((value) => value && value !== stamp);
  const apiBinding = stamp && observedStamps.every((value) => value === stamp) ? "confirmed" as const : "unknown" as const;
  return {
    ...pair,
    ...(api.capabilityContract && capabilities?.contract && !capabilityMatch
      ? { state: "incompatible" as const, reason: "capability_inventory_mismatch" } : {}),
    ...(!capabilities?.contract && pair.state !== "incompatible"
      ? { state: "unknown" as const, reason: "capability_inventory_unknown" } : {}),
    ...(!checkedAt && capabilityMatch && pair.state !== "incompatible"
      ? { state: "unknown" as const, reason: "capability_timestamp_unknown" } : {}),
    ...(stampMismatch ? { state: "incompatible" as const, reason: "api_response_build_mismatch" } : {}),
    apiBinding,
    servingVersion,
    // This value is derived from the allowlisted release, never from a raw response header.
    apiBuild: stamp,
    capabilitiesCheckedAt: checkedAt,
    observedAt: new Date().toISOString(),
  };
}
