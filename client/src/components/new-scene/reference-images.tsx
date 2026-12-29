import { useRef, useState } from "react";
import { shownAccount } from "@/lib/shown-account";
import { serverReason } from "@/lib/request-reason";
import { uploadFailure } from "@/lib/upload-failure";
import { REFERENCE_IMAGE_TYPES, MAX_REFERENCE_IMAGE_BYTES, MAX_REFERENCE_TOTAL_BYTES } from "@shared/breakdown";
import type { SceneForm } from "./new-scene-sheet";
/** The brief's reference images: chosen files and sketches are uploaded the same way. */
export function useReferenceImages({ user, references, setReferences, setError }: SceneForm) {
  const [uploading, setUploading] = useState(false);
  /** The file field: Attach, beside the brief, opens it. */
  const picker = useRef<HTMLInputElement>(null);
  const upload = async (files: File[], wanted = () => true) => {
    if (files.length + references.length > 6) {
      setError("Choose up to six reference images");
      return false;
    }
    setUploading(true);
    setError("");
    try {
      if (files.reduce((total, file) => total + file.size, 0) > MAX_REFERENCE_TOTAL_BYTES)
        throw new Error("Reference images must total at most 15 MB");
      for (const file of files) {
        if (!(REFERENCE_IMAGE_TYPES as readonly string[]).includes(file.type))
          throw new Error("Use PNG, JPEG or WebP images");
        if (!file.size || file.size > MAX_REFERENCE_IMAGE_BYTES)
          throw new Error("Each reference image must be non-empty and at most 5 MB");
      }
      for (const file of files) {
        const res = await fetch("/api/assets", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": file.type, ...shownAccount(user?.id) },
          body: file,
        });
        if (!res.ok) throw await uploadFailure(res);
        const receipt = await res.json();
        if (typeof receipt?.key !== "string" || !receipt.key.trim())
          throw new Error("Upload failed: missing asset receipt");
        // Keep each acknowledged upload if a later file is interrupted, so
        // retrying that file does not discard or upload its siblings again.
        if (wanted()) setReferences((values) => [...values, receipt.key]);
      }
      return true;
    } catch (e) {
      if (wanted()) setError(e instanceof Error ? serverReason(e.message) : "Upload failed");
      return false;
    } finally {
      setUploading(false);
    }
  };
  return { references, setReferences, uploading, upload, picker };
}
export function ReferenceImages({ references, setReferences, uploading, upload, picker }: ReturnType<typeof useReferenceImages>) {
  return (
    <div
      className="border border-dashed p-3 text-muted-foreground"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        void upload(Array.from(e.dataTransfer.files));
      }}
    >
      <label>
        Reference images · {references.length}/6
        <input
          ref={picker}
          className="hidden"
          type="file"
          multiple
          accept={REFERENCE_IMAGE_TYPES.join(",")}
          disabled={uploading || references.length >= 6}
          // Emptied, so the same file can be chosen again after a failed upload.
          onChange={(e) => { const files = Array.from(e.target.files ?? []); e.target.value = ""; void upload(files); }}
        />
      </label>
      {uploading && <p role="status">Uploading images…</p>}
      {references.map((key, i) => (
        <div key={key} className="flex items-center gap-3 mt-2 text-foreground">
          <img
            alt={`Reference ${i + 1}`}
            className="h-12 w-12 object-cover"
            src={`/api/assets/${key}`}
          />
          <span>Reference {i + 1}</span>
          <button
            type="button"
            className="underline min-h-11 min-w-11 sm:min-h-6"
            onClick={() =>
              setReferences((keys) => keys.filter((k) => k !== key))
            }
          >
            Remove
          </button>
        </div>
      ))}
    </div>
  );
}
