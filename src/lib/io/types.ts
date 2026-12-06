import type { TrajectorySource } from '#lib/trajectory/index.ts'

export interface FileInfo {
  name: string
  url: string
  label?: string // human-readable display name (falls back to name)
  type?: string
  category?: string
}

// Stable source identity for content whose logical filename may change after decompression.
export interface FileLoadMeta {
  // Original basename before decompression, suitable for rebuilding a source URL.
  source_filename: string
  // Requested URL, when content came from a URL rather than a local file.
  source_url?: string
  // The dropped File, when content came from one. Carries size and webkitRelativePath.
  file?: File
}

// Receives parsed content, its logical filename, and stable source identity.
export type FileLoadCallback = (
  content: string | ArrayBuffer,
  filename: string,
  metadata: FileLoadMeta,
) => Promise<void> | void

export type TrajectoryFileLoadCallback = (
  content: TrajectorySource,
  filename: string,
  metadata: FileLoadMeta,
) => Promise<void> | void

// Common file-load event fields separating logical names from source identity.
export interface FileLoadData extends Partial<FileLoadMeta> {
  // Logical filename used for parsing/display; do not use it to rebuild the source URL.
  filename?: string
}
