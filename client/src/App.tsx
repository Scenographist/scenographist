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
import NotFound from "@/pages/not-found";
import Dashboard from "@/pages/dashboard";
import Projects from "@/pages/projects";
import NewProject from "@/pages/new-project";
import ProjectDetail from "@/pages/project-detail";
import AppsPage from "@/pages/apps";
import FilesPage from "@/pages/files";
import SettingsPage from "@/pages/settings";

function Router() {
  return (
    <Switch>
      <Route path="/">
        <Redirect to="/dashboard" />
      </Route>
      <Route path="/dashboard" component={Dashboard} />
      <Route path="/projects" component={Projects} />
      <Route path="/projects/new" component={NewProject} />
      <Route path="/projects/:id" component={ProjectDetail} />
      <Route path="/apps" component={AppsPage} />
      <Route path="/files" component={FilesPage} />
      <Route path="/settings" component={SettingsPage} />
      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  const sidebarStyle = {
    "--sidebar-width": "16rem",
    "--sidebar-width-icon": "3rem",
  };

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <TooltipProvider>
          <SidebarProvider style={sidebarStyle as React.CSSProperties}>
            <div className="flex h-screen w-full">
              <AppSidebar />
              <div className="flex flex-col flex-1 min-w-0">
                <header className="flex items-center justify-between px-4 py-2 border-b shrink-0 h-14">
                  <SidebarTrigger data-testid="button-sidebar-toggle" className="md:hidden">
                    <Button variant="ghost" size="icon" className="rounded-none hover:bg-transparent px-0 w-8 h-8">
                      <Menu className="h-6 w-6 stroke-[2.5]" />
                    </Button>
                  </SidebarTrigger>
                  <div className="hidden md:block">
                    <SidebarTrigger data-testid="button-sidebar-toggle" />
                  </div>
                  <Link href="/projects/new">
                    <Button 
                      variant="outline" 
                      className="gap-2 rounded-full h-10 w-10 sm:h-auto sm:w-auto px-0 sm:px-4"
                      data-testid="button-new-project-header"
                    >
                      <PenLine className="h-4 w-4 shrink-0" />
                      <span className="hidden sm:inline">New Project</span>
                    </Button>
                  </Link>
                </header>
                <main className="flex-1 overflow-hidden flex flex-col">
                  <Router />
                </main>
              </div>
            </div>
          </SidebarProvider>
          <Toaster />
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

export default App;
