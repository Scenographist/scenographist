/**
 * Where each kind of file is kept (#1372). Every storage key starts here, so
 * that one place decides which user, account or tenant a file belongs to.
 * scripts/ci/tenant-writes.test.mjs refuses these prefixes anywhere else.
 */

/** One part of a key. An empty one, or one with a slash, would name someone else's folder. */
function part(value: string): string {
  if (!value || value.includes("/") || value === "." || value === "..") throw new Error("Not a storage folder name");
  return value;
}

/** Every user's files. Only for operator checks that read all of them. */
export const ALL_USERS = "users/";
/** Everything of one user, except estimates and checkout attempts. Ends in a slash. */
export const userRoot = (userId: string) => `${ALL_USERS}${part(userId)}/`;
/** Whether a key names a file of this user. */
export const ownsKey = (userId: string, key: string) => key.startsWith(userRoot(userId)) && !key.includes("..");

export const estimateRoot = (userId: string) => `project-estimates/${part(userId)}/`;
export const checkoutRoot = (userId: string) => `billing-checkouts/${part(userId)}`;
/** Uploads not released yet, by a digest of what they are. */
export const quarantineKey = (digest: string) => `quarantine/project-media/${part(digest)}`;
/** Fleet fixture files of one tenant. Does not end in a slash. */
export const fleetRoot = (environment: string, tenantId: string) => `fleet-fixture/${part(environment)}/${part(tenantId)}`;
