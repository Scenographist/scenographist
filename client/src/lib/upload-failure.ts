/** What to tell the person when an upload is refused: the server's own explanation, else the status. */
export async function uploadFailure(res: Response): Promise<Error> {
  const body: unknown = await res.json().catch(() => null);
  const error = body && typeof body === "object" && "error" in body ? body.error : null;
  return new Error(typeof error === "string" && error ? error : `Upload failed (${res.status})`);
}
