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

interface CanvasCard {
  id: string;
  type: "text";
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
}

interface CanvasEdge {
  id: string;
  fromNode: string;
  fromSide: "right";
  toNode: string;
  toSide: "left";
  color: string;
}

interface BranchSize {
  height: number;
  span: number;
  children: BranchSize[];
}

/** Reserve a vertical band for each subtree, then center the parent over its children.
 * Each branch gets a Canvas palette color shared by its editable cards and connections. */
export const mindMapToCanvas = (root: MindMapNode): { nodes: CanvasCard[]; edges: CanvasEdge[] } => {
  const nodes: CanvasCard[] = [];
  const edges: CanvasEdge[] = [];
  const gap = 36;
  let next = 0;
  const newId = (): string => (++next).toString(16).padStart(16, "0");

  const measure = (node: MindMapNode): BranchSize => {
    const lines = node.name.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(line.replace(/[^\x20-\x7e]/g, "aa").length / 27)), 0);
    const height = 48 + lines * 26;
    const children = (node.children ?? []).map(measure);
    const span = Math.max(height, children.reduce((total, child) => total + child.span + gap, -gap));
    return { height, span, children };
  };
  const place = (node: MindMapNode, size: BranchSize, depth: number, middle: number, color?: string): string => {
    const id = newId();
    nodes.push({ id, type: "text", text: node.name, x: depth * 410, y: Math.round(middle - size.height / 2), width: 300, height: size.height, color });
    const total = size.children.reduce((sum, child) => sum + child.span + gap, -gap);
    let top = middle - total / 2;
    for (const [index, child] of (node.children ?? []).entries()) {
      const band = size.children[index];
      const branch = color ?? String(1 + index % 6);
      const childId = place(child, band, depth + 1, top + band.span / 2, branch);
      edges.push({ id: newId(), fromNode: id, fromSide: "right", toNode: childId, toSide: "left", color: branch });
      top += band.span + gap;
    }
    return id;
  };
  place(root, measure(root), 0, 0);
  return { nodes, edges };
};
