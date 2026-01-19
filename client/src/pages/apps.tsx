import { useState } from "react";
import { Search, LayoutGrid, Image as ImageIcon, Video, Box, ExternalLink } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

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
      <div className="p-8 max-w-6xl mx-auto w-full space-y-8">
        <div className="flex items-center justify-between">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <h1 className="text-3xl font-semibold tracking-tight">Apps</h1>
              <Badge variant="outline" className="text-[10px] uppercase tracking-wider h-5 rounded-full">Beta</Badge>
            </div>
            <p className="text-muted-foreground">
              Enhance your scenography workflow with integrated tools
            </p>
          </div>
          <div className="relative w-64">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search apps"
              className="pl-9 rounded-full border-muted bg-muted/30 focus-visible:ring-1"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        </div>

        {/* Featured Hero */}
        <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-blue-500/10 via-teal-500/5 to-background border aspect-[21/9] flex items-center p-12 group hover:border-primary/20 transition-colors">
          <div className="relative z-10 max-w-md space-y-4">
            <div className="w-12 h-12 rounded-xl bg-blue-600 flex items-center justify-center text-white font-bold text-xl shadow-lg">
              Ps
            </div>
            <div className="space-y-2">
              <h2 className="text-2xl font-semibold">Adobe Photoshop</h2>
              <p className="text-muted-foreground">Edit, stylize, and refine your concept renders with professional tools.</p>
            </div>
            <Button className="rounded-full px-8 bg-foreground text-background hover:bg-foreground/90">
              View
            </Button>
          </div>
          <div className="absolute right-0 top-0 w-1/2 h-full opacity-40 group-hover:opacity-60 transition-opacity">
             <div className="absolute inset-0 bg-gradient-to-l from-background to-transparent z-10" />
             <div className="w-full h-full bg-blue-500/20 blur-3xl rounded-full translate-x-1/4 translate-y-1/4" />
          </div>
        </div>

        <div className="space-y-6">
          <div className="flex items-center gap-2 overflow-x-auto pb-2 no-scrollbar">
            {categories.map((category) => {
              const Icon = category.icon;
              return (
                <Button
                  key={category.id}
                  variant={activeCategory === category.id ? "secondary" : "ghost"}
                  className={`rounded-full gap-2 px-6 h-10 ${
                    activeCategory === category.id ? "bg-muted" : "text-muted-foreground"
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
               <div className="w-12 h-12 rounded-2xl bg-muted mx-auto flex items-center justify-center">
                 <LayoutGrid className="h-6 w-6 text-muted-foreground" />
               </div>
               <p className="text-muted-foreground font-medium">Coming soon</p>
               <p className="text-xs text-muted-foreground/60 max-w-xs mx-auto">
                 We're working on bringing your favorite creative tools directly into Scenographist.
               </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
