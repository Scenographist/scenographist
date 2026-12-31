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
/** What one session or chat of this user made (#1369). Ends in a slash. */
export const sessionRoot = (userId: string, sessionId: string) => `${userRoot(userId)}sessions/${part(sessionId)}/`;
/** Copies of pictures from before each chat had its own folder. The first copy is kept, so these do not count twice. */
export const movedRoot = (userId: string, sessionId: string) => `${sessionRoot(userId, sessionId)}moved/`;
export const isMovedCopy = (key: string) => /^users\/[^/]+\/sessions\/[^/]+\/moved\//.test(key);
/** Whether a key names a file of this user. */
export const ownsKey = (userId: string, key: string) => key.startsWith(userRoot(userId)) && !key.includes("..");

export const estimateRoot = (userId: string) => `project-estimates/${part(userId)}/`;
export const checkoutRoot = (userId: string) => `billing-checkouts/${part(userId)}`;
/** Every upload not released yet. Only for the clean-up sweep that reads all of them. */
export const QUARANTINE = "quarantine/project-media/";
/** Uploads of one account, or of one of its projects, by digests so that neither id shows. Ends in a slash. */
export const quarantineRoot = (accountDigest: string, projectDigest?: string) =>
  `${QUARANTINE}${part(accountDigest)}/${projectDigest === undefined ? "" : `${part(projectDigest)}/`}`;
/** Fleet fixture files of one tenant. Does not end in a slash. */
export const fleetRoot = (environment: string, tenantId: string) => `fleet-fixture/${part(environment)}/${part(tenantId)}`;
