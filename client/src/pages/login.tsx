import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Mail, ArrowLeft } from "lucide-react";
import { SiGoogle, SiX } from "react-icons/si";
import logoUrl from "@assets/logo-light@2x_1768842611247.webp";
import { useEffect, useRef, useState } from "react";
import { useToast } from "@/hooks/use-toast";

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

type AuthMode = "select" | "email-login" | "email-register";

interface LoginPageProps {
  onLogin: (user: { id: string; email: string; name: string }) => void;
}

export default function LoginPage({ onLogin }: LoginPageProps) {
  const [mode, setMode] = useState<AuthMode>("select");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const { toast } = useToast();

  const handleEmailLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);

    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });

      if (res.ok) {
        const data = await res.json();
        onLogin(data.user);
      } else {
        const error = await res.json();
        toast({
          title: "Login failed",
          description: error.message || "Invalid credentials",
          variant: "destructive",
        });
      }
    } catch {
      toast({
        title: "Error",
        description: "Something went wrong. Please try again.",
        variant: "destructive",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleEmailRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);

    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, name }),
      });

      if (res.ok) {
        const data = await res.json();
        onLogin(data.user);
      } else {
        const error = await res.json();
        toast({
          title: "Registration failed",
          description: error.message || "Could not create account",
          variant: "destructive",
        });
      }
    } catch {
      toast({
        title: "Error",
        description: "Something went wrong. Please try again.",
        variant: "destructive",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleSocialLogin = (provider: string) => {
    if (provider === "Google" || provider === "X") {
      window.location.href = "/api/login";
      return;
    }
    toast({
      title: "Coming Soon",
      description: `${provider} login will be available soon.`,
    });
  };

  const renderContent = () => {
    if (mode === "email-login") {
      return (
        <>
          <button 
            onClick={() => setMode("select")}
            className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground mb-4"
            data-testid="button-back"
          >
            <ArrowLeft className="h-4 w-4" />
            Back
          </button>
          
          <div className="text-center mb-6">
            <img 
              src={logoUrl} 
              alt="Scenographist Logo" 
              className="h-12 w-auto mx-auto mb-3"
              data-testid="img-logo"
            />
            <h2 className="text-lg font-semibold">Welcome back</h2>
            <p className="text-sm text-muted-foreground">Sign in to your account</p>
          </div>

          <form onSubmit={handleEmailLogin} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                data-testid="input-email"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                type="password"
                placeholder="Enter your password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                data-testid="input-password"
              />
            </div>
            <Button 
              type="submit" 
              className="w-full" 
              disabled={isLoading}
              data-testid="button-submit-login"
            >
              {isLoading ? "Signing in..." : "Sign In"}
            </Button>
          </form>

          <p className="text-sm text-center text-muted-foreground mt-4">
            Don't have an account?{" "}
            <button 
              onClick={() => setMode("email-register")}
              className="text-primary hover:underline"
              data-testid="link-register"
            >
              Create one
            </button>
          </p>
        </>
      );
    }

    if (mode === "email-register") {
      return (
        <>
          <button 
            onClick={() => setMode("select")}
            className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground mb-4"
            data-testid="button-back"
          >
            <ArrowLeft className="h-4 w-4" />
            Back
          </button>
          
          <div className="text-center mb-6">
            <img 
              src={logoUrl} 
              alt="Scenographist Logo" 
              className="h-12 w-auto mx-auto mb-3"
              data-testid="img-logo"
            />
            <h2 className="text-lg font-semibold">Create account</h2>
            <p className="text-sm text-muted-foreground">Get started with Scenographist</p>
          </div>

          <form onSubmit={handleEmailRegister} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="name">Full Name</Label>
              <Input
                id="name"
                type="text"
                placeholder="Your name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                data-testid="input-name"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                data-testid="input-email"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                type="password"
                placeholder="Create a password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={6}
                data-testid="input-password"
              />
            </div>
            <Button 
              type="submit" 
              className="w-full" 
              disabled={isLoading}
              data-testid="button-submit-register"
            >
              {isLoading ? "Creating account..." : "Create Account"}
            </Button>
          </form>

          <p className="text-sm text-center text-muted-foreground mt-4">
            Already have an account?{" "}
            <button 
              onClick={() => setMode("email-login")}
              className="text-primary hover:underline"
              data-testid="link-login"
            >
              Sign in
            </button>
          </p>
        </>
      );
    }

    return (
      <>
        <div className="text-center mb-8">
          <div className="flex items-center justify-center mx-auto mb-4">
            <img 
              src={logoUrl} 
              alt="Scenographist Logo" 
              className="h-16 w-auto"
              data-testid="img-logo"
            />
          </div>
          <p className="text-sm text-muted-foreground mt-1">Sign in to continue</p>
        </div>

        <div className="space-y-3">
          <Button 
            variant="outline" 
            className="w-full gap-3 h-11" 
            onClick={() => handleSocialLogin("Google")}
            data-testid="button-login-google"
          >
            <SiGoogle className="h-4 w-4" />
            Continue with Google
          </Button>
          
          <Button 
            variant="outline" 
            className="w-full gap-3 h-11" 
            onClick={() => handleSocialLogin("X")}
            data-testid="button-login-x"
          >
            <SiX className="h-4 w-4" />
            Continue with X
          </Button>

          <div className="relative my-4">
            <Separator />
            <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 bg-card px-2 text-xs text-muted-foreground">
              or
            </span>
          </div>

          <Button 
            variant="outline" 
            className="w-full gap-3 h-11" 
            onClick={() => setMode("email-login")}
            data-testid="button-login-email"
          >
            <Mail className="h-4 w-4" />
            Continue with Email
          </Button>
        </div>

        <p className="text-xs text-center text-muted-foreground mt-6">
          By continuing, you agree to our Terms of Service and Privacy Policy
        </p>
      </>
    );
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4 relative">
      <PolygonBackground />
      <Card className="w-full max-w-sm p-8 backdrop-blur-sm bg-card/95">
        {renderContent()}
      </Card>
    </div>
  );
}
