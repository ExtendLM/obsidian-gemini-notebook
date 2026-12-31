import { validFolder } from "./savedFolder";

/** One opt-in per notebook and browser account. Copies survive a folder change or a pause. */
export interface StudioDownload {
  notebookId: string;
  authUserId: string;
  enabled: boolean;
  /** Empty means the vault root. */
  folder: string;
  /** Artifact ID → saved paths, newest first. Independent of the bounded Studio job history. */
  paths: Record<string, string[]>;
}

export const readStudioDownloads = (value: unknown): StudioDownload[] => {
  const result: StudioDownload[] = [];
  if (!Array.isArray(value)) return result;
  for (const item of value as Partial<StudioDownload>[]) {
    if (!item || typeof item.notebookId !== "string" || !item.notebookId || typeof item.authUserId !== "string" || !item.authUserId) continue;
    if (typeof item.folder !== "string" || !validFolder(item.folder)) continue;
    if (result.some((entry) => entry.notebookId === item.notebookId && entry.authUserId === item.authUserId)) continue;
    const paths = Object.fromEntries(Object.entries(item.paths ?? {}).filter(([, files]) => Array.isArray(files) && files.every((path) => typeof path === "string")));
    result.push({ notebookId: item.notebookId, authUserId: item.authUserId, folder: item.folder, enabled: item.enabled === true, paths });
  }
  return result;
};

export const pathsFor = (entry: StudioDownload, id: string): string[] =>
  Object.hasOwn(entry.paths, id) ? entry.paths[id] : [];

export const parentFolder = (path: string): string => path.substring(0, path.lastIndexOf("/"));

/** Keep the latest copy for each destination, including when a previous folder is chosen again. */
export const recordDownload = (entry: StudioDownload, id: string, path: string): void => {
  const folder = parentFolder(path);
  const others = pathsFor(entry, id).filter((other) => parentFolder(other) !== folder);
  Object.defineProperty(entry.paths, id, { value: [path, ...others], enumerable: true, configurable: true, writable: true });
};

/** Follow a renamed file, destination, or ancestor folder in the vault. */
export const renameDownloads = (entries: StudioDownload[], oldPath: string, newPath: string): boolean => {
  let changed = false;
  const rename = (path: string): string => {
    if (path !== oldPath && !path.startsWith(oldPath + "/")) return path;
    changed = true;
    return newPath + path.slice(oldPath.length);
  };
  for (const entry of entries) {
    entry.folder = rename(entry.folder);
    for (const paths of Object.values(entry.paths)) {
      for (let i = 0; i < paths.length; i++) paths[i] = rename(paths[i]);
    }
  }
  return changed;
};
