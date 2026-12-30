// Folders that are watched: the files of each go to its notebook as sources by themselves, each one once, when
// it is new. What is due, and how much of it fits, is worked out here, without Obsidian.

/** A folder that is watched, and the notebook its new files go to. */
export interface WatchedFolder {
  /** A folder of the vault, never the vault itself. */
  folder: string;
  notebookId: string;
  authUserId: string;
  notebookTitle: string;
  /** A file that could not be sent, with its modification time then: it is tried again once it has changed. */
  failed?: Record<string, number>;
  /** The notebook was full when files were due. Said once, and again only after there was room in between. */
  full?: boolean;
}

/** A file of the vault as the watching sees it. */
export interface WatchFile {
  path: string;
  mtime: number;
  size: number;
  /** A note is written over minutes; any other file is whole once it stops changing. */
  note: boolean;
}

/** How long a new file has to stay unchanged before it is sent. */
export const WATCH_SETTLE_MS = { note: 2 * 60_000, file: 20_000 };
/** How many files one run sends; the next run takes the rest. */
export const WATCH_BATCH = 20;
/** How often the plugin looks, when something in the folder changed or a file is still being written. */
export const WATCH_CHECK_MS = 30_000;

export const inFolder = (path: string, folder: string): boolean => folder !== "" && path.startsWith(folder + "/");

export const readWatchedFolder = (value: unknown): WatchedFolder | undefined => {
  if (typeof value !== "object" || value === null) return undefined;
  const watch = value as Partial<Record<keyof WatchedFolder, unknown>>;
  if (typeof watch.folder !== "string" || !watch.folder || typeof watch.notebookId !== "string" || !watch.notebookId || typeof watch.authUserId !== "string") return undefined;
  const failed: Record<string, number> = {};
  if (typeof watch.failed === "object" && watch.failed !== null) {
    for (const [path, mtime] of Object.entries(watch.failed)) if (typeof mtime === "number") failed[path] = mtime;
  }
  return { folder: watch.folder, notebookId: watch.notebookId, authUserId: watch.authUserId, notebookTitle: typeof watch.notebookTitle === "string" ? watch.notebookTitle : "", failed, full: watch.full === true };
};

/** The watched folders as they were saved: complete records only, and a folder once for a notebook. */
export const readWatchedFolders = (value: unknown): WatchedFolder[] => {
  const watches: WatchedFolder[] = [];
  for (const item of Array.isArray(value) ? value : []) {
    const watch = readWatchedFolder(item);
    if (watch && !watches.some((other) => sameWatch(other, watch))) watches.push(watch);
  }
  return watches;
};

/** The same folder for the same notebook. */
export const sameWatch = (a: Pick<WatchedFolder, "folder" | "notebookId">, b: Pick<WatchedFolder, "folder" | "notebookId">): boolean => a.folder === b.folder && a.notebookId === b.notebookId;

export interface WatchPlan {
  /** New files that can go now, the oldest first. */
  due: WatchFile[];
  /** New files that are empty or still being written: they are looked at again. */
  waiting: number;
  /** New files that could not be sent and have not changed since. */
  failed: number;
}

/**
 * What the folder holds that the notebook does not have yet. A file is new when it was never sent to the
 * notebook: one that was sent and changed since is not sent again, and neither is one whose source was
 * removed in Gemini Notebook.
 */
export const watchPlan = (
  files: readonly WatchFile[],
  watch: Pick<WatchedFolder, "folder" | "failed">,
  wasSent: (path: string) => boolean,
  now: number,
  settle: { note: number; file: number } = WATCH_SETTLE_MS,
): WatchPlan => {
  const plan: WatchPlan = { due: [], waiting: 0, failed: 0 };
  for (const file of files) {
    if (!inFolder(file.path, watch.folder) || wasSent(file.path)) continue;
    if (watch.failed?.[file.path] === file.mtime) plan.failed++;
    else if (file.size === 0 || now - file.mtime < (file.note ? settle.note : settle.file)) plan.waiting++;
    else plan.due.push(file);
  }
  plan.due.sort((a, b) => a.mtime - b.mtime || a.path.localeCompare(b.path));
  return plan;
};

/** How many of the due files go now: what the notebook has room for, and no more than one batch. */
export const fitting = (due: number, sources: number, limit: number | undefined, batch = WATCH_BATCH): number =>
  Math.max(0, Math.min(due, batch, limit === undefined ? batch : limit - sources));
