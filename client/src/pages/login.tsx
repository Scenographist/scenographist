import { planInfo, type PaidPlan } from "@shared/plans";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SiGoogle, SiX } from "react-icons/si";
import { Mail, Loader2 } from "lucide-react";
import logoUrl from "@assets/logo-light@2x_1768842611247.webp";
import { useEffect, useRef, useState } from "react";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import { RequestRecovery, ResetPassword, authErrorMessage } from "@/components/auth/password-recovery";
import { useQuery } from "@tanstack/react-query";
import { signInErrorMessage } from "@shared/sign-in-errors";
import { isAppPage, signInReturn, type SignInReturn } from "@shared/sign-in-return";
import { clearPlanIntent, peekPlanIntent, planIntentFromSearch, rememberPlanIntent } from "@/lib/plan-checkout";

interface Point {
  x: number;
  y: number;
  vx: number;
  vy: number;
  baseX: number;
  baseY: number;
}

function PolygonBackground() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pointsRef = useRef<Point[]>([]);
  const animationRef = useRef<number>(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const colors = [
      "rgba(126, 237, 192, 0.4)",
      "rgba(42, 74, 74, 0.6)",
      "rgba(74, 128, 128, 0.5)",
      "rgba(90, 144, 144, 0.45)",
      "rgba(106, 191, 176, 0.4)",
      "rgba(142, 237, 200, 0.35)",
      "rgba(74, 138, 133, 0.5)",
    ];

    const initPoints = () => {
      const points: Point[] = [];
      const cols = 12;
      const rows = 8;
      const cellWidth = canvas.width / cols;
      const cellHeight = canvas.height / rows;

      for (let i = 0; i <= cols; i++) {
        for (let j = 0; j <= rows; j++) {
          const x = i * cellWidth + (Math.random() - 0.5) * cellWidth * 0.5;
          const y = j * cellHeight + (Math.random() - 0.5) * cellHeight * 0.5;
          points.push({
            x,
            y,
            baseX: x,
            baseY: y,
            vx: (Math.random() - 0.5) * 0.1,
            vy: (Math.random() - 0.5) * 0.1,
          });
        }
      }
      pointsRef.current = points;
    };

    const resize = () => {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
      initPoints();
    };

    const draw = () => {
      if (!ctx || !canvas) return;
      
      ctx.fillStyle = "#1a2f2f";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      const points = pointsRef.current;
      const cols = 12;
      const rows = 8;

      for (let i = 0; i < cols; i++) {
        for (let j = 0; j < rows; j++) {
          const idx = i * (rows + 1) + j;
          const p1 = points[idx];
          const p2 = points[idx + 1];
          const p3 = points[idx + rows + 1];
          const p4 = points[idx + rows + 2];

          if (p1 && p2 && p3) {
            const colorIdx = (i + j) % colors.length;
            ctx.beginPath();
            ctx.moveTo(p1.x, p1.y);
            ctx.lineTo(p2.x, p2.y);
            ctx.lineTo(p3.x, p3.y);
            ctx.closePath();
            ctx.fillStyle = colors[colorIdx];
            ctx.fill();
            ctx.strokeStyle = "rgba(126, 237, 192, 0.05)";
            ctx.lineWidth = 0.5;
            ctx.stroke();
          }

          if (p2 && p3 && p4) {
            const colorIdx = (i + j + 1) % colors.length;
            ctx.beginPath();
            ctx.moveTo(p2.x, p2.y);
            ctx.lineTo(p4.x, p4.y);
            ctx.lineTo(p3.x, p3.y);
            ctx.closePath();
            ctx.fillStyle = colors[colorIdx];
            ctx.fill();
            ctx.strokeStyle = "rgba(90, 144, 144, 0.05)";
            ctx.lineWidth = 0.5;
            ctx.stroke();
          }
        }
      }

      points.forEach((p) => {
        p.x += p.vx;
        p.y += p.vy;

        const dx = p.x - p.baseX;
        const dy = p.y - p.baseY;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const maxDist = 30;

        if (dist > maxDist) {
          p.vx -= dx * 0.002;
          p.vy -= dy * 0.002;
        }

        p.vx += (Math.random() - 0.5) * 0.005;
        p.vy += (Math.random() - 0.5) * 0.005;
        p.vx *= 0.995;
        p.vy *= 0.995;
      });

      animationRef.current = requestAnimationFrame(draw);
    };

    resize();
    window.addEventListener("resize", resize);
    draw();

    return () => {
      window.removeEventListener("resize", resize);
      cancelAnimationFrame(animationRef.current);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      className="fixed inset-0 -z-10"
      data-testid="canvas-polygon-bg"
    />
  );
}

/** The page to open after signing in; a deep link shows this form at its own address. */
function currentReturn(plan: PaidPlan | null): SignInReturn | null {
  const { pathname, search } = window.location;
  // Only a path is carried, and /projects is the one that leads to all projects on the Studio home.
  const page = pathname === "/dashboard" && new URLSearchParams(search).get("show") === "projects" ? "/projects" : pathname;
  if (page !== "/login") return isAppPage(page) ? { next: "page", path: page } : null;
  const to = signInReturn(search);
  // The visitor can drop a plan, so the kept choice decides, not the link.
  if (to && to.next !== "checkout") return to;
  return plan ? { next: "checkout", tier: plan } : null;
}

/** `resetToken` comes from an emailed recovery link; `onResetEnd` forgets it. */
export default function LoginPage({ resetToken = null, onResetEnd }: { resetToken?: string | null; onResetEnd?: () => void }) {
  const [isEmailMode, setIsEmailMode] = useState(false);
  const [isRecovering, setIsRecovering] = useState(false);
  useEffect(() => {
    if (resetToken) setIsRecovering(false);
  }, [resetToken]);
  const [notice, setNotice] = useState("");
  const [isRegisterMode, setIsRegisterMode] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  // Why Google or X sent the visitor back (/login?error=…), until they choose email.
  const [providerError, setProviderError] = useState(() => signInErrorMessage(window.location.search));
  const inventory = useQuery<{ capabilities?: { id: string; state: string }[] }>({ queryKey: ["/api/capabilities"] });
  // Left out once the server says it is off. If that cannot be read the button stays: the server answers for it.
  const off = (id: string) => inventory.data?.capabilities?.some((c) => c.id === id && (c.state === "unconfigured" || c.state === "disabled")) ?? false;
  // Keeps its place while the answer is on its way, so nothing shows and then goes.
  const waiting = inventory.isLoading ? "invisible" : "";
  // A plan chosen on the landing page (/login?next=checkout&tier=…) is kept
  // through sign-in, including the Google redirect; checkout starts after.
  // A plain /login visit forgets an older choice; an OAuth error return
  // (/login?error=…) keeps it, and the note always says what will happen.
  const [planIntent, setPlanIntent] = useState(() => {
    if (typeof window === "undefined") return null;
    const params = new URLSearchParams(window.location.search);
    const fromLink = planIntentFromSearch(window.location.search);
    if (fromLink) rememberPlanIntent(fromLink);
    else if (!params.has("error")) clearPlanIntent();
    return peekPlanIntent();
  });
  const planNote = planIntent && (
    <p className="text-xs text-muted-foreground mt-2" role="status" data-testid="text-plan-intent">
      Sign in or create an account to continue to {planInfo[planIntent].name} checkout.{" "}
      <button
        type="button"
        className="underline underline-offset-2 hover:text-foreground"
        onClick={() => {
          clearPlanIntent();
          setPlanIntent(null);
        }}
        data-testid="button-skip-plan-intent"
      >
        Don't continue to checkout
      </button>
    </p>
  );

  const handleGoogleLogin = () => {
    window.location.href = "/api/auth/google";
  };

  const handleTwitterLogin = () => {
    window.location.href = "/api/auth/twitter";
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setNotice("");
    setIsLoading(true);

    try {
      const endpoint = isRegisterMode ? "/api/auth/register" : "/api/auth/login";
      const body = isRegisterMode 
        ? { email, password, firstName, lastName }
        : { email, password };
      
      await apiRequest("POST", endpoint, body);
      // #142: signing in to approve an MCP client returns to its consent page.
      const to = currentReturn(planIntent);
      window.location.replace(to?.next === "oauth" ? "/api/oauth/resume" : to?.next === "page" ? to.path : "/dashboard");
    } catch (err) {
      setError(authErrorMessage(err));
    } finally {
      setIsLoading(false);
    }
  };

  const showEmailForm = () => {
    setIsEmailMode(true);
    setIsRegisterMode(false);
    setIsRecovering(false);
    setError("");
    onResetEnd?.();
  };

  if (resetToken || isRecovering) {
    return (
      <main className="min-h-screen flex items-center justify-center p-4 relative">
        <PolygonBackground />
        <Card className="w-full max-w-sm p-8 backdrop-blur-sm bg-card/95">
          <img src={logoUrl} alt="Scenographist Logo" className="mx-auto mb-4 h-12 w-auto" />
          {resetToken && !isRecovering ? (
            <ResetPassword
              key={resetToken}
              token={resetToken}
              onDone={() => {
                // The reset ended this browser's session too, if it had one.
                queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== "/api/auth/user" });
                queryClient.setQueryData(["/api/auth/user"], null);
                setPassword("");
                showEmailForm();
                setNotice("Password changed. Sign in with your new password.");
              }}
              onRequestAgain={() => setIsRecovering(true)}
              onBack={showEmailForm}
            />
          ) : (
            <RequestRecovery email={email} onEmail={setEmail} returnTo={currentReturn(planIntent)} onBack={showEmailForm} />
          )}
        </Card>
      </main>
    );
  }

  if (isEmailMode) {
    return (
      <main className="min-h-screen flex items-center justify-center p-4 relative">
        <PolygonBackground />
        <Card className="w-full max-w-sm p-8 backdrop-blur-sm bg-card/95">
          <div className="text-center mb-6">
            <div className="flex items-center justify-center mx-auto mb-4">
              <img 
                src={logoUrl} 
                alt="Scenographist Logo" 
                className="h-12 w-auto"
                data-testid="img-logo"
              />
            </div>
            <h1 className="text-sm text-muted-foreground">
              {isRegisterMode ? "Create your account" : "Sign in with email"}
            </h1>
            {planNote}
          </div>

          <form onSubmit={handleEmailSubmit} className="space-y-4">
            {isRegisterMode && (
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label htmlFor="firstName">First name</Label>
                  <Input
                    id="firstName"
                    type="text"
                    value={firstName}
                    onChange={(e) => setFirstName(e.target.value)}
                    placeholder="John"
                    data-testid="input-first-name"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="lastName">Last name</Label>
                  <Input
                    id="lastName"
                    type="text"
                    value={lastName}
                    onChange={(e) => setLastName(e.target.value)}
                    placeholder="Doe"
                    data-testid="input-last-name"
                  />
                </div>
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                required
                data-testid="input-email"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
                required
                minLength={8}
                data-testid="input-password"
              />
              {isRegisterMode && (
                <p className="text-xs text-muted-foreground">Minimum 8 characters</p>
              )}
            </div>

            {notice && (
              <p className="text-sm" role="status" data-testid="text-notice">{notice}</p>
            )}
            {error && (
              <p className="text-sm text-destructive" role="alert" data-testid="text-error">{error}</p>
            )}

            <Button 
              type="submit" 
              className="w-full" 
              disabled={isLoading}
              data-testid="button-submit-email"
            >
              {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {isRegisterMode ? "Create Account" : "Sign In"}
            </Button>
          </form>

          <div className="mt-4 text-center">
            {!isRegisterMode && (
              <button
                type="button"
                onClick={() => setIsRecovering(true)}
                className="mb-2 min-h-11 w-full text-sm underline underline-offset-2 hover:text-foreground"
                data-testid="button-forgot-password"
              >
                Forgot your password?
              </button>
            )}
            <button
              type="button"
              onClick={() => setIsRegisterMode(!isRegisterMode)}
              className="text-sm text-muted-foreground hover:text-foreground"
              data-testid="button-toggle-mode"
            >
              {isRegisterMode 
                ? "Already have an account? Sign in" 
                : "Don't have an account? Register"}
            </button>
          </div>

          <div className="mt-4 pt-4 border-t border-border/50">
            <Button
              type="button"
              variant="ghost"
              className="w-full"
              onClick={() => setIsEmailMode(false)}
              data-testid="button-back"
            >
              Back to all sign in options
            </Button>
          </div>
        </Card>
      </main>
    );
  }

  return (
    <main className="min-h-screen flex items-center justify-center p-4 relative">
      <PolygonBackground />
      <Card className="w-full max-w-sm p-8 backdrop-blur-sm bg-card/95">
        <div className="text-center mb-8">
          <div className="flex items-center justify-center mx-auto mb-4">
            <img 
              src={logoUrl} 
              alt="Scenographist Logo" 
              className="h-16 w-auto"
              data-testid="img-logo"
            />
          </div>
          <h1 className="text-sm text-muted-foreground mt-1">Sign in to continue</h1>
          {providerError && (
            <p className="text-sm text-destructive mt-3" role="alert" data-testid="text-provider-error">{providerError}</p>
          )}
          {planNote}
        </div>

        <div className="space-y-3">
          {!off("sign-in.google") && (
            <Button 
              variant="outline"
              className={cn("w-full gap-3 h-12 bg-white hover:bg-gray-50 text-gray-900 border-gray-300", waiting)} 
              onClick={handleGoogleLogin}
              data-testid="button-login-google"
            >
              <SiGoogle className="h-5 w-5 text-[#4285F4]" />
              Continue with Google
            </Button>
          )}
          
          {!off("sign-in.x") && (
            <Button 
              variant="outline"
              className={cn("w-full gap-3 h-12 bg-black hover:bg-gray-900 text-white border-black", waiting)} 
              onClick={handleTwitterLogin}
              data-testid="button-login-x"
            >
              <SiX className="h-5 w-5" />
              Continue with X
            </Button>
          )}
          
          <Button 
            variant="outline"
            className="w-full gap-3 h-12" 
            onClick={() => {
              setProviderError(null);
              setIsEmailMode(true);
            }}
            data-testid="button-login-email"
          >
            <Mail className="h-5 w-5" />
            Continue with Email
          </Button>
        </div>

        <p className="text-xs text-center text-muted-foreground mt-6">
          By continuing, you agree to our Terms of Service and Privacy Policy
        </p>
      </Card>
    </main>
  );
}
