import { useRef, useState } from "react";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConnectDirectory } from "@/components/connect/directory";
import { CONNECTORS, searchConnectors, type AppCategory, type Connector } from "@/components/connect/catalogue";
import { FilterBar } from "@/components/ui/filter-bar";

const categories: { id: AppCategory | "all"; name: string }[] = [
  { id: "all", name: "All" },
  { id: "images", name: "Images" },
  { id: "video", name: "Videos" },
  { id: "cad", name: "3D & CAD" },
];
const apps = (n: number) => `${n} ${n === 1 ? "app" : "apps"}`;

export default function AppsPage() {
  return <AppsView connectors={CONNECTORS} />;
}

export function AppsView({ connectors }: { connectors: readonly Connector[] }) {
  const [activeCategory, setActiveCategory] = useState<AppCategory | "all">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const query = searchQuery.trim();
  const shown = searchConnectors(connectors, query, activeCategory);
  const narrowed = !!query || activeCategory !== "all";
  const categoryName = categories.find((c) => c.id === activeCategory)!.name;
  const clear = () => {
    setSearchQuery("");
    setActiveCategory("all");
    search.current?.focus(); // the button that was pressed is gone
  };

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
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" aria-hidden />
            <Input
              ref={search}
              aria-label="Search apps"
              aria-describedby="apps-count"
              placeholder="Search apps"
              className="pl-9 rounded-md border-muted bg-muted/30 focus-visible:ring-1"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        </div>

        <div className="space-y-2">
          {/* One Filters button with a removable chip, the same pattern as Files,
              instead of a strip of category buttons (#154). */}
          <FilterBar
            groups={[{
              id: "category",
              label: "Category",
              groupLabel: "App categories",
              options: categories.map(({ id, name }) => ({ value: id, label: name, count: searchConnectors(connectors, query, id).length })),
              value: activeCategory,
              defaultValue: "all",
              onChange: (value) => setActiveCategory(value as AppCategory | "all"),
            }]}
            applyLabel={`Show ${apps(shown.length)}`}
            shortcutId="apps-filters"
            shortcutGroup="Apps"
            testId="apps-filters"
          />
          <p id="apps-count" role="status" className="font-mono text-xs text-muted-foreground" data-testid="apps-count">
            {narrowed ? `${shown.length} of ${apps(connectors.length)} shown` : apps(connectors.length)}
          </p>
        </div>

        {shown.length === 0 && (
          <div className="rounded-md border p-4 space-y-3" data-testid="apps-no-match">
            {connectors.length === 0 ? (
              <p>No apps are available yet.</p>
            ) : (
              <>
                <p className="break-words">
                  No apps match{query && <> “{query}”</>}{activeCategory !== "all" && <> in {categoryName}</>}.
                </p>
                <Button variant="outline" className="h-11 sm:h-9" onClick={clear}>
                  {query && activeCategory !== "all" ? "Clear search and category" : query ? "Clear search" : "Show all categories"}
                </Button>
              </>
            )}
          </div>
        )}

        {/* Connect directory (#141): real connectors and Live link connections. */}
        <ConnectDirectory connectors={shown} />

        {/* A fixed notice, not a search result (#843). */}
        <section aria-labelledby="apps-featured" className="space-y-2">
          <div>
            <h2 id="apps-featured" className="text-xl font-semibold">Featured</h2>
            <p className="text-sm text-muted-foreground">Always shown. Search and categories do not change it.</p>
          </div>
          <div className="relative overflow-hidden rounded-md bg-card border lg:aspect-[21/9] flex items-center p-4 md:p-12 group transition-colors" data-testid="featured-integration">
            <div className="relative z-10 max-w-md space-y-4">
              <div className="w-12 h-12 rounded-xl bg-blue-600 flex items-center justify-center text-white font-bold text-xl shadow-lg" aria-hidden>
                Ps
              </div>
              <div className="space-y-2">
                <h3 className="text-2xl font-semibold">Adobe Photoshop</h3>
                <p className="text-muted-foreground">Edit, stylize, and refine your concept renders with professional tools.</p>
              </div>
              <Button disabled variant="outline" className="rounded-md px-8">
                Integration unavailable
              </Button>
            </div>
            <div className="absolute right-0 top-0 w-1/2 h-full opacity-40 group-hover:opacity-60 transition-opacity" aria-hidden>
               <div className="absolute inset-0 bg-gradient-to-l from-background to-transparent z-10" />
               <div className="w-full h-full bg-blue-500/20 blur-3xl rounded-md translate-x-1/4 translate-y-1/4" />
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
