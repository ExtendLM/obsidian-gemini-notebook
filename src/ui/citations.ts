/** A citation's number in an answer as a link: what it is called and what a click does. */
export interface CitationLink {
  label: string;
  open: () => void;
}

/** Decorate rendered text only. Leave Markdown links, math, code and unknown references alone. */
export const linkCitationMarkers = (answer: HTMLElement, references: ReadonlyMap<number, CitationLink>): void => {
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
    // One number in brackets, or several: Gemini Notebook also writes "[1, 2]".
    for (const match of text.matchAll(/\[(\d+(?:\s*,\s*\d+)*)\]/g)) {
      const numbers = match[1].split(",").map((part) => Number(part.trim()));
      if (!numbers.some((number) => references.has(number))) continue;
      fragment.append(text.slice(consumed, match.index));
      // Each number becomes its own marker, so each opens its own source; one that leads nowhere stays text.
      for (const number of numbers) {
        const ref = references.get(number);
        if (!ref) {
          fragment.append("[" + number + "]");
          continue;
        }
        const button = fragment.createEl("button", { cls: "extendlm-cite-link", text: "[" + number + "]", attr: { "aria-label": ref.label } });
        button.addEventListener("click", () => ref.open());
      }
      consumed = match.index + match[0].length;
    }
    if (consumed) {
      fragment.append(text.slice(consumed));
      node.parentNode?.replaceChild(fragment, node);
    }
  }
};
