/**
 * File System Access and OPFS members missing from the TypeScript 5.7 DOM lib.
 * Only the parts this app uses.
 */

interface FileSystemReadWriteOptions {
  at?: number;
}

/** Synchronous OPFS file access, available only in dedicated workers. */
interface FileSystemSyncAccessHandle {
  write(buffer: AllowSharedBufferSource, options?: FileSystemReadWriteOptions): number;
  truncate(newSize: number): void;
  getSize(): number;
  flush(): void;
  close(): void;
}

interface FileSystemFileHandle {
  createSyncAccessHandle(): Promise<FileSystemSyncAccessHandle>;
}

interface Window {
  showSaveFilePicker?: (options?: { suggestedName?: string }) => Promise<FileSystemFileHandle>;
  showDirectoryPicker?: (options?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
}
