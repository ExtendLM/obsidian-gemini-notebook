// What a list in the sidebar shows of its items: a search by title, one type of item, and an order.
// Nothing of Obsidian in here.

export type ListOrder = "original" | "newest" | "oldest" | "title";

/** What a list reads of an item to search, narrow and sort it. */
export interface Listed {
  title: string;
  type: string;
  /** When it was made, in milliseconds. Gemini Notebook does not say this for everything. */
  date?: number;
}

export interface ListView {
  query: string;
  /** "" shows every type. */
  type: string;
  order: ListOrder;
}

/**
 * The orders a list offers. By date when most of its items say when they were made; otherwise the order they
 * came in, since nothing better is known then. By title always.
 */
export const ordersFor = (items: readonly Listed[]): ListOrder[] => {
  const dated = items.filter((item) => item.date !== undefined).length;
  return dated * 2 > items.length ? ["newest", "oldest", "title"] : ["original", "title"];
};

/** The order in use: the chosen one when the list offers it, else the first one it offers. */
export const orderIn = (wanted: string | undefined, offered: readonly ListOrder[]): ListOrder => offered.find((order) => order === wanted) ?? offered[0] ?? "original";

/** How many items there are of each type, in the order the types first appear. */
export const typeCounts = <Item>(items: readonly Item[], read: (item: Item) => Listed): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const item of items) {
    const type = read(item).type;
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  return counts;
};

/**
 * How many items each folder holds, its subfolders included, by path. The vault's top folder is "" and counts
 * only what lies directly in it, since everything lies somewhere under it.
 */
export const folderCounts = (folders: readonly string[]): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const folder of folders) {
    const parts = folder === "" ? [] : folder.split("/");
    if (parts.length === 0) counts.set("", (counts.get("") ?? 0) + 1);
    for (let depth = 1; depth <= parts.length; depth++) {
      const path = parts.slice(0, depth).join("/");
      counts.set(path, (counts.get(path) ?? 0) + 1);
    }
  }
  return new Map([...counts].sort(([a], [b]) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true })));
};

/** Whether something in `folder` is shown when the list is narrowed to `chosen`: that folder or one below it. */
export const isUnderFolder = (folder: string, chosen: string): boolean => (chosen === "" ? folder === "" : folder === chosen || folder.startsWith(chosen + "/"));

/** The items a list shows: those of the type whose title has the searched words, in the chosen order. */
export const listed = <Item>(items: readonly Item[], read: (item: Item) => Listed, view: ListView): Item[] => {
  const query = view.query.trim().toLowerCase();
  const rows = items
    .map((item, index) => ({ item, index, ...read(item) }))
    .filter((row) => (!view.type || row.type === view.type) && (!query || row.title.toLowerCase().includes(query)));
  if (view.order === "title") {
    rows.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base", numeric: true }) || a.index - b.index);
  } else if (view.order === "newest" || view.order === "oldest") {
    const sign = view.order === "newest" ? -1 : 1;
    // What has no date goes last, in the order it came in.
    rows.sort((a, b) => {
      if (a.date === undefined || b.date === undefined) return (a.date === undefined ? 1 : 0) - (b.date === undefined ? 1 : 0) || a.index - b.index;
      return sign * (a.date - b.date) || a.index - b.index;
    });
  }
  return rows.map((row) => row.item);
};
