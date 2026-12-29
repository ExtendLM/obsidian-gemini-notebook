// What a source was added as, in words: Gemini Notebook says PDF, URL, YOUTUBE, DRIVE_DOC and so on.

import { t, type MessageKey } from "../i18n";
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

export const sourceTypeLabel = (key: string): string => t((KNOWN.has(key) ? "source_type_" + key : "source_type_other") as MessageKey);
