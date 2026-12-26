/** The board opened from Files as /draw?project=&file= (D9, #158): markup over that photo. */
export function photoSource(search: string): { projectId: string; fileId: string } | null {
  const params = new URLSearchParams(search);
  const projectId = params.get("project")?.trim(), fileId = params.get("file")?.trim();
  return projectId && fileId ? { projectId, fileId } : null;
}
