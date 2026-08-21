/**
 * Password hashing.
 *
 * bcrypt is kept (rather than switching to PBKDF2/WebCrypto) so the password
 * hashes already in the Postgres users table stay verifiable after the data
 * migration — changing algorithms would lock every existing account out.
 *
 * bcryptjs is pure JS, so the work happens on the Worker's CPU budget. Cost 10
 * lands around 60-100ms, comfortably inside the paid-plan CPU limit but well
 * above the free plan's 10ms, which is worth knowing before deploying on free.
 */
import bcrypt from "bcryptjs";

/**
 * OWASP's floor is cost 10 for bcrypt. The Express build used 12; 10 is chosen
 * here for the Workers CPU budget and is still well above the floor.
 */
const COST = 10;

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, COST);
}

export function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}
