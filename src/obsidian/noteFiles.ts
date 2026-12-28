import { normalizePath, type Vault } from "obsidian";

import { staleNote, type NoteFiles } from "../linkedNotes";
import { freePath, safeFileName } from "../studio";

export const validFolder = (folder: string): boolean =>
  !folder || folder.split("/").every((part) => !!part.trim() && !part.trim().startsWith(".") && !/[\\:*?"<>|]/.test(part));

export const noteFiles = (vault: Vault): NoteFiles => ({
  async read(path) {
    const file = vault.getFileByPath(path);
    if (!file || file.extension !== "md") return null;
    return { content: await vault.read(file), mtime: file.stat.mtime };
  },

  async create(folder, title, content) {
    if (!validFolder(folder)) throw new Error("Invalid vault folder");
    const dir = folder ? normalizePath(folder) : "";
    if (dir && !vault.getAbstractFileByPath(dir)) await vault.createFolder(dir);
    const exists = (path: string): boolean => !!vault.getAbstractFileByPath(path);
    const path = freePath({ exists }, dir, safeFileName(title), "md");
    const file = await vault.create(path, content);
    return { path: file.path, mtime: file.stat.mtime };
  },

  async replace(path, expected, content) {
    const file = vault.getFileByPath(path);
    if (!file || file.extension !== "md") throw staleNote();
    await vault.process(file, (current) => {
      if (file.path !== path || current !== expected) throw staleNote();
      return content;
    });
    return file.stat.mtime;
  },
});
