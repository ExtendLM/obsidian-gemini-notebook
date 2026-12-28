import type { App, TFile } from "obsidian";

/** Do not look up a citation by title. Different folders can contain notes with the same name. */
export const openCitation = async (app: App, file: TFile, quote: string): Promise<void> => {
  if (app.vault.getFileByPath(file.path) !== file) return;
  let line = 0;
  if (quote && file.extension === "md") {
    const content = await app.vault.cachedRead(file);
    const index = content.indexOf(quote.replace(/…$/, ""));
    if (index >= 0) line = content.slice(0, index).split("\n").length - 1;
  }
  await app.workspace.getLeaf(false).openFile(file, { active: true, eState: { line } });
};

/** Decorate rendered text only. Leave Markdown links, math, code and unknown references alone. */
export const linkCitationMarkers = (
  answer: HTMLElement,
  references: ReadonlyMap<number, { files: TFile[]; quote: string }>,
  open: (file: TFile, quote: string) => void,
): void => {
  if (!references.size) return;
  const doc = answer.ownerDocument;
  const walker = doc.createTreeWalker(answer, NodeFilter.SHOW_TEXT);
  const candidates: Node[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeValue?.includes("[") && !node.parentElement?.closest("a, button, code, pre, .math, .internal-embed")) candidates.push(node);
  }
  for (const node of candidates) {
    const text = node.nodeValue ?? "";
    const fragment = doc.createDocumentFragment();
    let consumed = 0;
    for (const match of text.matchAll(/\[(\d+)\]/g)) {
      const ref = references.get(Number(match[1]));
      const file = ref?.files[0];
      if (!ref || !file) continue;
      fragment.append(text.slice(consumed, match.index));
      const button = fragment.createEl("button", { cls: "extendlm-cite-link", text: match[0], attr: { "aria-label": file.path } });
      button.addEventListener("click", () => open(file, ref.quote));
      consumed = match.index + match[0].length;
    }
    if (consumed) {
      fragment.append(text.slice(consumed));
      node.parentNode?.replaceChild(fragment, node);
    }
  }
};
