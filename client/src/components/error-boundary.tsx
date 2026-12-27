import { Component, lazy, type ComponentType, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { reportClientError } from "@/lib/report-client-error";

class RouteModuleLoadError extends Error {
  constructor(cause: unknown) {
    super("Could not load the route module", { cause });
    this.name = "RouteModuleLoadError";
  }
}

/** React caches a rejected lazy import, so resetting the boundary cannot retry it. */
export function lazyRoute<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  return lazy(async () => {
    try {
      return await load();
    } catch (error) {
      throw new RouteModuleLoadError(error);
    }
  });
}

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
  /** A change clears a shown error: what failed is no longer the page asked for. */
  resetKey?: unknown;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error("Error caught by boundary:", error, errorInfo);
    // The cause of a failed route load says more than its wrapper.
    reportClientError(error instanceof RouteModuleLoadError && error.cause instanceof Error ? error.cause : error);
  }

  componentDidUpdate(before: Props, was: State) {
    // Only an error that was already showing: a page that fails as it opens keeps its message.
    if (was.hasError && this.state.hasError && before.resetKey !== this.props.resetKey) this.handleRetry();
  }

  handleRetry = () => {
    this.setState({ hasError: false, error: null });
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback;
      }

      const moduleUnavailable = this.state.error instanceof RouteModuleLoadError;
      return (
        <div data-app-load-error role="alert" className="flex items-center justify-center min-h-[400px] p-4">
          <Card className="max-w-md w-full">
            <CardHeader className="text-center">
              <div className="mx-auto w-12 h-12 rounded-full bg-destructive/10 flex items-center justify-center mb-2">
                <AlertTriangle className="h-6 w-6 text-destructive" />
              </div>
              <CardTitle role="heading" aria-level={2}>{moduleUnavailable ? "This view could not load" : "Something went wrong"}</CardTitle>
            </CardHeader>
            <CardContent className="text-center space-y-4">
              <p className="text-sm text-muted-foreground">
                {moduleUnavailable
                  ? "Reload to request the current application files. Unsaved changes in this tab may be lost."
                  : "An unexpected error occurred. Please try refreshing the page."}
              </p>
              <Button onClick={moduleUnavailable ? () => window.location.reload() : this.handleRetry} className="gap-2">
                <RefreshCw className="h-4 w-4" />
                {moduleUnavailable ? "Reload page" : "Try Again"}
              </Button>
            </CardContent>
          </Card>
        </div>
      );
    }

    return this.props.children;
  }
}

/** For a part of a page that opens on demand: says so in its place, with a way back to the rest. */
export function PartUnavailable({ part, reload = "Reload the page to try again. Unsaved changes in this tab may be lost.", back, onBack }: { part: string; /** What a reload does here. */ reload?: string; back: string; onBack: () => void }) {
  return (
    <div role="alert" className="space-y-4 p-4 text-sm">
      <p>{`${part} could not load. ${reload}`}</p>
      <div className="flex flex-wrap gap-2">
        <Button className="min-h-11" onClick={onBack}>{back}</Button>
        <Button className="min-h-11" variant="outline" onClick={() => window.location.reload()}>Reload page</Button>
      </div>
    </div>
  );
}

export function withErrorBoundary<P extends object>(
  WrappedComponent: React.ComponentType<P>,
  fallback?: ReactNode
) {
  return function WithErrorBoundary(props: P) {
    return (
      <ErrorBoundary fallback={fallback}>
        <WrappedComponent {...props} />
      </ErrorBoundary>
    );
  };
}
