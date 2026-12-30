// What a source was added as, in words: Gemini Notebook says PDF, URL, YOUTUBE, DRIVE_DOC and so on.

import { t, type MessageKey } from "../i18n";
import type { Listed } from "../listView";
import type { NotebookSource } from "../mcp/api";

const KNOWN = new Set(["pdf", "text", "url", "markdown", "youtube", "audio", "docx", "image", "csv", "epub", "drive_doc", "drive_slides", "drive_sheets", "drive_pdf", "drive", "note"]);

/** The type a source is listed under; types the plugin has no word for share "other". */
export const sourceTypeKey = (source: Pick<NotebookSource, "kind" | "type">): string => {
  if (source.kind === "note") return "note";
  const type = source.type.trim().toLowerCase();
  if (type.startsWith("drive")) {
    // Google's own files and files kept in Drive: DRIVE_DOC, DRIVE_SLIDES, DRIVE_SHEET, DRIVE_PDF…
    const drive = ["doc", "slide", "sheet", "pdf"].find((kind) => type.startsWith("drive_" + kind));
    return drive === "slide" ? "drive_slides" : drive === "sheet" ? "drive_sheets" : drive ? "drive_" + drive : "drive";
  }
  return KNOWN.has(type) ? type : "other";
};

/** A source as a list sees it: by the title it is shown with, its type, and its date when it has one. */
export const listedSource = (source: Pick<NotebookSource, "title" | "kind" | "type" | "createdAt">): Listed => ({ title: source.title || t("notebook_untitled"), type: sourceTypeKey(source), date: source.createdAt });

const IMAGE_FILES = new Set(["avif", "bmp", "gif", "ico", "jp2", "png", "webp", "tif", "tiff", "heic", "heif", "jpeg", "jpg", "jpe"]);
const VIDEO_FILES = new Set(["3g2", "3gp", "avi", "mp4", "mpeg"]);
const NAMED_FILES = new Set(["pdf", "epub", "docx", "csv"]);

/** The type a file of the vault is listed under, by its extension: a note, a PDF, an image, a recording… */
export const fileTypeKey = (extension: string): string => {
  const ext = extension.toLowerCase();
  if (ext === "md") return "note";
  if (ext === "txt") return "text_file";
  if (NAMED_FILES.has(ext)) return ext;
  if (IMAGE_FILES.has(ext)) return "image";
  return VIDEO_FILES.has(ext) ? "video" : "audio";
};

export const fileTypeLabel = (key: string): string => (key === "text_file" ? t("file_type_text") : key === "video" ? t("file_type_video") : sourceTypeLabel(key));

export const sourceTypeLabel = (key: string): string => t((KNOWN.has(key) ? "source_type_" + key : "source_type_other") as MessageKey);
