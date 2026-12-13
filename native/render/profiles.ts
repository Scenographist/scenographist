/** Render profiles (#391): a bounded preview and a separate final profile, validated before any buffer is allocated. */
export const PROFILES = {
  preview: { width: 320, height: 180, samples: 4, maxWidth: 640, maxHeight: 360, minSamples: 1, maxSamples: 4, allowApprovedProxies: true },
  final: { width: 1280, height: 720, samples: 16, maxWidth: 4096, maxHeight: 2304, minSamples: 4, maxSamples: 64, allowApprovedProxies: false },
} as const;
export type ProfileName = keyof typeof PROFILES;
export interface RenderSize { profile: ProfileName; width: number; height: number; samples: number }

export class ProfileError extends Error { constructor(message: string) { super(message); this.name = 'ProfileError'; } }

export function resolveProfile(input: { profile: string; width?: number; height?: number; samples?: number }): RenderSize {
  if (!Object.hasOwn(PROFILES, input.profile)) throw new ProfileError(`Unknown profile ${JSON.stringify(input.profile)}`);
  const p = PROFILES[input.profile as ProfileName];
  const width = input.width ?? p.width, height = input.height ?? p.height, samples = input.samples ?? p.samples;
  for (const [name, value, max] of [['width', width, p.maxWidth], ['height', height, p.maxHeight]] as const) {
    if (!Number.isSafeInteger(value) || value < 1) throw new ProfileError(`${name} must be a whole number of pixels from 1 (got ${value})`);
    if (value > max) throw new ProfileError(`${name} ${value} exceeds the ${input.profile} limit of ${max}`);
  }
  const n = Math.round(Math.sqrt(samples));
  if (!Number.isSafeInteger(samples) || n * n !== samples || samples < p.minSamples || samples > p.maxSamples) throw new ProfileError(`samples must be a square from ${p.minSamples} to ${p.maxSamples} for ${input.profile} (got ${samples})`);
  return { profile: input.profile as ProfileName, width, height, samples };
}
