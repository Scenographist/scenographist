import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Mail } from "lucide-react";
import { SiGoogle, SiX } from "react-icons/si";
import logoUrl from "@assets/logo-light@2x_1768842611247.webp";

export default function LoginPage() {
  const handleLogin = () => {
    window.location.href = "/api/login";
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-4">
      <Card className="w-full max-w-sm p-8">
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
