// A Gemini Notebook mind map, exported as a tree of {name, children}, as a note Obsidian can show: a Mermaid
// mind map diagram, and the same branches as an outline (which also works when the map is too big to draw).

export interface MindMapNode {
  name: string;
  children?: MindMapNode[];
}

const MAX_NODES = 50_000;
const MAX_DEPTH = 256;
/** Mermaid refuses very long diagrams; beyond this only the outline is written. */
const MAX_DIAGRAM_NODES = 400;

/** The tree, when the value has the expected shape and a sane size. */
export const readMindMap = (value: unknown): MindMapNode | null => {
  let nodes = 0;
  const read = (candidate: unknown, depth: number): MindMapNode | null => {
    if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) return null;
    const record = candidate as Record<string, unknown>;
    if (typeof record.name !== "string" || !record.name.trim() || depth > MAX_DEPTH || ++nodes > MAX_NODES) return null;
    if (record.children === undefined) return { name: record.name };
    if (!Array.isArray(record.children)) return null;
    const children: MindMapNode[] = [];
    for (const child of record.children) {
      const node = read(child, depth + 1);
      if (!node) return null;
      children.push(node);
    }
    return { name: record.name, children };
  };
  return read(value, 0);
};

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** Text inside a quoted Mermaid node: quotes and the characters Mermaid reads as syntax are written as entities. */
const diagramText = (text: string): string =>
  oneLine(text)
    .replace(/#/g, "#35;")
    .replace(/"/g, "#quot;")
    .replace(/`/g, "#96;");

export const mindMapToMarkdown = (root: MindMapNode): string => {
  const diagram: string[] = ["mindmap"];
  const outline: string[] = [];
  let count = 0;
  const walk = (node: MindMapNode, depth: number): void => {
    const id = "n" + count++;
    diagram.push("  ".repeat(depth + 1) + (depth === 0 ? id + '(("' + diagramText(node.name) + '"))' : id + '["' + diagramText(node.name) + '"]'));
    outline.push("  ".repeat(depth) + "- " + oneLine(node.name));
    for (const child of node.children ?? []) walk(child, depth + 1);
  };
  walk(root, 0);
  const parts: string[] = [];
  if (count <= MAX_DIAGRAM_NODES) parts.push("```mermaid", ...diagram, "```", "");
  parts.push(...outline, "");
  return parts.join("\n");
};
