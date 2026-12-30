/**
 * Why a Google or X sign-in came back to /login (?error=<code>), with what the form says.
 * The server can only send a code from this list, and the form shows nothing for any other.
 */
export const SIGN_IN_ERRORS = {
  google_unavailable: "Google sign-in is not available here. Choose another way to sign in.",
  google_cancelled: "Google sign-in was cancelled. Try again, or choose another way to sign in.",
  google_failed: "Google sign-in did not finish. Try again, or choose another way to sign in.",
  twitter_unavailable: "X sign-in is not available here. Choose another way to sign in.",
  twitter_cancelled: "X sign-in was cancelled. Try again, or choose another way to sign in.",
  twitter_failed: "X sign-in did not finish. Try again, or choose another way to sign in.",
  sign_ups_paused: "New accounts are paused for now. If you already have one, sign in the way you did before.",
} as const;

export type SignInError = keyof typeof SIGN_IN_ERRORS;

/** The message for the code in a /login query string, if it is one of ours. */
export function signInErrorMessage(search: string): string | null {
  const code = new URLSearchParams(search).get("error") ?? "";
  return Object.prototype.hasOwnProperty.call(SIGN_IN_ERRORS, code) ? SIGN_IN_ERRORS[code as SignInError] : null;
}
