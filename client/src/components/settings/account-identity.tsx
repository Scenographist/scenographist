import { useQueryClient } from "@tanstack/react-query";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { accountDisplayName, accountInitials } from "@/lib/account-identity";
import type { User } from "@shared/models/auth";

/**
 * The signed-in account at the top of Settings → Account (#355). It reads the
 * same /api/auth/user answer as the sidebar, so the two always agree; it never
 * shows a sample or guest identity.
 */
export function AccountIdentity({ user, isLoading }: { user: User | null | undefined; isLoading: boolean }) {
  const client = useQueryClient();
  const email = user?.email?.trim();
  return (
    <div className="flex min-w-0 items-center gap-4" data-testid="settings-account-identity">
      <Avatar className="h-16 w-16 shrink-0">
        <AvatarFallback className="text-lg" aria-hidden="true">
          {user ? accountInitials(user) : "?"}
        </AvatarFallback>
      </Avatar>
      <div className="min-w-0">
        {user ? (
          <>
            <p className="font-medium text-lg break-words" data-testid="settings-account-name">
              {accountDisplayName(user)}
            </p>
            {email && (
              <p className="text-sm text-muted-foreground break-all" data-testid="settings-account-email">
                {email}
              </p>
            )}
          </>
        ) : isLoading ? (
          <p role="status" className="text-sm text-muted-foreground" data-testid="settings-account-loading">
            Loading your account…
          </p>
        ) : (
          <div className="space-y-2" data-testid="settings-account-unavailable">
            <p className="text-sm text-muted-foreground">Your account details could not be loaded.</p>
            <Button type="button" size="sm" variant="outline" className="min-h-11 sm:min-h-8" onClick={() => void client.refetchQueries({ queryKey: ["/api/auth/user"] })}>
              Try again
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
