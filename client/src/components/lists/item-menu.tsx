import { MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { openDelete, openRename, type ListedItem } from "./item-dialogs";

/** Rename and Delete for one row or card of a list (#353). */
export function ItemMenu({ item, className }: { item: ListedItem; className?: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className={cn("h-11 w-11 shrink-0 sm:h-9 sm:w-9", className)} aria-label={`Actions for ${item.title}`}>
          <MoreHorizontal className="h-4 w-4" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem className="min-h-11 gap-3 sm:min-h-0" onSelect={() => openRename(item)}><Pencil className="h-4 w-4" aria-hidden /> Rename…</DropdownMenuItem>
        <DropdownMenuItem className="min-h-11 gap-3 text-destructive sm:min-h-0" onSelect={() => openDelete(item)}><Trash2 className="h-4 w-4" aria-hidden /> Delete…</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
