import { Switch, Route, Redirect, Link } from "wouter";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { ThemeProvider } from "@/components/theme-provider";
import { AppSidebar } from "@/components/app-sidebar";
import { Button } from "@/components/ui/button";
import { PenLine, Menu } from "lucide-react";
import { useState, createContext, useContext } from "react";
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

interface User {
  id: string;
  email: string;
  name: string;
}

interface AuthContextType {
  user: User | null;
  logout: () => void;
}

const AuthContext = createContext<AuthContextType>({ user: null, logout: () => {} });

export function useAppAuth() {
  return useContext(AuthContext);
}

function Router() {
  return (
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
  );
}

function AuthenticatedApp() {
  const sidebarStyle = {
    "--sidebar-width": "16rem",
    "--sidebar-width-icon": "3rem",
  };

  return (
    <SidebarProvider style={sidebarStyle as React.CSSProperties}>
      <div className="flex h-screen w-full">
        <AppSidebar />
        <div className="flex flex-col flex-1 min-w-0">
          <header className="flex items-center justify-between gap-4 px-4 py-2 border-b shrink-0 h-14">
            <SidebarTrigger data-testid="button-sidebar-toggle" className="md:hidden">
              <Menu className="h-6 w-6 stroke-[2.5]" />
            </SidebarTrigger>
            <div className="hidden md:block">
              <SidebarTrigger data-testid="button-sidebar-toggle-desktop" />
            </div>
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

  const handleLogin = (loggedInUser: User) => {
    setUser(loggedInUser);
  };

  const handleLogout = () => {
    setUser(null);
    fetch("/api/logout", { method: "POST" });
  };

  if (!user) {
    return <LoginPage onLogin={handleLogin} />;
  }

  return (
    <AuthContext.Provider value={{ user, logout: handleLogout }}>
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
