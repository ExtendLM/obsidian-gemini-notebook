// The controls above a list in the sidebar: a search by title, a list of types and a list of orders.

import { t, type MessageKey } from "../i18n";
import type { ListOrder, ListView } from "../listView";

const ORDER_LABELS: Record<ListOrder, MessageKey> = { original: "list_order_original", newest: "list_order_newest", oldest: "list_order_oldest", title: "list_order_title" };

export const orderLabel = (order: ListOrder): string => t(ORDER_LABELS[order]);

/** The lists of types and of orders, into a row; a change is written into `view` before `changed` runs. */
export const renderTypeAndOrder = (
  row: HTMLElement,
  options: {
    view: ListView;
    /** How many items there are in all, and of each type. */
    total: number;
    types: ReadonlyMap<string, number>;
    typeLabel: (type: string) => string;
    typeTip: string;
    orders: readonly ListOrder[];
    changed: (what: "type" | "order") => void;
    /** Another list between the two, such as the folders of a list of files. */
    between?: (row: HTMLElement) => void;
  },
): void => {
  const { view } = options;
  // The list of types is always there, also when everything is of one type: it says which type that is.
  const type = row.createEl("select", { cls: "dropdown extendlm-list-type", attr: { "aria-label": options.typeTip } });
  type.createEl("option", { value: "", text: t("studio_filter_all") + " (" + options.total + ")" });
  for (const [value, count] of options.types) type.createEl("option", { value, text: options.typeLabel(value) + " (" + count + ")" });
  type.value = view.type;
  type.addEventListener("change", () => {
    view.type = type.value;
    options.changed("type");
  });
  options.between?.(row);
  const order = row.createEl("select", { cls: "dropdown extendlm-list-order", attr: { "aria-label": t("list_order_tip") } });
  for (const value of options.orders) order.createEl("option", { value, text: orderLabel(value) });
  order.value = view.order;
  order.addEventListener("change", () => {
    view.order = order.value as ListOrder;
    options.changed("order");
  });
};

/** While a list is read from Gemini Notebook: a turning ring and a line that says what is read. */
export const renderListLoading = (container: HTMLElement, text: string): void => {
  const row = container.createDiv({ cls: "extendlm-thinking extendlm-list-loading" });
  row.createSpan({ cls: "extendlm-spinner", attr: { "aria-hidden": "true" } });
  row.createSpan({ cls: "extendlm-muted", text });
};

/** The search field of a list; what is typed is written into `view` before `changed` runs. */
export const renderSearch = (container: HTMLElement, view: ListView, changed: () => void): HTMLInputElement => {
  const search = container.createEl("input", { type: "search", cls: "extendlm-list-search-input", attr: { placeholder: t("list_search"), "aria-label": t("list_search"), spellcheck: "false" } });
  search.value = view.query;
  search.addEventListener("input", () => {
    view.query = search.value;
    changed();
  });
  return search;
};

/**
 * A list is drawn anew when something about it changes, and the search field with it: a field that was being
 * typed in gets the cursor back where it was.
 */
export const keepTyping = (before: HTMLInputElement | null, after: HTMLInputElement): void => {
  if (!before || before.ownerDocument.activeElement !== before) return;
  const at = before.selectionStart ?? after.value.length;
  after.focus();
  after.setSelectionRange(at, at);
};
