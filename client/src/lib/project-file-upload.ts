import { MAX_PROJECT_FILE_BYTES, projectFileSchema, type ProjectFile } from '@shared/files';
import { saveThumbnail } from './project-thumbnail';
const TYPES_BY_EXTENSION: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  gif: 'image/gif', pdf: 'application/pdf', stl: 'model/stl', glb: 'model/gltf-binary',
  // Stored as plain bytes: never previewed or opened on the strength of the name.
  dxf: 'application/octet-stream', dwg: 'application/octet-stream', obj: 'application/octet-stream',
  step: 'application/octet-stream', stp: 'application/octet-stream',
};
const ACCEPTED = new Set(Object.values(TYPES_BY_EXTENSION).filter(type => type !== 'application/octet-stream'));
export const PROJECT_FILE_PICKER_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,application/pdf,.stl,.glb,.dxf,.dwg,.obj,.step,.stp';
export const PROJECT_FILE_UPLOAD_TIMEOUT_MS = 300_000;
export function uploadContentType(file: { name: string; type: string }): string | null {
  if (ACCEPTED.has(file.type)) return file.type;
  return TYPES_BY_EXTENSION[file.name.split('.').pop()?.toLowerCase() ?? ''] ?? null;
}
export class ProjectFileUploadError extends Error {
  constructor(readonly kind: 'validation' | 'network' | 'cancelled' | 'timeout' | 'http' | 'receipt', message: string, readonly mayHaveCommitted: boolean) {
    super(message);
    this.name = 'ProjectFileUploadError';
  }
}
export interface ProjectFileUploadReceipt {
  file: ProjectFile;
  duplicate: boolean;
}
export interface ProjectFileUploadOptions {
  signal?: AbortSignal;
  onProgress?: (loaded: number) => void;
  timeoutMs?: number;
  /** Where the file came from, shown in the project's list. */
  origin?: 'markup' | 'sketch' | 'chat-attachment';
  /** The project file this one was made from. */
  sourceFileId?: string;
}
const uncertain = 'The server may have received this file. Retry is safe.';
/** Same raw-body API for Files and #134 references. A rejected response is not
 * proof of rollback: retry the same File to reuse its server-side content hash. */
export function uploadProjectFile(projectId: string, file: File, options: ProjectFileUploadOptions = {}): Promise<ProjectFileUploadReceipt> {
  const contentType = uploadContentType(file), timeout = options.timeoutMs ?? PROJECT_FILE_UPLOAD_TIMEOUT_MS;
  let validation: string | undefined;
  if (!projectId.trim())
    validation = 'Choose a project before uploading.';
  else if (!contentType)
    validation = "This type can't be uploaded. Use PNG, JPEG, WebP, GIF, PDF, STL, GLB, DXF, DWG, OBJ or STEP.";
  else if (file.size === 0)
    validation = 'The file is empty.';
  else if (file.size > MAX_PROJECT_FILE_BYTES)
    validation = `Larger than ${MAX_PROJECT_FILE_BYTES / 1024 / 1024} MB.`;
  else if (!Number.isFinite(timeout) || timeout <= 0)
    validation = 'Upload timeout must be a positive duration.';
  if (validation)
    return Promise.reject(new ProjectFileUploadError('validation', validation, false));
  if (options.signal?.aborted)
    return Promise.reject(new ProjectFileUploadError('cancelled', 'Cancelled before upload started.', false));
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest(), endpoint = `/api/projects/${encodeURIComponent(projectId)}/files`;
    let settled = false, sent = false;
    const cleanup = () => {
      options.signal?.removeEventListener('abort', abort);
      xhr.onload = xhr.onerror = xhr.onabort = xhr.ontimeout = null;
      xhr.upload.onprogress = null;
    };
    const fail = (error: ProjectFileUploadError) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const abort = () => {
      xhr.abort();
      // Some implementations do not dispatch abort before send().
      fail(new ProjectFileUploadError('cancelled', sent ? `Transfer cancelled. ${uncertain}` : 'Cancelled before upload started.', sent));
    };
    xhr.onload = () => {
      if (settled)
        return;
      if (xhr.status !== 200 && xhr.status !== 201) {
        let message = `Upload failed (${xhr.status}).`;
        try {
          const body = JSON.parse(xhr.responseText);
          if (typeof body.error === 'string')
            message = body.error;
          else if (typeof body.message === 'string')
            message = body.message;
        }
        catch { /* Keep safe status fallback. */ }
        fail(new ProjectFileUploadError('http', message, xhr.status === 0 || xhr.status >= 500));
        return;
      }
      try {
        const fileRecord = projectFileSchema.parse(JSON.parse(xhr.responseText));
        if (fileRecord.projectId !== projectId || fileRecord.size !== file.size || fileRecord.url !== `${endpoint}/${fileRecord.id}`)
          throw new Error('Mismatched receipt');
        settled = true;
        cleanup();
        const done = () => resolve({ file: fileRecord, duplicate: xhr.status === 200 });
        // The file is stored: a stop now only ends the wait for its small picture.
        options.signal?.addEventListener('abort', done, { once: true });
        void saveThumbnail(file, fileRecord).then(done);
      }
      catch {
        fail(new ProjectFileUploadError('receipt', `Upload confirmation was invalid. ${uncertain}`, true));
      }
    };
    xhr.onerror = () => fail(new ProjectFileUploadError('network', `Connection lost. ${uncertain}`, true));
    xhr.ontimeout = () => fail(new ProjectFileUploadError('timeout', `Upload timed out. ${uncertain}`, true));
    xhr.onabort = () => fail(new ProjectFileUploadError('cancelled', sent ? `Transfer cancelled. ${uncertain}` : 'Cancelled before upload started.', sent));
    xhr.upload.onprogress = event => {
      if (!settled) options.onProgress?.(Math.min(file.size, Math.max(0, event.loaded)));
    };
    options.signal?.addEventListener('abort', abort, { once: true });
    try {
      xhr.open('POST', endpoint);
      xhr.withCredentials = true;
      xhr.timeout = timeout;
      xhr.setRequestHeader('Content-Type', contentType!);
      xhr.setRequestHeader('X-Filename', encodeURIComponent(file.name));
      if (options.origin) xhr.setRequestHeader('X-Origin', options.origin);
      if (options.sourceFileId) xhr.setRequestHeader('X-Source-File', options.sourceFileId);
      if (options.signal?.aborted) {
        abort();
        return;
      }
      sent = true;
      xhr.send(file);
    }
    catch {
      fail(new ProjectFileUploadError('network', `Upload could not be completed. ${uncertain}`, sent));
    }
  });
}
