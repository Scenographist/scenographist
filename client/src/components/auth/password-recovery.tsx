import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiResponseError, apiRequest } from "@/lib/queryClient";
import type { SignInReturn } from "@shared/sign-in-return";

/** The server's own sentence, without the status code and JSON around it. */
export function authErrorMessage(error: unknown): string {
  if (!(error instanceof ApiResponseError)) return "Could not reach Scenographist. Check your connection and try again.";
  if (error.status === 429) return "Too many attempts. Wait a minute, then try again.";
  try {
    const body = JSON.parse(error.message.slice(error.message.indexOf(":") + 1)) as { error?: unknown };
    if (typeof body.error === "string" && body.error) return body.error;
  } catch {
    /* not JSON */
  }
  return "Something went wrong. Try again.";
}

function ErrorText({ id, children }: { id: string; children: string }) {
  return children ? <p id={id} role="alert" className="text-sm text-destructive" data-testid="text-error">{children}</p> : null;
}

function BackToSignIn({ onBack }: { onBack: () => void }) {
  return (
    <Button type="button" variant="ghost" className="min-h-11 w-full" onClick={onBack} data-testid="button-back-to-email">
      Back to email sign-in
    </Button>
  );
}

interface Inventory {
  capabilities: { id: string; state: string }[];
}

/** Ask for a recovery link. Never says whether the address has an account. */
export function RequestRecovery({ email, onEmail, returnTo, onBack }: {
  email: string;
  onEmail: (email: string) => void;
  returnTo: SignInReturn | null;
  onBack: () => void;
}) {
  const inventory = useQuery<Inventory>({ queryKey: ["/api/capabilities"] });
  const available = (id: string) => inventory.data?.capabilities.some((c) => c.id === id && c.state === "available") ?? false;
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => heading.current?.focus(), [sent]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await apiRequest("POST", "/api/auth/password/forgot", { email, ...(returnTo ? { returnTo } : {}) });
      setSent(true);
    } catch (err) {
      setError(authErrorMessage(err));
      input.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <h1 ref={heading} tabIndex={-1} className="text-center text-base font-medium outline-none">
        {sent ? "Check your email" : "Reset your password"}
      </h1>
      {sent ? (
        <>
          <p className="text-sm text-muted-foreground" data-testid="text-recovery-sent">
            If {email} has an account with a password, a link is on its way. It works once, for 30 minutes.
          </p>
          <p className="text-sm text-muted-foreground">
            Nothing after a few minutes? Check spam, or whether you signed up with Google or X instead. Each account
            can have three working links at a time.
          </p>
          <Button type="button" variant="outline" className="min-h-11 w-full" onClick={() => setSent(false)} data-testid="button-recovery-again">
            Send another link
          </Button>
        </>
      ) : inventory.isLoading ? (
        <p role="status" className="text-sm text-muted-foreground">Checking password recovery…</p>
      ) : inventory.isError ? (
        <>
          <p role="alert" className="text-sm text-destructive">Could not check whether password recovery is available.</p>
          <Button type="button" variant="outline" className="min-h-11 w-full" onClick={() => void inventory.refetch()}>
            Try again
          </Button>
        </>
      ) : !available("sign-in.recovery") ? (
        <p role="status" className="text-sm text-muted-foreground" data-testid="text-recovery-unavailable">
          Password recovery by email is not available yet.
          {available("sign-in.google") &&
            " If your address is a Google account, go back to all sign in options and continue with Google. It opens the same account."}
        </p>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="recovery-email">Email</Label>
            <Input
              ref={input}
              id="recovery-email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => onEmail(e.target.value)}
              required
              className="min-h-11"
              aria-invalid={!!error}
              aria-describedby={error ? "recovery-error" : undefined}
              data-testid="input-recovery-email"
            />
          </div>
          <ErrorText id="recovery-error">{error}</ErrorText>
          <Button type="submit" className="min-h-11 w-full" disabled={busy} data-testid="button-send-recovery">
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Send recovery link
          </Button>
        </form>
      )}
      <BackToSignIn onBack={onBack} />
    </div>
  );
}

/** Choose a new password with the token from an emailed link. */
export function ResetPassword({ token, onDone, onRequestAgain, onBack }: {
  token: string;
  onDone: () => void;
  onRequestAgain: () => void;
  onBack: () => void;
}) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [expired, setExpired] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => heading.current?.focus(), [expired]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await apiRequest("POST", "/api/auth/password/reset", { token, password });
      onDone();
    } catch (err) {
      if (err instanceof ApiResponseError && err.status === 410) setExpired(true);
      else input.current?.focus();
      setError(authErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <h1 ref={heading} tabIndex={-1} className="text-center text-base font-medium outline-none">
        {expired ? "This link no longer works" : "Choose a new password"}
      </h1>
      {expired ? (
        <>
          <ErrorText id="reset-error">{error}</ErrorText>
          <Button type="button" className="min-h-11 w-full" onClick={onRequestAgain} data-testid="button-new-link">
            Ask for a new link
          </Button>
        </>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="new-password">New password</Label>
            <Input
              ref={input}
              id="new-password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={8}
              className="min-h-11"
              aria-invalid={!!error}
              aria-describedby={error ? "new-password-help reset-error" : "new-password-help"}
              data-testid="input-new-password"
            />
            <p id="new-password-help" className="text-xs text-muted-foreground">
              Minimum 8 characters. This signs you out on every device and disconnects your apps.
            </p>
          </div>
          <ErrorText id="reset-error">{error}</ErrorText>
          <Button type="submit" className="min-h-11 w-full" disabled={busy} data-testid="button-set-password">
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Change password
          </Button>
        </form>
      )}
      <BackToSignIn onBack={onBack} />
    </div>
  );
}
