type FileChangeListener = (payload: unknown) => void;

const listeners = new Set<FileChangeListener>();
const referencesListeners = new Set<FileChangeListener>();
const libraryListeners = new Set<FileChangeListener>();
const projectsListeners = new Set<FileChangeListener>();
const brandKitsListeners = new Set<FileChangeListener>();

/** Hears every decoded external file change the coordinator receives, without a transport of its own. */
export function onExternalFileChange(listener: FileChangeListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function announceExternalFileChange(payload: unknown): void {
  for (const listener of listeners) listener(payload);
}

/** Hears `references-change` SSE events forwarded over Studio's single `/api/events` stream. */
export function onExternalReferencesChange(listener: FileChangeListener): () => void {
  referencesListeners.add(listener);
  return () => referencesListeners.delete(listener);
}

export function announceExternalReferencesChange(payload: unknown): void {
  for (const listener of referencesListeners) listener(payload);
}

/** Hears `library-change` SSE events forwarded over Studio's single `/api/events` stream. */
export function onExternalLibraryChange(listener: FileChangeListener): () => void {
  libraryListeners.add(listener);
  return () => libraryListeners.delete(listener);
}

export function announceExternalLibraryChange(payload: unknown): void {
  for (const listener of libraryListeners) listener(payload);
}

/** Hears `projects-change` SSE events forwarded over Studio's single `/api/events` stream. */
export function onExternalProjectsChange(listener: FileChangeListener): () => void {
  projectsListeners.add(listener);
  return () => projectsListeners.delete(listener);
}

export function announceExternalProjectsChange(payload: unknown): void {
  for (const listener of projectsListeners) listener(payload);
}

/** Hears `brand-kits-change` SSE events forwarded over Studio's single `/api/events` stream. */
export function onExternalBrandKitsChange(listener: FileChangeListener): () => void {
  brandKitsListeners.add(listener);
  return () => brandKitsListeners.delete(listener);
}

export function announceExternalBrandKitsChange(payload: unknown): void {
  for (const listener of brandKitsListeners) listener(payload);
}
