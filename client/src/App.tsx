import { Suspense, useEffect } from "react";
import { useLocation } from "wouter";
import { registerShortcut } from "@/lib/shortcuts";
import { hideResetToken, readResetToken } from "@/lib/reset-token";
import { sceneIdOf, workspaceHref } from "@/lib/workspaces";
import { WorkspaceStatus } from "@/components/app-chrome";
import { ServiceNotices } from "@/components/service-notices";
import { AppBreadcrumb, BackToScenes, MoreMenu, ShellCommands, useShellLocation } from "@/components/app-shell-nav";
import { CommandPalette } from "@/components/command-palette";
import { WorkspaceHelp } from "@/components/workspace-help";
import { NewSceneSheet, openNewScene, type NewSceneInput } from "@/components/new-scene/new-scene-sheet";
import { Switch, Route, Redirect, Link, useSearch } from "wouter";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { ThemeProvider } from "@/components/theme-provider";
import { AppSidebar } from "@/components/app-sidebar";
import { Button } from "@/components/ui/button";
import { PenLine } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { useState, createContext, useContext } from "react";
import NotFound from "@/pages/not-found";
import Dashboard from "@/pages/dashboard";
import Sessions from "@/pages/sessions";
import NewSession from "@/pages/session-new";
import RecentlyDeleted from "@/pages/recently-deleted";
import { ItemDialogs } from "@/components/lists/item-dialogs";
import AppsPage from "@/pages/apps";
import SettingsPage from "@/pages/settings";
import PlansPage from "@/pages/plans";
import { photoSource } from "@/lib/photo-source";
import LoginPage from "@/pages/login";
import LandingPage from "@/pages/landing";
import { PlanCheckoutRunner } from "@/components/billing/plan-checkout-runner";
import { ErrorBoundary, lazyRoute } from "@/components/error-boundary";
import { NoIndex } from "@/components/no-index";
import { useAuth } from "@/hooks/use-auth";
import { useLiveFeed } from "@/hooks/use-live-feed";
import { isSuperAdmin } from "@/components/admin/api";
import { APP_TITLE } from "@shared/help-article";

const Studio = lazyRoute(() => import("@/pages/studio"));
// Each of these loads when it is opened, so the other pages do not carry it.
const RenderQueue = lazyRoute(() => import("@/pages/render-queue"));
const ProjectPage = lazyRoute(() => import("@/pages/project"));
const ProjectDetail = lazyRoute(() => import("@/pages/project-detail"));
const FilesPage = lazyRoute(() => import("@/pages/files"));
const TasksPage = lazyRoute(() => import("@/pages/tasks"));
const ProjectDeliveries = lazyRoute(() => import("@/pages/project-deliveries"));
const ProjectEstimates = lazyRoute(() => import("@/pages/project-estimates"));
// The board loads when it is asked for: from a photo in Files, or from Sketch in New scene.
const DrawPage = lazyRoute(() => import("@/pages/draw"));
// Development-only component gallery (#4); tree-shaken from production builds.
const GalleryPage = import.meta.env.DEV ? lazyRoute(() => import("@/pages/gallery")) : null;
// Development-only #156 field-mode prototype; not shipped until #158 is signed off.
const FieldModePrototype = import.meta.env.DEV ? lazyRoute(() => import("@/pages/field-mode-prototype")) : null;
const ReferencesPage = lazyRoute(() => import("@/pages/references"));
const ReferencePage = lazyRoute(() => import("@/pages/reference"));
const ReferenceConflictPage = lazyRoute(() => import("@/pages/reference-conflict"));
const HelpPage = lazyRoute(() => import("@/pages/help"));
const KnowledgePage = lazyRoute(() => import("@/pages/knowledge"));
const QueuePausePrototype = import.meta.env.DEV ? lazyRoute(() => import("@/pages/queue-pause-prototype")) : null;
const ReviewPage = lazyRoute(() => import("@/pages/review"));
const PackagePage = lazyRoute(() => import("@/pages/package"));
// Operations console (#129): loaded only when /admin is opened.
const AdminPage = lazyRoute(() => import("@/pages/admin"));

interface HeaderActions {
  title?: string;
  onTitleClick?: () => void;
  rightElement?: ReactNode;
  /** Shown before rightElement; hidden on phones, where the workspace chooser needs the room. */
  leadingElement?: ReactNode;
}

interface AppContextType {
  headerActions: HeaderActions;
  setHeaderActions: (actions: HeaderActions) => void;
}

const AppContext = createContext<AppContextType>({
  headerActions: {},
  setHeaderActions: () => {},
});

export function useAppContext() {
  return useContext(AppContext);
}

// /projects/new no longer renders the dashboard form: it opens the New scene
// flow over the scenes dashboard.
function NewSceneRoute({ input }: { input?: NewSceneInput }) {
  useEffect(() => {
    // The sheet mounts after the router; open on the next tick so it is listening.
    // The Redirect below unmounts this route at once, so the timer must not be
    // cleared on unmount, or the sheet never opens.
    setTimeout(() => openNewScene(input), 0);
  }, []);
  // Replace, so /projects/new leaves no history entry: Back returns to the page
  // the user came from instead of reopening the sheet (or looping on it).
  return <Redirect to="/dashboard" replace />;
}

// The project list and the scene picker are parts of the Studio home now. Old
// links go there with their query, and replace: Back must not return to them.
function StudioHomeRoute({ show }: { show?: "projects" }) {
  const params = new URLSearchParams(useSearch());
  if (show) params.set("show", show);
  return <Redirect to={`/dashboard${params.size ? `?${params}` : ""}`} replace />;
}

function Router() {
  const [location] = useLocation();
  return (
    <ErrorBoundary resetKey={location}>
      <Switch>
        <Route path="/">
          <Redirect to="/dashboard" />
        </Route>
        {/* Signed in, the public landing and login routes go to the dashboard. */}
        <Route path="/login">
          <Redirect to="/dashboard" />
        </Route>
        <Route path="/dashboard" component={Dashboard} />
        <Route path="/projects"><StudioHomeRoute show="projects" /></Route>
        <Route path="/projects/new"><NewSceneRoute /></Route>
        <Route path="/recently-deleted" component={RecentlyDeleted} />
        <Route path="/queue"><Suspense fallback={<p role="status" className="p-6 text-sm">Opening jobs…</p>}><RenderQueue /></Suspense></Route>
        <Route path="/sessions" component={Sessions} />
        <Route path="/sessions/new" component={NewSession} />
        <Route path="/projects/:id/estimates">
          <Suspense fallback={<p role="status" className="p-8">Opening project estimates…</p>}><ProjectEstimates /></Suspense>
        </Route>
        {/* A project's private Knowledge; /references opens the last project's. */}
        {["/references", "/projects/:id/references"].map((path) => <Route key={path} path={path}>
          <Suspense fallback={<p role="status" className="p-6 text-sm">Opening Knowledge…</p>}><ReferencesPage /></Suspense>
        </Route>)}
        <Route path="/projects/:id/references/:sourceId">
          <Suspense fallback={<p role="status" className="p-6 text-sm">Opening the reference…</p>}><ReferencePage /></Suspense>
        </Route>
        <Route path="/projects/:id/references/conflict/:a/:b">
          <Suspense fallback={<p role="status" className="p-6 text-sm">Opening the two statements…</p>}><ReferenceConflictPage /></Suspense>
        </Route>
        <Route path="/projects/:id/deliveries">
          <Suspense fallback={<p role="status" className="p-8">Opening receipts…</p>}><ProjectDeliveries /></Suspense>
        </Route>
        <Route path="/projects/:id/conversations"><Suspense fallback={<p role="status" className="p-6 text-sm">Opening the project…</p>}><ProjectDetail /></Suspense></Route>
        <Route path="/projects/:id"><Suspense fallback={<p role="status" className="p-6 text-sm">Opening the project…</p>}><ProjectPage /></Suspense></Route>
        <Route path="/studio/:id">
          <Suspense
            fallback={
              <div role="status" className="p-8">
                Loading Studio…
              </div>
            }
          >
            <Studio />
          </Suspense>
        </Route>
        <Route path="/studio"><StudioHomeRoute /></Route>
        <Route path="/apps" component={AppsPage} />
        <Route path="/files"><Suspense fallback={<p role="status" className="p-6 text-sm">Opening files…</p>}><FilesPage /></Suspense></Route>
        <Route path="/settings" component={SettingsPage} />
        <Route path="/settings/plans" component={PlansPage} />
        <Route path="/help/:article?">{({ article }) =>
          <Suspense fallback={<p role="status" className="p-6 text-sm">Opening help…</p>}><HelpPage article={article} /></Suspense>}
        </Route>
        <Route path="/tasks"><Suspense fallback={<p role="status" className="p-6 text-sm">Opening tasks…</p>}><TasksPage /></Suspense></Route>
        {/* Speaking and sketching a brief are part of New scene now; old links open it there. */}
        <Route path="/voice"><NewSceneRoute input={{ brief: "", speak: true }} /></Route>
        <Route path="/draw">{photoSource(window.location.search)
          ? <Suspense fallback={<p role="status" className="p-6 text-sm">Opening the board…</p>}><DrawPage /></Suspense>
          : <NewSceneRoute input={{ brief: "", sketch: true }} />}</Route>
        <Route path="/admin/*?">
          <Suspense
            fallback={
              <div role="status" className="p-8">
                Loading Operations…
              </div>
            }
          >
            <AdminPage />
          </Suspense>
        </Route>
        <Route component={NotFound} />
      </Switch>
    </ErrorBoundary>
  );
}

function AuthenticatedApp() {
  const [, navigate] = useLocation();
  // S is the Studio row's key in the workspace chooser, so like that row it
  // keeps the open scene (#149): from Review on a scene, or from
  // Connect, it opens that scene.
  const { sceneId, location } = useShellLocation();
  useEffect(
    () =>
      registerShortcut({
        id: "studio-navigation",
        label: "Open Studio",
        key: "s",
        run: () => navigate(workspaceHref("studio", sceneId)!),
      }),
    [navigate, sceneId],
  );
  // Palette-only, and only for operators; the server still decides access.
  const { user } = useAuth();
  useLiveFeed(user?.id);
  const operator = isSuperAdmin(user);
  useEffect(() => {
    if (!operator) return;
    return registerShortcut({
      id: "admin-open",
      label: "Open Operations",
      key: "",
      run: () => navigate("/admin"),
      group: "Operations",
    });
  }, [operator, navigate]);
  const sidebarStyle = {
    // On a scene the rail stays narrow: that width belongs to the scene.
    "--sidebar-width": sceneIdOf(location) ? "min(10rem, 30vw)" : "min(15.5rem, 24vw)",
    "--sidebar-width-icon": "3rem",
  };
  const { headerActions } = useAppContext();

  return (
    <SidebarProvider style={sidebarStyle as CSSProperties}>
      <div className="flex h-screen w-full">
        <AppSidebar />
        <div className="flex flex-col flex-1 min-w-0">
          <header className="flex items-center justify-between gap-2 sm:gap-4 px-3 sm:px-4 py-2 border-b shrink-0 h-14 large-text:h-auto large-text:lg:flex-wrap">
            <div className="flex items-center gap-2 min-w-0">
              <div className="hidden md:block">
                <SidebarTrigger data-testid="button-sidebar-toggle-desktop" />
              </div>
              <BackToScenes />
              <AppBreadcrumb
                scene={
                  headerActions.title && !headerActions.onTitleClick ? (
                    <span className="block min-w-0 max-w-48 xl:max-w-96 truncate" title={headerActions.title} data-testid="breadcrumb-scene">{headerActions.title}</span>
                  ) : headerActions.title ? (
                    <button
                      type="button"
                      className="min-w-0 max-w-28 sm:max-w-48 truncate text-left hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring rounded-sm"
                      onClick={headerActions.onTitleClick}
                      data-testid="button-header-project-title"
                    >
                      {headerActions.title}
                    </button>
                  ) : undefined
                }
              />
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {/* From md up New scene stays in the top bar beside a page's own
                  actions, also while the rail is closed. Phones have room for
                  one: there a page's actions take its place, and New scene is
                  a row in More on every page. */}
              {headerActions.leadingElement}
              {headerActions.rightElement}
              <Button
                asChild
                variant="outline"
                size="default"
                className={`${headerActions.rightElement ? "hidden md:inline-flex " : ""}gap-2 rounded-md h-11 w-11 md:h-9 md:w-9 lg:w-auto lg:px-3 large-text:h-auto large-text:min-h-11`}
              >
                <Link
                  href="/projects/new"
                  // Below lg only the icon shows; the name must not depend on it.
                  aria-label="New scene"
                  data-testid="button-new-scene-header"
                >
                  <PenLine className="h-4 w-4 shrink-0" aria-hidden />
                  <span className="hidden lg:inline text-sm">
                    New scene
                  </span>
                </Link>
              </Button>
              <CommandPalette className="large-text:max-lg:hidden" />
              <WorkspaceHelp />
              <MoreMenu />
              <ShellCommands />
            </div>
          </header>
          <ServiceNotices />
          <main className="flex-1 overflow-hidden flex flex-col">
            <Router />
            <NewSceneSheet />
            <ItemDialogs />
          </main>
          <WorkspaceStatus />
        </div>
      </div>
    </SidebarProvider>
  );
}

function AppContent() {
  const { user, isLoading, isAuthenticated, failed, checking, recheck } = useAuth();
  const [headerActions, setHeaderActions] = useState<HeaderActions>({});
  // #844: an emailed recovery link, which may be opened in a signed-in browser
  // or pasted into a tab that already shows /login.
  const [resetToken, setResetToken] = useState(readResetToken);
  useEffect(() => {
    const read = () => {
      const token = readResetToken();
      if (token) setResetToken(token);
      hideResetToken();
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  const [location] = useLocation();

  const knowledge = /^\/knowledge(?:\/(.+?))?\/?$/.exec(location);
  const inHelp = !!knowledge;
  // Public Help arrives with its article's title. Going back before the app has started
  // opens another page here, and that one has to take the title back.
  useEffect(() => { if (!inHelp) document.title = APP_TITLE; }, [inHelp]);

  // Public Help and review links are matched before the session and sidebar.
  // client/public/_redirects moves the old guide addresses too, but a step inside the app never reaches it.
  const guide = /^\/guides(?:\/([a-z0-9-]+))?\/?$/.exec(location);
  if (guide) return <Redirect to={guide[1] ? `/knowledge/exhibition/${guide[1]}` : "/knowledge"} replace />;
  if (knowledge) return <ErrorBoundary resetKey={location}><Suspense fallback={<p role="status">Opening help…</p>}><KnowledgePage article={knowledge[1]?.split("/").pop()} /></Suspense></ErrorBoundary>;

  const review = /^\/review\/([^/]+)\/?$/.exec(location);
  if (review) {
    return (
      <ErrorBoundary resetKey={location}>
        <NoIndex />
        <Suspense
          fallback={
            <div className="min-h-screen flex items-center justify-center text-muted-foreground">
              Opening the take…
            </div>
          }
        >
          <ReviewPage token={decodeURIComponent(review[1])} />
        </Suspense>
        <Toaster />
      </ErrorBoundary>
    );
  }

  // #1096: a recipient's link to one package.
  const shared = /^\/package\/([^/]+)\/?$/.exec(location);
  if (shared) {
    return (
      <ErrorBoundary>
        <NoIndex />
        <Suspense fallback={<p role="status" className="p-8 text-muted-foreground">Opening the package…</p>}>
          <PackagePage token={decodeURIComponent(shared[1])} />
        </Suspense>
      </ErrorBoundary>
    );
  }

  // The gallery needs no account: it renders only shared components.
  if (FieldModePrototype && /^\/dev\/field-mode\/?$/.test(location)) {
    return (
      <Suspense fallback={null}>
        <FieldModePrototype />
      </Suspense>
    );
  }

  if (QueuePausePrototype && /^\/dev\/queue-pause\/?$/.test(location)) {
    return (
      <Suspense fallback={null}>
        <QueuePausePrototype />
      </Suspense>
    );
  }

  if (GalleryPage && /^\/dev\/gallery\/?$/.test(location)) {
    return (
      <Suspense fallback={null}>
        <GalleryPage />
      </Suspense>
    );
  }

  // A failed check says nothing about who is signed in, so a deep link offers
  // a retry in place instead of a sign-in form (#355). The public pages stay.
  if (failed && location !== "/" && location !== "/login") {
    return (
      <>
      <ServiceNotices />
      <main className="min-h-screen flex items-center justify-center p-6">
        <div role="alert" className="max-w-md space-y-4" data-testid="account-check-failed">
          <h1 className="font-serif text-2xl">Your account could not be checked</h1>
          <p className="text-sm text-muted-foreground">You may still be signed in. Saved work is not affected.</p>
          <div className="flex flex-wrap gap-2">
            <Button className="h-11" aria-disabled={checking} onClick={() => { if (!checking) recheck(); }}>{checking ? "Checking…" : "Try again"}</Button>
            <Button className="h-11" variant="outline" asChild><a href="/login">Sign in</a></Button>
          </div>
        </div>
      </main>
      </>
    );
  }

  // "/" is also a signed-in person's dashboard, so the landing page says it too.
  if (failed && location === "/") {
    return (
      <>
        <ServiceNotices />
        <div role="alert" className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 border-b bg-card px-4 py-2 text-sm text-card-foreground" data-testid="account-check-notice">
          <p>Your account could not be checked. You may still be signed in.</p>
          <Button className="h-11" variant="outline" aria-disabled={checking} onClick={() => { if (!checking) recheck(); }}>{checking ? "Checking…" : "Try again"}</Button>
        </div>
        <LandingPage />
      </>
    );
  }

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="animate-pulse text-muted-foreground">Loading...</div>
      </div>
    );
  }

  if (resetToken || !isAuthenticated) {
    // Signed-out visitors see the public landing at "/" (Landing v3). "/login"
    // and every other path keep the existing sign-in form, so deep links still
    // land on login as before.
    if (location === "/" && !resetToken) return <LandingPage />;
    // Help without an account is the public pages, not a sign-in form.
    const help = /^\/help(\/[a-z0-9-]+)?\/?$/.exec(location);
    if (help && !resetToken) return <Redirect to={`/knowledge${help[1] ?? ""}`} replace />;
    return <><ServiceNotices /><LoginPage resetToken={resetToken} onResetEnd={() => setResetToken(null)} /></>;
  }

  return (
    <AppContext.Provider value={{ headerActions, setHeaderActions }}>
      <TooltipProvider>
        <AuthenticatedApp />
        <Toaster />
        {/* After the Toaster, so its effects run once the Toaster listens. */}
        <PlanCheckoutRunner />
      </TooltipProvider>
    </AppContext.Provider>
  );
}

function App() {
  const [location] = useLocation();
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        {/* The last net: whatever no closer boundary caught says so, instead of leaving a blank window. */}
        <ErrorBoundary resetKey={location}>
          <AppContent />
        </ErrorBoundary>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

export default App;
