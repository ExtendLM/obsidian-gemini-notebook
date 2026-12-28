// Native notes are linked by id, independently of uploaded sources. Only digests go into data.json.
// Conflict text stays in the review dialog. Both ends are read again before applying a choice.
import { NOTE_MAX_CHARS, type ExtendLMApi, type NotebookTarget } from "./mcp/api";
import { McpError } from "./mcp/errors";
import { fileTitle, noteToNotebookText } from "./noteText";
import { linkedPath, textDigest, type SentMap, type SentRecord } from "./sync";

export interface NoteFiles {
  read(path: string): Promise<{ content: string; mtime: number } | null>;
  create(folder: string, title: string, content: string): Promise<{ path: string; mtime: number }>;
  /** Compare and replace atomically, failing if the file has changed. */
  replace(path: string, expected: string, content: string): Promise<number>;
}

export type SyncDirection = "push" | "pull";
export interface NoteChange {
  id: string;
  path: string;
  title: string;
  state: SyncDirection | "conflict" | "missing";
  localHash?: string;
  textHash?: string;
  versions?: { local: string; remote: string };
}

export const staleNote = (): McpError => new McpError("tool", "note_stale", { code: "note_stale" });

export class LinkedNotes {
  constructor(
    private readonly api: ExtendLMApi,
    private readonly sentNotes: SentMap,
    private readonly files: NoteFiles,
    private readonly persist: () => Promise<void>,
  ) {}

  async available(target: NotebookTarget) {
    const linked = new Set(Object.values(this.sentNotes[target.notebookId] ?? {}).map((record) => record.id));
    return (await this.api.notes(target)).filter((note) => !linked.has(note.id));
  }

  async importNote(target: NotebookTarget, id: string, folder: string): Promise<string> {
    const note = await this.api.note(target, id);
    const hash = await textDigest(note.content);
    const linked = linkedPath(this.sentNotes, target.notebookId, id);
    if (linked) return linked;
    const file = await this.files.create(folder, note.title, note.content);
    const records = (this.sentNotes[target.notebookId] ??= {});
    records[file.path] = { id, mtime: file.mtime, localHash: hash, textHash: hash };
    await this.persist();
    return file.path;
  }

  async preview(target: NotebookTarget): Promise<NoteChange[]> {
    const records = this.sentNotes[target.notebookId] ?? {};
    const live = await this.api.noteIds(target);
    const changes: NoteChange[] = [];
    let adopted = false;
    for (const [path, record] of Object.entries(records)) {
      const { id } = record;
      const local = await this.files.read(path);
      if (!local || !live.has(id)) {
        changes.push({ id, path, title: fileTitle(path), state: "missing" });
        continue;
      }
      const remote = await this.api.note(target, id);
      const localHash = await textDigest(local.content);
      const textHash = await textDigest(remote.content);
      const localChanged = record.localHash !== localHash;
      const remoteChanged = record.textHash !== textHash;
      if (!localChanged && !remoteChanged) continue;
      // A legacy link with no baseline can be adopted only if the actual texts agree.
      if (local.content === remote.content || noteToNotebookText(local.content) === remote.content) {
        if (records[path] === record) {
          records[path] = { id, mtime: local.mtime, localHash, textHash };
          adopted = true;
        }
        continue;
      }
      const state = localChanged && remoteChanged ? "conflict" : localChanged ? "push" : "pull";
      const versions = state === "conflict" ? { local: local.content, remote: remote.content } : undefined;
      changes.push({ id, path, title: remote.title, state, localHash, textHash, versions });
    }
    if (adopted) await this.persist();
    return changes;
  }

  async apply(target: NotebookTarget, change: NoteChange, direction: SyncDirection): Promise<void> {
    const { id, path, state } = change;
    const records = this.sentNotes[target.notebookId];
    const record = records?.[path];
    if (!record || record.id !== id || (state !== direction && state !== "conflict")) throw staleNote();
    const remote = await this.api.note(target, id);
    const local = await this.files.read(path);
    if (!local || remote.title !== change.title || await textDigest(local.content) !== change.localHash ||
        await textDigest(remote.content) !== change.textHash || records[path] !== record) throw staleNote();

    let next: SentRecord;
    if (direction === "pull") {
      // The last sent text may have omitted Obsidian comments and flattened links. Preserve the original.
      await this.files.create("ExtendLM backups", fileTitle(path), local.content);
      const mtime = await this.files.replace(path, local.content, remote.content);
      next = { id, mtime, localHash: change.textHash, textHash: change.textHash };
    } else {
      const content = noteToNotebookText(local.content);
      if (content.length > NOTE_MAX_CHARS) throw new McpError("tool", "note_too_long", { code: "note_too_long" });
      if (state === "conflict") {
        await this.files.create("ExtendLM backups", remote.title, remote.content);
        const latest = await this.api.note(target, id);
        if (latest.content !== remote.content || latest.title !== remote.title || records[path] !== record) throw staleNote();
      }
      const updated = await this.api.updateNote(target, id, remote.title || fileTitle(path), content);
      next = { id: updated, mtime: local.mtime, localHash: change.localHash, textHash: await textDigest(content) };
    }
    if (records[path] !== record) throw staleNote();
    records[path] = next;
    await this.persist();
  }
}
