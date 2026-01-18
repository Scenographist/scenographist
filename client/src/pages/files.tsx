import { useState } from "react";
import {
  Search,
  Upload,
  FolderOpen,
  FileImage,
  FileVideo,
  File,
  FileText,
  MoreHorizontal,
  Grid,
  List,
  Download,
  Trash2,
  Share2,
  Eye,
  Clock,
  HardDrive,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatDistanceToNow } from "date-fns";

type FileType = "image" | "video" | "document" | "cad" | "folder";

interface FileItem {
  id: string;
  name: string;
  type: FileType;
  size: string;
  modified: Date;
  projectName?: string;
}

const mockFiles: FileItem[] = [
  { id: "1", name: "Theater Stage Render v2.png", type: "image", size: "4.2 MB", modified: new Date(2026, 0, 17), projectName: "Theater Production" },
  { id: "2", name: "Film Set Concept.mp4", type: "video", size: "128 MB", modified: new Date(2026, 0, 16), projectName: "Sci-Fi Movie" },
  { id: "3", name: "Interior Design Brief.pdf", type: "document", size: "1.8 MB", modified: new Date(2026, 0, 15), projectName: "Modern Loft" },
  { id: "4", name: "Stage Layout.dwg", type: "cad", size: "12.4 MB", modified: new Date(2026, 0, 14), projectName: "Theater Production" },
  { id: "5", name: "Lighting Setup.png", type: "image", size: "2.1 MB", modified: new Date(2026, 0, 13) },
  { id: "6", name: "Production Notes.docx", type: "document", size: "245 KB", modified: new Date(2026, 0, 12) },
  { id: "7", name: "Set Construction Plans", type: "folder", size: "24 files", modified: new Date(2026, 0, 11) },
  { id: "8", name: "Reference Images", type: "folder", size: "156 files", modified: new Date(2026, 0, 10) },
];

const fileTypeIcons: Record<FileType, React.ComponentType<{ className?: string }>> = {
  image: FileImage,
  video: FileVideo,
  document: FileText,
  cad: File,
  folder: FolderOpen,
};

const fileTypeColors: Record<FileType, string> = {
  image: "text-blue-500",
  video: "text-purple-500",
  document: "text-orange-500",
  cad: "text-green-500",
  folder: "text-yellow-500",
};

type ViewMode = "grid" | "list";
type FilterType = "all" | "images" | "videos" | "documents" | "cad";

export default function FilesPage() {
  const [searchQuery, setSearchQuery] = useState("");
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const [filterType, setFilterType] = useState<FilterType>("all");

  const filteredFiles = mockFiles.filter((file) => {
    const matchesSearch = file.name.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesFilter = filterType === "all" || 
      (filterType === "images" && file.type === "image") ||
      (filterType === "videos" && file.type === "video") ||
      (filterType === "documents" && file.type === "document") ||
      (filterType === "cad" && file.type === "cad");
    return matchesSearch && matchesFilter;
  });

  return (
    <div className="flex flex-col h-full bg-background overflow-auto">
      <div className="p-6 max-w-6xl mx-auto w-full space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-2xl font-semibold tracking-tight">Files</h1>
            <p className="text-sm text-muted-foreground">
              Manage your project files and assets
            </p>
          </div>
          <Button className="gap-2 rounded-full" data-testid="button-upload">
            <Upload className="h-4 w-4" />
            Upload
          </Button>
        </div>

        <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between">
          <div className="relative w-full sm:w-72">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search files..."
              className="pl-9 rounded-full"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              data-testid="input-search-files"
            />
          </div>
          
          <div className="flex items-center gap-2">
            <Tabs value={filterType} onValueChange={(v) => setFilterType(v as FilterType)}>
              <TabsList className="rounded-full">
                <TabsTrigger value="all" className="rounded-full text-xs" data-testid="tab-all">All</TabsTrigger>
                <TabsTrigger value="images" className="rounded-full text-xs" data-testid="tab-images">Images</TabsTrigger>
                <TabsTrigger value="videos" className="rounded-full text-xs" data-testid="tab-videos">Videos</TabsTrigger>
                <TabsTrigger value="documents" className="rounded-full text-xs" data-testid="tab-documents">Docs</TabsTrigger>
                <TabsTrigger value="cad" className="rounded-full text-xs" data-testid="tab-cad">3D & CAD</TabsTrigger>
              </TabsList>
            </Tabs>
            
            <div className="flex items-center border rounded-full p-0.5">
              <Button
                variant={viewMode === "grid" ? "secondary" : "ghost"}
                size="icon"
                className="h-8 w-8 rounded-full"
                onClick={() => setViewMode("grid")}
                data-testid="button-view-grid"
              >
                <Grid className="h-4 w-4" />
              </Button>
              <Button
                variant={viewMode === "list" ? "secondary" : "ghost"}
                size="icon"
                className="h-8 w-8 rounded-full"
                onClick={() => setViewMode("list")}
                data-testid="button-view-list"
              >
                <List className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-4 py-2 border-b text-sm text-muted-foreground">
          <div className="flex items-center gap-2">
            <HardDrive className="h-4 w-4" />
            <span>Storage: 2.4 GB of 10 GB used</span>
          </div>
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4" />
            <span>Last synced: Just now</span>
          </div>
        </div>

        {filteredFiles.length === 0 ? (
          <div className="py-16 text-center space-y-3">
            <div className="w-16 h-16 rounded-2xl bg-muted mx-auto flex items-center justify-center">
              <FolderOpen className="h-8 w-8 text-muted-foreground" />
            </div>
            <p className="text-muted-foreground font-medium">No files found</p>
            <p className="text-xs text-muted-foreground/60">
              Try adjusting your search or filter criteria
            </p>
          </div>
        ) : viewMode === "grid" ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
            {filteredFiles.map((file) => {
              const Icon = fileTypeIcons[file.type];
              const iconColor = fileTypeColors[file.type];
              return (
                <div
                  key={file.id}
                  className="group relative border rounded-2xl p-4 hover:border-primary/30 hover:bg-muted/30 transition-colors cursor-pointer"
                  data-testid={`file-card-${file.id}`}
                >
                  <div className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 transition-opacity">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full">
                          <MoreHorizontal className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem className="gap-2">
                          <Eye className="h-4 w-4" />
                          Preview
                        </DropdownMenuItem>
                        <DropdownMenuItem className="gap-2">
                          <Download className="h-4 w-4" />
                          Download
                        </DropdownMenuItem>
                        <DropdownMenuItem className="gap-2">
                          <Share2 className="h-4 w-4" />
                          Share
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem className="gap-2 text-destructive">
                          <Trash2 className="h-4 w-4" />
                          Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                  
                  <div className="flex flex-col items-center text-center space-y-3">
                    <div className={`w-12 h-12 rounded-xl bg-muted flex items-center justify-center ${iconColor}`}>
                      <Icon className="h-6 w-6" />
                    </div>
                    <div className="w-full space-y-1">
                      <p className="text-sm font-medium truncate">{file.name}</p>
                      <p className="text-xs text-muted-foreground">{file.size}</p>
                    </div>
                    {file.projectName && (
                      <Badge variant="outline" className="text-[10px] rounded-full">
                        {file.projectName}
                      </Badge>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="border rounded-2xl divide-y">
            {filteredFiles.map((file) => {
              const Icon = fileTypeIcons[file.type];
              const iconColor = fileTypeColors[file.type];
              return (
                <div
                  key={file.id}
                  className="flex items-center gap-4 p-4 hover:bg-muted/30 transition-colors cursor-pointer"
                  data-testid={`file-row-${file.id}`}
                >
                  <div className={`w-10 h-10 rounded-xl bg-muted flex items-center justify-center shrink-0 ${iconColor}`}>
                    <Icon className="h-5 w-5" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate">{file.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {file.size} • {formatDistanceToNow(file.modified, { addSuffix: true })}
                    </p>
                  </div>
                  {file.projectName && (
                    <Badge variant="outline" className="text-[10px] rounded-full shrink-0">
                      {file.projectName}
                    </Badge>
                  )}
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full shrink-0">
                        <MoreHorizontal className="h-4 w-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem className="gap-2">
                        <Eye className="h-4 w-4" />
                        Preview
                      </DropdownMenuItem>
                      <DropdownMenuItem className="gap-2">
                        <Download className="h-4 w-4" />
                        Download
                      </DropdownMenuItem>
                      <DropdownMenuItem className="gap-2">
                        <Share2 className="h-4 w-4" />
                        Share
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem className="gap-2 text-destructive">
                        <Trash2 className="h-4 w-4" />
                        Delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
