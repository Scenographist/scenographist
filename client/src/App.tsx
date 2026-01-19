import { Switch, Route, Redirect, Link } from "wouter";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { ThemeProvider } from "@/components/theme-provider";
import { AppSidebar } from "@/components/app-sidebar";
import { Button } from "@/components/ui/button";
import { PenLine, Menu, Sparkles } from "lucide-react";
import { useState, useEffect, useCallback, createContext, useContext, ReactNode } from "react";
import NotFound from "@/pages/not-found";
import Dashboard from "@/pages/dashboard";
import Projects from "@/pages/projects";
import NewProject from "@/pages/new-project";
import ProjectDetail from "@/pages/project-detail";
import AppsPage from "@/pages/apps";
import FilesPage from "@/pages/files";
import SettingsPage from "@/pages/settings";
import TasksPage from "@/pages/tasks";
import VoicePage from "@/pages/voice";
import DrawPage from "@/pages/draw";
import LoginPage from "@/pages/login";
import { AUTH } from "@/lib/constants";
import { ErrorBoundary } from "@/components/error-boundary";

interface User {
  id: string;
  email: string;
  name: string;
}

interface HeaderActions {
  title?: string;
  onTitleClick?: () => void;
  rightElement?: ReactNode;
}

interface AuthContextType {
  user: User | null;
  logout: () => void;
  isLoading: boolean;
  headerActions: HeaderActions;
  setHeaderActions: (actions: HeaderActions) => void;
}

const AuthContext = createContext<AuthContextType>({ 
  user: null, 
  logout: () => {}, 
  isLoading: true,
  headerActions: {},
  setHeaderActions: () => {}
});

export function useAppAuth() {
  return useContext(AuthContext);
}

function getStoredUser(): User | null {
  try {
    const stored = sessionStorage.getItem(AUTH.SESSION_KEY);
    if (!stored) return null;
    const parsed = JSON.parse(stored);
    if (parsed.expiry && Date.now() > parsed.expiry) {
      sessionStorage.removeItem(AUTH.SESSION_KEY);
      return null;
    }
    return parsed.user || null;
  } catch {
    return null;
  }
}

function storeUser(user: User | null): void {
  if (user) {
    sessionStorage.setItem(
      AUTH.SESSION_KEY,
      JSON.stringify({ user, expiry: Date.now() + AUTH.TOKEN_EXPIRY_MS })
    );
  } else {
    sessionStorage.removeItem(AUTH.SESSION_KEY);
  }
}

function Router() {
  return (
    <ErrorBoundary>
      <Switch>
        <Route path="/">
          <Redirect to="/projects/new" />
        </Route>
        <Route path="/dashboard" component={Dashboard} />
        <Route path="/projects" component={Projects} />
        <Route path="/projects/new" component={Dashboard} />
        <Route path="/projects/:id" component={ProjectDetail} />
        <Route path="/apps" component={AppsPage} />
        <Route path="/files" component={FilesPage} />
        <Route path="/settings" component={SettingsPage} />
        <Route path="/tasks" component={TasksPage} />
        <Route path="/voice" component={VoicePage} />
        <Route path="/draw" component={DrawPage} />
        <Route component={NotFound} />
      </Switch>
    </ErrorBoundary>
  );
}

function AuthenticatedApp() {
  const sidebarStyle = {
    "--sidebar-width": "16rem",
    "--sidebar-width-icon": "3rem",
  };
  const { headerActions } = useAppAuth();

  return (
    <SidebarProvider style={sidebarStyle as React.CSSProperties}>
      <div className="flex h-screen w-full">
        <AppSidebar />
        <div className="flex flex-col flex-1 min-w-0">
          <header className="flex items-center justify-between gap-4 px-4 py-2 border-b shrink-0 h-14">
            <div className="flex items-center gap-2">
              <SidebarTrigger data-testid="button-sidebar-toggle" className="md:hidden">
                <Menu className="h-6 w-6 stroke-[2.5]" />
              </SidebarTrigger>
              <div className="hidden md:block">
                <SidebarTrigger data-testid="button-sidebar-toggle-desktop" />
              </div>
              
              {headerActions.title && (
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-2 rounded-full h-9 px-4 ml-2"
                  onClick={headerActions.onTitleClick}
                  data-testid="button-header-project-title"
                >
                  <Sparkles className="h-4 w-4" />
                  <span className="font-medium truncate max-w-[200px]">{headerActions.title}</span>
                </Button>
              )}
            </div>

            <div className="flex items-center gap-2">
              {headerActions.rightElement || (
                <Link href="/projects/new">
                  <Button 
                    variant="outline" 
                    size="default"
                    className="gap-2 rounded-full h-11 size-11 sm:size-auto sm:px-4"
                    data-testid="button-new-project-header"
                  >
                    <PenLine className="h-4 w-4 shrink-0" />
                    <span className="hidden sm:inline text-sm">New Project</span>
                  </Button>
                </Link>
              )}
            </div>
          </header>
          <main className="flex-1 overflow-hidden flex flex-col">
            <Router />
          </main>
        </div>
      </div>
    </SidebarProvider>
  );
}

function AppContent() {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [headerActions, setHeaderActions] = useState<HeaderActions>({});

  useEffect(() => {
    const storedUser = getStoredUser();
    if (storedUser) {
      setUser(storedUser);
    }
    setIsLoading(false);
  }, []);

  const handleLogin = useCallback((loggedInUser: User) => {
    setUser(loggedInUser);
    storeUser(loggedInUser);
  }, []);

  const handleLogout = useCallback(() => {
    setUser(null);
    storeUser(null);
    queryClient.clear();
    fetch("/api/logout", { method: "POST" }).catch(() => {});
  }, []);

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="animate-pulse text-muted-foreground">Loading...</div>
      </div>
    );
  }

  if (!user) {
    return <LoginPage onLogin={handleLogin} />;
  }

  return (
    <AuthContext.Provider value={{ user, logout: handleLogout, isLoading, headerActions, setHeaderActions }}>
      <TooltipProvider>
        <AuthenticatedApp />
        <Toaster />
      </TooltipProvider>
    </AuthContext.Provider>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <AppContent />
      </ThemeProvider>
    </QueryClientProvider>
  );
}

export default App;
