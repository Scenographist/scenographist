/** What the withdrawal record (#548) says, shared by the Worker that keeps it and the restore plan that reads it. */
export const WITHDRAWAL_KINDS = [
  "project", "scene", "file", "file-check", "chat", "task", "review-link", "api-token", "admin-grant", "account", "export-package", "package-link", "estimate-link",
] as const;

export interface WithdrawalTarget {
  kind: (typeof WITHDRAWAL_KINDS)[number];
  id: string;
  /** Required for a file and for its withdrawn safety check: the id is a hash of its bytes, so two projects can share one. */
  projectId?: string;
}
export interface WithdrawalEntry extends WithdrawalTarget {
  sequence: number;
  /** The last entry for a target decides: a deleted file can be uploaded again. */
  change: "withdrawn" | "returned";
  askedAt: string;
  /** Null while the change was asked for but never confirmed: a person decides. */
  settledAt: string | null;
}
export interface WithdrawalHistory {
  entries: WithdrawalEntry[];
  /** Last sequence issued. Every sequence after prunedThrough up to here is in entries. */
  through: number;
  prunedThrough: number;
}
export interface Coverage { since: string; last: string }
export const WITHDRAWAL_RETENTION_DAYS = 90;

/** What the live objects answered while restoring. */
export interface RestoreRecords {
  /** Taken just before reading. */
  readAt: string;
  history: WithdrawalHistory;
  coverage: Coverage | null;
  /** Highest entry the account's second object saw. Null when it saw none. */
  witnessedThrough: number | null;
  /** By scene id. Null when the coordinator has no number. */
  issuedRevisions: Record<string, number | null>;
  /** Scenes the account's record knows were edited while it was on. Written before a scene's first number. */
  editedScenes: string[];
  /** Asked scenes whose coordinator remembers writing itself into that list. */
  registeredScenes: string[];
  /** Revision in the database that is being replaced, by scene id. Null when it could not be read. */
  liveRevisions: Record<string, number> | null;
  /**
   * The latest time any project or scene of the account was saved or deleted in that database.
   * D1 Time Travel restores in place: a database put back like that still answers, and what it
   * says about the time after the backup is not evidence.
   */
  liveNewest: string | null;
  /**
   * "project <id>" and "scene <id>" in the account's Recently deleted (#353) in that database.
   * Such a deletion can still be undone, so the withdrawal record has no entry for it.
   * Null when the database could not be read.
   */
  recentlyDeleted: string[] | null;
}
