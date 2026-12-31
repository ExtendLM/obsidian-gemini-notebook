// Gemini Notebook needs minutes to make a Studio item. Track it across restarts and save it if requested.

import type { Artifact, ExtendLMApi, NotebookTarget } from "./mcp/api";
import type { ToolCallOptions } from "./mcp/client";
import { McpError } from "./mcp/errors";
import { isConnectionProblem } from "./messages";
import { mindMapToCanvas, mindMapToMarkdown, readMindMap } from "./mindMap";
import { parentFolder, pathsFor, recordDownload, type StudioDownload } from "./studioDownloads";
import { STUDIO_SAVE_FORMATS } from "./studioKinds";

export interface StudioJob {
  artifactId: string;
  notebookId: string;
  /** The Google account's index in the browser, as a string ("0" is a valid one). */
  authUserId: string;
  kind: string;
  title: string;
  /** The destination chosen at generation time. Null skips automatic saving, "" means the vault root. */
  folder: string | null;
  status: "generating" | "ready" | "saved" | "failed";
  /** Where it was saved. */
  path?: string;
  /** Why it failed: an error code, shown through the error texts. */
  error?: string;
  startedAt: number;
}

/** The few vault operations saving needs, so the logic runs without Obsidian in tests. */
export interface VaultFiles {
  exists(path: string): boolean;
  ensureFolder(path: string): Promise<void>;
  writeText(path: string, text: string): Promise<void>;
  writeBinary(path: string, bytes: ArrayBuffer): Promise<void>;
}

const MAX_KEPT_JOBS = 100;
type Notebook = Pick<StudioJob, "notebookId" | "authUserId">;
const sameNotebook = (a: Notebook, b: Notebook): boolean => a.notebookId === b.notebookId && a.authUserId === b.authUserId;

/** JSON export supports both Studio maps and older notes that Gemini Notebook lists as artifacts. */
export const exportedMindMap = (bytes: ArrayBuffer) => {
  let tree: unknown;
  try {
    tree = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new McpError("protocol", "Invalid mind map JSON");
  }
  const root = readMindMap(tree);
  if (!root) throw new McpError("protocol", "The mind map has an unexpected shape");
  return root;
};

/** A title as a file name: without the characters file systems and Obsidian links cannot have. */
export const safeFileName = (title: string): string =>
  title
    .replace(/[\\/:*?"<>|#^[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 120) || "Untitled";

export const freePath = (files: Pick<VaultFiles, "exists">, folder: string, name: string, extension: string): string => {
  const base = (folder ? folder + "/" : "") + name;
  if (!files.exists(base + "." + extension)) return base + "." + extension;
  for (let n = 2; ; n++) {
    const candidate = base + " " + n + "." + extension;
    if (!files.exists(candidate)) return candidate;
  }
};

export class StudioTracker {
  private checking: Promise<number> | null = null;
  private readonly saving = new Set<string>();
  private readonly downloading = new Map<StudioDownload, AbortController>();
  /** Called when an item starts or stops being saved, so its row can show that. */
  savingChanged: (() => void) | null = null;

  constructor(
    private readonly api: ExtendLMApi,
    private readonly jobs: StudioJob[],
    private readonly files: VaultFiles,
    private readonly persist: () => Promise<void>,
    private readonly targetFor: (job: Notebook) => Promise<NotebookTarget>,
    private readonly changed: (job: StudioJob) => void,
    private readonly downloads: StudioDownload[] = [],
    private readonly now: () => number = Date.now,
  ) {}

  pending(): StudioJob[] {
    return this.jobs.filter((job) => job.status === "generating");
  }

  /** Whether the item is being exported and written into the vault right now. */
  isSaving(artifactId: string): boolean {
    return this.saving.has(artifactId);
  }

  private async whileSaving<T>(artifactId: string, work: () => Promise<T>): Promise<T> {
    this.saving.add(artifactId);
    this.savingChanged?.();
    try {
      return await work();
    } finally {
      this.saving.delete(artifactId);
      this.savingChanged?.();
    }
  }

  jobFor(artifactId: string): StudioJob | undefined {
    return this.jobs.find((job) => job.artifactId === artifactId);
  }

  downloadFor(notebook: { id: string; authUserId: string }): StudioDownload | undefined {
    return this.downloads.find((entry) => entry.notebookId === notebook.id && entry.authUserId === notebook.authUserId);
  }

  /** A manual save remains the preferred file for Open. Fall back to the automatic copy. */
  savedPath(notebook: { id: string; authUserId: string }, id: string): string | undefined {
    const job = this.jobFor(id);
    if (job?.path && job.notebookId === notebook.id && job.authUserId === notebook.authUserId && this.files.exists(job.path)) return job.path;
    const entry = this.downloadFor(notebook);
    if (!entry) return undefined;
    const paths = pathsFor(entry, id);
    return paths.find((path) => parentFolder(path) === entry.folder && this.files.exists(path)) ?? paths.find((path) => this.files.exists(path));
  }

  /** Remembers an item that was just started, including its own choice of whether to save. */
  async track(target: NotebookTarget, artifactId: string, kind: string, title: string, folder: string | null): Promise<StudioJob> {
    const job: StudioJob = { artifactId, notebookId: target.notebookId, authUserId: target.authUserId, kind, title, folder, status: "generating", startedAt: this.now() };
    await this.remember(job);
    return job;
  }

  /** Keeps an entry: an item that was started here, or one made elsewhere that was saved from here. */
  async remember(job: StudioJob): Promise<void> {
    this.jobs.push(job);
    // Finished entries are history only; the oldest make room.
    while (this.jobs.length > MAX_KEPT_JOBS) {
      const done = this.jobs.findIndex((candidate) => candidate.status !== "generating");
      if (done < 0) break;
      this.jobs.splice(done, 1);
    }
    await this.persist();
  }

  /** A separate, editable copy. Keep the job's Markdown path and any existing canvas intact. */
  saveCanvas(target: NotebookTarget, map: { id: string; title: string }, folder: string): Promise<string> {
    return this.whileSaving(map.id, async () => {
      const exported = await this.api.exportArtifact(target, map.id, "mind_map", "json");
      const root = exportedMindMap(exported.bytes);
      if (folder) await this.files.ensureFolder(folder);
      const path = freePath(this.files, folder, safeFileName(map.title || root.name), "canvas");
      await this.files.writeText(path, JSON.stringify(mindMapToCanvas(root), null, 2));
      return path;
    });
  }

  /** Exports a finished item and writes it into the folder; returns the new file's path. */
  save(target: NotebookTarget, artifact: Pick<Artifact, "id" | "title" | "kind">, folder: string, call?: ToolCallOptions): Promise<string> {
    return this.whileSaving(artifact.id, async () => {
      const path = await this.write(target, artifact, folder, call);
      const entry = this.downloads.find((item) => item.enabled && sameNotebook(item, target) && item.folder === folder);
      if (entry) recordDownload(entry, artifact.id, path);
      const job = this.jobFor(artifact.id);
      if (job) {
        job.status = "saved";
        job.path = path;
        delete job.error;
      }
      if (entry || job) await this.persist();
      if (job) this.changed(job);
      return path;
    });
  }

  private async write(target: NotebookTarget, artifact: Pick<Artifact, "id" | "title" | "kind">, folder: string, call?: ToolCallOptions): Promise<string> {
    const format = STUDIO_SAVE_FORMATS[artifact.kind];
    if (!format) throw new McpError("tool", "export_not_supported", { code: "export_not_supported" });
    const exported = await this.api.exportArtifact(target, artifact.id, artifact.kind, format.format, call);
    call?.signal?.throwIfAborted();
    if (folder) await this.files.ensureFolder(folder);
    call?.signal?.throwIfAborted();
    const path = freePath(this.files, folder, safeFileName(artifact.title), format.extension);
    if (artifact.kind === "mind_map") {
      await this.files.writeText(path, mindMapToMarkdown(exportedMindMap(exported.bytes)));
    } else if (format.text) {
      await this.files.writeText(path, new TextDecoder().decode(exported.bytes));
    } else {
      await this.files.writeBinary(path, exported.bytes);
    }
    return path;
  }

  stopDownloads(entry?: StudioDownload): void {
    for (const [current, controller] of this.downloading) {
      if (entry && entry !== current) continue;
      controller.abort();
      this.downloading.delete(current);
    }
  }

  /** Scan the complete notebook, regardless of sidebar filters. A later scan retries incomplete exports. */
  async downloadAll(entry: StudioDownload): Promise<{ saved: number; failed: number } | undefined> {
    if (!entry.enabled || this.downloading.has(entry)) return;
    const controller = new AbortController();
    this.downloading.set(entry, controller);
    const { signal } = controller;
    let saved = 0;
    let failed = 0;
    try {
      const target = await this.targetFor(entry);
      if (signal.aborted) return;
      const artifacts = await this.api.artifacts(target);
      for (const artifact of artifacts) {
        if (signal.aborted) return;
        const { id, kind, lifecycle } = artifact;
        if (!id || lifecycle !== "ready" || !Object.hasOwn(STUDIO_SAVE_FORMATS, kind) || this.isSaving(id)) continue;
        if (pathsFor(entry, id).some((path) => parentFolder(path) === entry.folder && this.files.exists(path))) continue;
        const job = this.jobs.find((item) => item.artifactId === id && sameNotebook(item, entry));
        // The 30-second check owns unfinished jobs and their individual save choices.
        if (job?.status === "generating") continue;
        if (job?.path && parentFolder(job.path) === entry.folder && this.files.exists(job.path)) {
          recordDownload(entry, id, job.path);
          await this.persist();
          continue;
        }
        try {
          await this.whileSaving(id, async () => {
            const path = await this.write(target, artifact, entry.folder, { signal });
            recordDownload(entry, id, path);
            await this.persist();
          });
          saved++;
        } catch (error) {
          if (signal.aborted) return;
          if (isConnectionProblem(error) || (error instanceof McpError && error.kind !== "tool" && error.kind !== "protocol")) throw error;
          failed++;
        }
      }
      if (!signal.aborted) return { saved, failed };
    } finally {
      if (this.downloading.get(entry) === controller) this.downloading.delete(entry);
    }
  }

  /**
   * Looks at the notebooks that have items still being made and saves the ones with a destination. Returns how
   * many are still being made. Runs once at a time; a second call waits for the first.
   */
  check(): Promise<number> {
    this.checking ??= this.checkNow().finally(() => {
      this.checking = null;
    });
    return this.checking;
  }

  private async checkNow(): Promise<number> {
    const notebooks = new Map<string, StudioJob[]>();
    for (const job of this.pending()) {
      const key = job.authUserId + " " + job.notebookId;
      notebooks.set(key, [...(notebooks.get(key) ?? []), job]);
    }
    for (const jobs of notebooks.values()) {
      const first = jobs[0];
      if (!first) continue;
      const target = await this.targetFor(first);
      const artifacts = new Map((await this.api.artifacts(target)).map((artifact) => [artifact.id, artifact]));
      for (const job of jobs) {
        const artifact = artifacts.get(job.artifactId);
        if (artifact && artifact.lifecycle !== "ready" && artifact.lifecycle !== "failed") continue;
        try {
          if (!artifact) throw new McpError("tool", "artifact_not_found", { code: "artifact_not_found" });
          if (artifact.lifecycle === "failed") throw new McpError("tool", "generation_failed", { code: "generation_failed" });
          if (job.folder === null) {
            job.status = "ready";
            await this.persist();
            this.changed(job);
            continue;
          }
          await this.save(target, { id: artifact.id, kind: artifact.kind || job.kind, title: artifact.title || job.title }, job.folder);
        } catch (error) {
          job.status = "failed";
          job.error = error instanceof McpError ? (error.detail.code ?? error.kind) : "unknown";
          await this.persist();
          this.changed(job);
        }
      }
    }
    return this.pending().length;
  }
}
