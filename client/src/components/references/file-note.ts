import { formatBytes } from "@/lib/format-bytes";

/** What a file is, in words: "PDF · 1.2 MB". */
export function fileNote(file: { name: string; type?: string; contentType?: string; size: number }): string {
  const type = file.contentType ?? file.type ?? "";
  const kind = type === "application/pdf" || /\.pdf$/i.test(file.name) ? "PDF" : type.startsWith("image/") ? "Picture" : "3D or CAD file";
  return `${kind} · ${formatBytes(file.size)}`;
}
