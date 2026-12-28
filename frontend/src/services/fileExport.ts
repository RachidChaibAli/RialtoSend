/** Delivering a stored file to the user: a chosen file or folder, or a browser download. */

/** Where a received file ends up. */
export type ExportTarget =
  | { kind: 'file'; handle: FileSystemFileHandle }
  | { kind: 'folder'; handle: FileSystemDirectoryHandle }
  | { kind: 'download' };

const MIN_DOWNLOAD_RETENTION_MS = 10 * 60 * 1000;
/** Assumed slowest speed at which the browser copies a download out of OPFS. */
const DOWNLOAD_COPY_BYTES_PER_SEC = 20 * 1024 * 1024;
const MAX_NAME_LENGTH = 200;
/** Path separators and characters that Windows, macOS or Linux reject in a file name. */
const RESERVED_NAME_CHARS = new Set(['<', '>', ':', '"', '/', '\\', '|', '?', '*']);

function isUnsafeNameChar(char: string): boolean {
  const code = char.charCodeAt(0);
  return code < 0x20 || code === 0x7f || RESERVED_NAME_CHARS.has(char);
}

/** How long a file delivered as a download stays in OPFS before it is deleted. */
export function downloadRetentionMs(sizeBytes: number): number {
  return Math.max(MIN_DOWNLOAD_RETENTION_MS, Math.ceil((sizeBytes / DOWNLOAD_COPY_BYTES_PER_SEC) * 1000));
}

function splitExtension(name: string): { base: string; ext: string } {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? { base: name.slice(0, dot), ext: name.slice(dot) } : { base: name, ext: '' };
}

/** A name that is safe to create inside a chosen folder; never a path. */
export function sanitizeFileName(name: string): string {
  const replaced = Array.from(name, (char) => (isUnsafeNameChar(char) ? '_' : char)).join('');
  let safe = replaced.trim().replace(/^\.+/, '').replace(/[. ]+$/, '');
  if (safe.length > MAX_NAME_LENGTH) {
    const { base, ext } = splitExtension(safe);
    const keptExt = ext.length < 20 ? ext : '';
    safe = base.slice(0, MAX_NAME_LENGTH - keptExt.length) + keptExt;
  }
  return safe || 'file';
}

/** `name`, or `name (n).ext` with the lowest n for which `exists` is false. */
export async function uniqueFileName(name: string, exists: (candidate: string) => Promise<boolean>): Promise<string> {
  if (!(await exists(name))) return name;
  const { base, ext } = splitExtension(name);
  for (let n = 1; ; n++) {
    const candidate = `${base} (${n})${ext}`;
    if (!(await exists(candidate))) return candidate;
  }
}

async function folderEntryExists(folder: FileSystemDirectoryHandle, name: string): Promise<boolean> {
  try {
    await folder.getFileHandle(name);
    return true;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'NotFoundError') return false;
    // TypeMismatchError: a folder with that name exists.
    if (err instanceof DOMException && err.name === 'TypeMismatchError') return true;
    throw err;
  }
}

/** Streams `file` to a chosen file or into a chosen folder, without loading it into memory. */
export async function copyToTarget(file: File, name: string, target: Exclude<ExportTarget, { kind: 'download' }>): Promise<void> {
  let destination = target.handle as FileSystemFileHandle;
  if (target.kind === 'folder') {
    const folder = target.handle;
    const safeName = await uniqueFileName(sanitizeFileName(name), (candidate) => folderEntryExists(folder, candidate));
    destination = await folder.getFileHandle(safeName, { create: true });
  }
  const writable = await destination.createWritable();
  // pipeTo closes the writable on success and aborts it on failure.
  await file.stream().pipeTo(writable);
}

/** Starts a browser download of `blob`. Returns the object URL; the caller revokes it. */
export function triggerDownload(blob: Blob, name: string): string {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  return url;
}
