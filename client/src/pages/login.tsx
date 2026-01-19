import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Mail } from "lucide-react";
import { SiGoogle, SiX } from "react-icons/si";
import logoUrl from "@assets/logo-light@2x_1768842611247.webp";
import { useEffect, useRef } from "react";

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

    const resize = () => {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
      initPoints();
    };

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
            vx: (Math.random() - 0.5) * 0.3,
            vy: (Math.random() - 0.5) * 0.3,
          });
        }
      }
      pointsRef.current = points;
    };

    const colors = [
      "rgba(126, 237, 192, 0.6)",  // Light mint
      "rgba(42, 74, 74, 0.8)",     // Dark teal
      "rgba(74, 128, 128, 0.7)",   // Medium teal
      "rgba(90, 144, 144, 0.65)",  // Lighter teal
      "rgba(106, 191, 176, 0.6)",  // Light teal/seafoam
      "rgba(142, 237, 200, 0.55)", // Very light mint
      "rgba(74, 138, 133, 0.7)",   // Medium-dark teal
    ];

    const draw = () => {
      if (!ctx || !canvas) return;
      
      ctx.fillStyle = "#1a2f2f";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      const points = pointsRef.current;
      const cols = 12;
      const rows = 8;
      const time = Date.now() * 0.001;

      for (let i = 0; i < cols; i++) {
        for (let j = 0; j < rows; j++) {
          const idx = i * (rows + 1) + j;
          const p1 = points[idx];
          const p2 = points[idx + 1];
          const p3 = points[idx + rows + 1];
          const p4 = points[idx + rows + 2];

          if (p1 && p2 && p3) {
            const colorIdx = Math.floor((Math.sin(time + i * 0.5 + j * 0.3) + 1) * 3.5) % colors.length;
            ctx.beginPath();
            ctx.moveTo(p1.x, p1.y);
            ctx.lineTo(p2.x, p2.y);
            ctx.lineTo(p3.x, p3.y);
            ctx.closePath();
            ctx.fillStyle = colors[colorIdx];
            ctx.fill();
            ctx.strokeStyle = "rgba(126, 237, 192, 0.15)";
            ctx.lineWidth = 0.5;
            ctx.stroke();
          }

          if (p2 && p3 && p4) {
            const colorIdx = Math.floor((Math.cos(time * 0.8 + i * 0.4 - j * 0.2) + 1) * 3.5) % colors.length;
            ctx.beginPath();
            ctx.moveTo(p2.x, p2.y);
            ctx.lineTo(p4.x, p4.y);
            ctx.lineTo(p3.x, p3.y);
            ctx.closePath();
            ctx.fillStyle = colors[colorIdx];
            ctx.fill();
            ctx.strokeStyle = "rgba(90, 144, 144, 0.1)";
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
          p.vx -= dx * 0.01;
          p.vy -= dy * 0.01;
        }

        p.vx += (Math.random() - 0.5) * 0.02;
        p.vy += (Math.random() - 0.5) * 0.02;
        p.vx *= 0.99;
        p.vy *= 0.99;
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

export default function LoginPage() {
  const handleLogin = () => {
    window.location.href = "/api/login";
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4 relative">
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
          <p className="text-sm text-muted-foreground mt-1">Sign in to continue</p>
        </div>

        <div className="space-y-3">
          <Button 
            variant="outline" 
            className="w-full gap-3 h-11" 
            onClick={handleLogin}
            data-testid="button-login-google"
          >
            <SiGoogle className="h-4 w-4" />
            Continue with Google
          </Button>
          
          <Button 
            variant="outline" 
            className="w-full gap-3 h-11" 
            onClick={handleLogin}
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
            onClick={handleLogin}
            data-testid="button-login-email"
          >
            <Mail className="h-4 w-4" />
            Continue with Email
          </Button>
        </div>

        <p className="text-xs text-center text-muted-foreground mt-6">
          By continuing, you agree to our Terms of Service and Privacy Policy
        </p>
      </Card>
    </div>
  );
}
