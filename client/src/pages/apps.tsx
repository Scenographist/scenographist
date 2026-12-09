import { useState } from "react";
import { Search, LayoutGrid, Image as ImageIcon, Video, Box, ExternalLink } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConnectDirectory } from "@/components/connect/directory";

const categories = [
  { id: "all", name: "All", icon: LayoutGrid },
  { id: "images", name: "Images", icon: ImageIcon },
  { id: "video", name: "Videos", icon: Video },
  { id: "cad", name: "3D & CAD", icon: Box },
];

export default function AppsPage() {
  const [activeCategory, setActiveCategory] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");

  return (
    <div className="flex flex-col h-full bg-background">
      <div className="p-4 md:p-8 max-w-6xl mx-auto w-full space-y-8">
        <div className="flex flex-wrap gap-4 items-center justify-between">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <h1 className="font-serif text-3xl">Apps</h1>
              <Badge variant="outline" className="text-[11px] uppercase tracking-wider h-5 rounded-md">Beta</Badge>
            </div>
            <p className="text-muted-foreground">
              Enhance your scenography workflow with integrated tools
            </p>
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              aria-label="Search apps"
              placeholder="Search apps"
              className="pl-9 rounded-md border-muted bg-muted/30 focus-visible:ring-1"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        </div>

        {/* Connect directory (#141): real connectors and Live link connections. */}
        <ConnectDirectory />

        {/* Featured Hero */}
        <div className="relative overflow-hidden rounded-md bg-card border lg:aspect-[21/9] flex items-center p-4 md:p-12 group transition-colors" data-testid="featured-integration">
          <div className="relative z-10 max-w-md space-y-4">
            <div className="w-12 h-12 rounded-xl bg-blue-600 flex items-center justify-center text-white font-bold text-xl shadow-lg">
              Ps
            </div>
            <div className="space-y-2">
              <h2 className="text-2xl font-semibold">Adobe Photoshop</h2>
              <p className="text-muted-foreground">Edit, stylize, and refine your concept renders with professional tools.</p>
            </div>
            <Button disabled variant="outline" className="rounded-md px-8">
              Integration unavailable
            </Button>
          </div>
          <div className="absolute right-0 top-0 w-1/2 h-full opacity-40 group-hover:opacity-60 transition-opacity">
             <div className="absolute inset-0 bg-gradient-to-l from-background to-transparent z-10" />
             <div className="w-full h-full bg-blue-500/20 blur-3xl rounded-md translate-x-1/4 translate-y-1/4" />
          </div>
        </div>

        <div className="space-y-6">
          {/* Wraps instead of scrolling with a hidden scrollbar, so no category
              is off-screen at 320 px (#154). */}
          <div className="flex flex-wrap items-center gap-2 pb-2" role="group" aria-label="App categories">
            {categories.map((category) => {
              const Icon = category.icon;
              return (
                <Button
                  key={category.id}
                  variant="outline"
                  aria-pressed={activeCategory === category.id}
                  className={`rounded-md gap-2 px-4 sm:px-6 h-10 ${
                    activeCategory === category.id ? "border-primary bg-primary/10 text-primary" : "border-transparent text-muted-foreground"
                  }`}
                  onClick={() => setActiveCategory(category.id)}
                >
                  <Icon className="h-4 w-4" />
                  {category.name}
                </Button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {/* Empty state or placeholders could go here, user said don't add apps yet */}
            <div className="col-span-full py-12 text-center space-y-2">
               <div className="w-12 h-12 rounded-md bg-muted mx-auto flex items-center justify-center">
                 <LayoutGrid className="h-6 w-6 text-muted-foreground" />
               </div>
               <p className="text-muted-foreground font-medium">Coming soon</p>
               <p className="text-xs text-muted-foreground max-w-xs mx-auto">
                 We're working on bringing your favorite creative tools directly into Scenographist.
               </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
