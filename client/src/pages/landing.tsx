import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { 
  Sparkles, 
  Film, 
  Building2, 
  Theater, 
  Palette,
  Layers,
  Zap,
  ArrowRight
} from "lucide-react";

export default function LandingPage() {
  return (
    <div className="min-h-screen flex flex-col">
      <header className="fixed top-0 left-0 right-0 z-50 border-b bg-background/80 backdrop-blur-sm">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-16">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-md bg-primary flex items-center justify-center">
                <Sparkles className="h-5 w-5 text-primary-foreground" />
              </div>
              <span className="font-semibold text-lg">Scenographist</span>
            </div>
            <nav className="hidden md:flex items-center gap-6">
              <a href="#features" className="text-sm text-muted-foreground hover:text-foreground transition-colors">
                Features
              </a>
              <a href="#use-cases" className="text-sm text-muted-foreground hover:text-foreground transition-colors">
                Use Cases
              </a>
            </nav>
            <a href="/api/login">
              <Button data-testid="button-login">
                Sign In
              </Button>
            </a>
          </div>
        </div>
      </header>

      <main className="flex-1 pt-16">
        <section className="py-20 sm:py-32">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="grid lg:grid-cols-2 gap-12 items-center">
              <div className="space-y-8">
                <div className="space-y-4">
                  <h1 className="text-4xl sm:text-5xl lg:text-6xl font-serif font-medium tracking-tight">
                    AI-Powered<br />
                    <span className="text-primary">Scenography</span><br />
                    Platform
                  </h1>
                  <p className="text-lg text-muted-foreground max-w-lg">
                    Create stunning set designs, architectural concepts, and film pre-visualization with AI. 
                    From initial sketch to production-ready CAD files.
                  </p>
                </div>
                <div className="flex flex-col sm:flex-row gap-4">
                  <a href="/api/login">
                    <Button size="lg" className="gap-2" data-testid="button-get-started">
                      Get Started
                      <ArrowRight className="h-4 w-4" />
                    </Button>
                  </a>
                </div>
                <div className="flex items-center gap-6 text-sm text-muted-foreground">
                  <div className="flex items-center gap-2">
                    <Zap className="h-4 w-4 text-primary" />
                    <span>Free forever plan</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-primary" />
                    <span>No credit card required</span>
                  </div>
                </div>
              </div>
              <div className="relative">
                <div className="aspect-[4/3] rounded-2xl bg-gradient-to-br from-primary/20 via-accent/10 to-background border overflow-hidden shadow-xl">
                  <div className="absolute inset-0 bg-grid-pattern opacity-5" />
                  <div className="absolute inset-0 flex items-center justify-center">
                    <div className="text-center space-y-4 p-8">
                      <div className="w-20 h-20 rounded-2xl bg-primary/10 flex items-center justify-center mx-auto">
                        <Theater className="h-10 w-10 text-primary" />
                      </div>
                      <p className="text-muted-foreground font-medium">
                        Visualize your creative vision
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section id="features" className="py-20 bg-muted/30">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="text-center mb-16">
              <h2 className="text-3xl sm:text-4xl font-serif font-medium mb-4">
                Everything you need to design
              </h2>
              <p className="text-muted-foreground max-w-2xl mx-auto">
                From concept to production, Scenographist provides all the tools you need 
                for professional scenography and design work.
              </p>
            </div>
            <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-6">
              <Card className="p-6 hover-elevate">
                <div className="w-12 h-12 rounded-lg bg-primary/10 flex items-center justify-center mb-4">
                  <Sparkles className="h-6 w-6 text-primary" />
                </div>
                <h3 className="font-semibold mb-2">AI Image Generation</h3>
                <p className="text-sm text-muted-foreground">
                  Generate photorealistic renders and concept art from text descriptions or sketches.
                </p>
              </Card>
              <Card className="p-6 hover-elevate">
                <div className="w-12 h-12 rounded-lg bg-primary/10 flex items-center justify-center mb-4">
                  <Layers className="h-6 w-6 text-primary" />
                </div>
                <h3 className="font-semibold mb-2">CAD Export</h3>
                <p className="text-sm text-muted-foreground">
                  Export your designs to industry-standard CAD formats like DXF and OBJ.
                </p>
              </Card>
              <Card className="p-6 hover-elevate">
                <div className="w-12 h-12 rounded-lg bg-primary/10 flex items-center justify-center mb-4">
                  <Palette className="h-6 w-6 text-primary" />
                </div>
                <h3 className="font-semibold mb-2">Style Control</h3>
                <p className="text-sm text-muted-foreground">
                  Fine-tune every aspect of your design with token-based parameter injection.
                </p>
              </Card>
            </div>
          </div>
        </section>

        <section id="use-cases" className="py-20">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="text-center mb-16">
              <h2 className="text-3xl sm:text-4xl font-serif font-medium mb-4">
                Built for creative professionals
              </h2>
              <p className="text-muted-foreground max-w-2xl mx-auto">
                Whether you're designing for stage, screen, or spaces, Scenographist adapts to your workflow.
              </p>
            </div>
            <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <Card className="p-6 text-center hover-elevate">
                <Theater className="h-8 w-8 mx-auto mb-3 text-primary" />
                <h4 className="font-medium mb-1">Stage Design</h4>
                <p className="text-xs text-muted-foreground">Theater & live events</p>
              </Card>
              <Card className="p-6 text-center hover-elevate">
                <Film className="h-8 w-8 mx-auto mb-3 text-primary" />
                <h4 className="font-medium mb-1">Film Scenography</h4>
                <p className="text-xs text-muted-foreground">Pre-visualization</p>
              </Card>
              <Card className="p-6 text-center hover-elevate">
                <Building2 className="h-8 w-8 mx-auto mb-3 text-primary" />
                <h4 className="font-medium mb-1">Architecture</h4>
                <p className="text-xs text-muted-foreground">Concept development</p>
              </Card>
              <Card className="p-6 text-center hover-elevate">
                <Palette className="h-8 w-8 mx-auto mb-3 text-primary" />
                <h4 className="font-medium mb-1">Interior Design</h4>
                <p className="text-xs text-muted-foreground">Space visualization</p>
              </Card>
            </div>
          </div>
        </section>

        <section className="py-20 bg-primary text-primary-foreground">
          <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
            <h2 className="text-3xl sm:text-4xl font-serif font-medium mb-4">
              Ready to bring your vision to life?
            </h2>
            <p className="text-primary-foreground/80 mb-8 max-w-lg mx-auto">
              Join designers, scenographers, and architects who are already using 
              Scenographist to create stunning visual concepts.
            </p>
            <a href="/api/login">
              <Button size="lg" variant="secondary" className="gap-2" data-testid="button-cta-signup">
                Start Creating
                <ArrowRight className="h-4 w-4" />
              </Button>
            </a>
          </div>
        </section>
      </main>

      <footer className="border-t py-8">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <div className="w-6 h-6 rounded bg-primary flex items-center justify-center">
                <Sparkles className="h-4 w-4 text-primary-foreground" />
              </div>
              <span className="text-sm text-muted-foreground">Scenographist</span>
            </div>
            <p className="text-xs text-muted-foreground">
              2026 Scenographist. All rights reserved.
            </p>
          </div>
        </div>
      </footer>
    </div>
  );
}
