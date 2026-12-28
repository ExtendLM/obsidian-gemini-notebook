// A note as a Gemini Notebook source: the note's own text (its properties block included), with
// [[links]] and ![[embeds]] turned into their text and %% comments %% left out. No words are added.

/** The file's name: a note without ".md", any other file with its extension. */
export const fileTitle = (path: string): string => {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name.toLowerCase().endsWith(".md") ? name.slice(0, -3) : name;
};

/** Written by ExtendLM's Export to Obsidian: sending it back would copy the notebook into itself. */
export const isExportedByExtendLM = (frontmatter: Record<string, unknown> | undefined | null): boolean =>
  !!frontmatter &&
  (typeof frontmatter.notebooklm_id === "string" || (typeof frontmatter.type === "string" && frontmatter.type.startsWith("notebooklm-")));

const linkText = (inner: string, embed: boolean): string => {
  const bar = inner.indexOf("|");
  const target = (bar >= 0 ? inner.slice(0, bar) : inner).trim();
  const alias = bar >= 0 ? inner.slice(bar + 1).trim() : "";
  const [file = "", ...anchor] = target.split("#");
  const name = fileTitle(file.trim());
  // An image's "alias" is its display size (![[photo.png|300]]).
  if (alias && !(embed && /^\d+(x\d+)?$/.test(alias))) return alias;
  const heading = anchor.join("#").trim();
  if (!heading || heading.startsWith("^")) return name || heading.replace(/^\^/, "");
  return name ? `${name} (${heading})` : heading;
};

const convertLinks = (text: string): string =>
  text.replace(/(!?)\[\[([^\]\n]+?)\]\]/g, (_match, bang: string, inner: string) => linkText(inner, bang === "!"));

/** Outside code (fenced blocks and inline code), links become text. */
const convertOutsideCode = (text: string): string => {
  let fence: string | null = null;
  return text
    .split("\n")
    .map((line) => {
      const opening = /^\s*(```+|~~~+)/.exec(line);
      const marker = opening?.[1];
      if (fence) {
        if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = null;
        return line;
      }
      if (marker) {
        fence = marker;
        return line;
      }
      return line
        .split(/(`+[^`]*`+)/)
        .map((part, index) => (index % 2 === 1 ? part : convertLinks(part)))
        .join("");
    })
    .join("\n");
};

/** Native notes may be empty. Removing all the text should clear a linked note. */
export const noteToNotebookText = (content: string): string => {
  const withoutComments = content.replace(/%%[\s\S]*?%%/g, "");
  return convertOutsideCode(withoutComments).replace(/\n{3,}/g, "\n\n").trim();
};

/** Text sources must have content. */
export const noteToSourceText = (path: string, content: string): string => noteToNotebookText(content) || fileTitle(path);
