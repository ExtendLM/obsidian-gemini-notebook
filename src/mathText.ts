// Gemini Notebook writes maths as \( ... \) and \[ ... \]; Obsidian renders $ ... $ and $$ ... $$.
// Code (fenced blocks and inline code) is left alone.

const convert = (text: string): string =>
  text
    .replace(/\\\[([\s\S]+?)\\\]/g, (_match, body: string) => "\n$$\n" + body.trim() + "\n$$\n")
    .replace(/\\\(([^\n]+?)\\\)/g, (_match, body: string) => "$" + body.trim() + "$");

export const normalizeMath = (markdown: string): string => {
  const parts = markdown.split(/((?:^|\n)(?:```|~~~)[\s\S]*?(?:\n(?:```|~~~)[^\n]*|$))/);
  return parts
    .map((part, index) => {
      if (index % 2 === 1) return part;
      return part
        .split(/(`+[^`\n]*`+)/)
        .map((piece, pieceIndex) => (pieceIndex % 2 === 1 ? piece : convert(piece)))
        .join("");
    })
    .join("");
};
