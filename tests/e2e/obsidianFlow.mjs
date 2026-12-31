// The plugin's whole flow in a real Obsidian, against the fake server: sign in, choose a notebook, send notes
// (new, unchanged, several, changed, as a note), ask, sources and Studio in the sidebar, settings, sign out.
//
// Needs an Obsidian that was started with --remote-debugging-port=9333 on a THROWAWAY vault with community
// plugins allowed, and "npm run build" done. The script installs the build into that vault's
// .obsidian/plugins/extendlm, so never point it at a vault you use.
//
//   node tests/e2e/obsidianFlow.mjs /path/to/throwaway/vault [devtools port, default 9333]

import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { approve, startFakeServer } from "../fakeServer.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const vault = process.argv[2];
const port = process.argv[3] || "9333";
if (!vault || !existsSync(join(vault, ".obsidian"))) {
  console.error("usage: node tests/e2e/obsidianFlow.mjs <throwaway vault folder> [devtools port]");
  process.exit(2);
}
const pluginDir = join(vault, ".obsidian", "plugins", "extendlm");
const dataFile = join(pluginDir, "data.json");
if (existsSync(dataFile)) {
  const serverUrl = JSON.parse(readFileSync(dataFile, "utf8")).serverUrl || "";
  if (!serverUrl.startsWith("http://127.0.0.1")) {
    console.error("This vault has a real ExtendLM install (its data.json does not point at a local test server). Not touching it.");
    process.exit(2);
  }
}
for (const name of ["main.js", "manifest.json", "styles.css"]) {
  if (!existsSync(join(root, name))) {
    console.error(name + " is missing: run npm run build first.");
    process.exit(2);
  }
}

const server = await startFakeServer();
mkdirSync(pluginDir, { recursive: true });
for (const name of ["main.js", "manifest.json", "styles.css"]) copyFileSync(join(root, name), join(pluginDir, name));
writeFileSync(dataFile, JSON.stringify({ serverUrl: server.resource }));
const FOLDER = "ExtendLM plugin test";
mkdirSync(join(vault, FOLDER), { recursive: true });
writeFileSync(join(vault, FOLDER, "Alpha.md"), "---\ntags: [test]\n---\n# Alpha\n\nAlpha links to [[Beta]].\n");
writeFileSync(join(vault, FOLDER, "Beta.md"), "# Beta\n\nBeta is the second note.\n");
writeFileSync(join(vault, FOLDER, "Exported.md"), "---\nnotebooklm_id: abc123\n---\nWritten by ExtendLM's export.\n");

// Obsidian's main window over the DevTools protocol.
const targets = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
const page = targets.find((target) => target.type === "page" && String(target.url).startsWith("app://obsidian.md"));
assert.ok(page, "Obsidian's main window was not found on DevTools port " + port);
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.onopen = resolve;
  socket.onerror = reject;
});
let nextId = 1;
const waiting = new Map();
socket.onmessage = (event) => {
  const reply = JSON.parse(event.data);
  waiting.get(reply.id)?.(reply);
  waiting.delete(reply.id);
};
const PRELUDE = `
  const plugin = app.plugins.plugins.extendlm;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const wait = async (fn, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) return null; await sleep(100); } };
  const docs = () => [...new Set([document, activeDocument])];
  const q = (sel) => docs().flatMap((d) => [...d.querySelectorAll(sel)]);
  const notices = () => q(".notice").map((n) => n.innerText);
  const clearNotices = () => q(".notice").forEach((n) => n.remove());
  const askInChat = async (view, text, count) => {
    const input = view.querySelector(".extendlm-input");
    input.value = text;
    view.querySelector(".extendlm-ask").click();
    // The answer appears before chat history is saved. Until the input is enabled the button cancels.
    const ready = await wait(() => !input.disabled && view.querySelectorAll(".extendlm-answer:not(.is-pending)").length === count, 30000);
    if (!ready) throw new Error("Chat did not finish turn " + count);
  };
  const FOLDER = ${JSON.stringify(FOLDER)};
  const note = (name) => app.vault.getAbstractFileByPath(FOLDER + "/" + name + ".md");
`;
/** Runs the body of an async function in Obsidian and returns what it returns (JSON). */
const inObsidian = async (body) => {
  const expression = "(async () => {" + PRELUDE + body + "})().then((value) => JSON.stringify(value === undefined ? null : value))";
  const reply = await new Promise((resolve) => {
    const id = nextId++;
    waiting.set(id, resolve);
    socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true, userGesture: true } }));
  });
  const result = reply.result || {};
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || JSON.stringify(result.exceptionDetails));
  return JSON.parse(result.result.value);
};
/** A click with the mouse at a point of Obsidian's window: it arrives the way a user's click does. */
const mouseClick = async (x, y) => {
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
    const params = { type, x, y, button: type === "mouseMoved" ? "none" : "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1 };
    await new Promise((resolve) => {
      const id = nextId++;
      waiting.set(id, resolve);
      socket.send(JSON.stringify({ id, method: "Input.dispatchMouseEvent", params }));
    });
  }
};
const journal = () => server.state.notebooks["0"][1].sources;
const step = (name) => console.log("ok  " + name);

let failed = false;
try {
  // The vault's new files have to be known to Obsidian before the plugin can open them.
  const loaded = await inObsidian(`
    app.setting.close();
    await app.plugins.loadManifests();
    if (app.plugins.plugins.extendlm) await app.plugins.disablePlugin("extendlm");
    await app.plugins.enablePlugin("extendlm");
    await wait(() => app.vault.getAbstractFileByPath(FOLDER + "/Exported.md") && app.metadataCache.getCache(FOLDER + "/Exported.md")?.frontmatter);
    const loadedPlugin = app.plugins.plugins.extendlm;
    return loadedPlugin ? { signedIn: loadedPlugin.session.isSignedIn(), commands: Object.keys(app.commands.commands).filter((id) => id.startsWith("extendlm:")).length } : null;
  `);
  assert.ok(loaded, "the plugin did not load");
  assert.equal(loaded.signedIn, false);
  assert.equal(loaded.commands, 18);
  step("plugin loads with its commands");

  const link = await inObsidian(`
    window.__extendlmSignIn = plugin.signIn();
    const input = await wait(() => q(".extendlm-sign-in-link").find((el) => el.value));
    return input ? input.value : null;
  `);
  assert.ok(link && link.startsWith(server.origin + "/oauth/authorize"), "the sign-in dialog shows no link");
  const browser = await approve(link);
  assert.match(browser.page, /You are signed in/);
  const signedIn = await inObsidian(`
    const done = await window.__extendlmSignIn;
    return { done, signedIn: plugin.session.isSignedIn(), tokenInData: JSON.stringify(plugin.settings).includes("refreshToken"), secret: (app.secretStorage.getSecret("extendlm-session") || "").length > 0 };
  `);
  assert.deepEqual(signedIn, { done: true, signedIn: true, tokenInData: false, secret: true });
  step("sign in through the browser; tokens kept in secret storage only");

  const chosen = await inObsidian(`
    await plugin.openChat();
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    // Without a notebook the middle of the sidebar offers to select one, and there is no question box.
    const select = await wait(() => view.querySelector(".extendlm-empty button.extendlm-select-notebook"));
    const before = { button: select.innerText, footer: view.querySelector(".extendlm-footer").isShown() };
    // The Google account is the one shown at the top of the sidebar: selecting a notebook asks nothing about it.
    const accountSelect = await wait(() => view.querySelector(".extendlm-account select"));
    const accountNames = [...accountSelect.options].map((option) => option.text);
    const accountInUse = accountSelect.value;
    select.click();
    const notebooks = await wait(() => { const items = q(".prompt .suggestion-item"); return items.length ? items : null; });
    const notebookNames = notebooks.map((item) => item.innerText);
    notebooks.find((item) => item.innerText.includes("Journal")).click();
    const saved = await wait(() => plugin.settings.notebook);
    await wait(() => !view.querySelector(".extendlm-select-notebook"));
    const chatButtons = view.querySelectorAll(".extendlm-chat-actions button").length;
    return { chatButtons, accountNames, accountInUse, notebookNames, saved, before, after: { button: !!view.querySelector(".extendlm-select-notebook"), footer: view.querySelector(".extendlm-footer").isShown(), empty: view.querySelector(".extendlm-empty-title")?.innerText } };
  `);
  assert.deepEqual(chosen.before, { button: "Select notebook", footer: false });
  // An empty chat offers nothing to insert or save.
  assert.equal(chosen.chatButtons, 0);
  assert.deepEqual(chosen.after, { button: false, footer: true, empty: "Ask your notebook" });
  assert.deepEqual(chosen.accountNames, ["first@example.com", "Google account 2"]);
  // The browser has account 0 selected, and "0" is a valid account.
  assert.equal(chosen.accountInUse, "0");
  assert.equal(chosen.notebookNames.length, 4);
  assert.equal(chosen.notebookNames[0], "+ New notebook…");
  assert.deepEqual(chosen.saved, { id: "nb-journal", title: "Journal", emoji: "", authUserId: "0" });
  step('select the notebook from the empty sidebar (account 0 kept as "0")');

  // Opening the selector again shows the list that was read for it: no request, and no "Loading notebooks…".
  const openSelector = `
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    clearNotices();
    const open = async () => {
      view.querySelector(".extendlm-notebook-button").click();
      const count = await wait(() => q(".prompt .suggestion-item").length || null);
      for (const bg of q(".modal-container .modal-bg")) bg.click();
      await wait(() => q(".prompt").length === 0);
      return count;
    };
    const first = await open();
    const second = await open();
    return { first, second, loading: notices().filter((text) => /Loading notebooks/.test(text)).length, notebook: plugin.settings.notebook.id };
  `;
  const listReads = server.state.calls.list_notebooks || 0;
  const reopened = await inObsidian(openSelector);
  assert.deepEqual(reopened, { first: 4, second: 4, loading: 0, notebook: "nb-journal" });
  assert.equal((server.state.calls.list_notebooks || 0) - listReads, 0, "the selector read the list of notebooks again");
  // The button next to the selector reads the list now: a notebook renamed in the browser gets its new name,
  // and the selector then shows that list without another request.
  server.state.notebooks["0"].find((notebook) => notebook.id === "nb-journal").title = "Journal 2027";
  const pressReload = `
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    clearNotices();
    const button = view.querySelector('.extendlm-chat-header [aria-label="Read the list of notebooks again"]');
    button.click();
    const said = await wait(() => notices().find((text) => /Notebook list read again/.test(text)), 15000);
    await wait(() => !button.disabled);
    return { said, label: view.querySelector(".extendlm-notebook-label").innerText, saved: plugin.settings.notebook.title, buttons: [...view.querySelectorAll(".extendlm-chat-header > button")].map((el) => el.getAttribute("aria-label")) };
  `;
  const readsBeforePress = server.state.calls.list_notebooks || 0;
  const pressed = await inObsidian(pressReload);
  assert.deepEqual(pressed, { said: "Notebook list read again: 3 notebooks.", label: "Journal 2027", saved: "Journal 2027", buttons: ["Choose notebook", "Read the list of notebooks again", "New notebook…", "Save notebook to vault"] });
  assert.equal((server.state.calls.list_notebooks || 0) - readsBeforePress, 2);
  const readsAfterPress = server.state.calls.list_notebooks || 0;
  assert.deepEqual((({ first, second }) => [first, second])(await inObsidian(openSelector)), [4, 4]);
  assert.equal((server.state.calls.list_notebooks || 0) - readsAfterPress, 0);
  server.state.notebooks["0"].find((notebook) => notebook.id === "nb-journal").title = "Journal";
  assert.equal((await inObsidian(pressReload)).label, "Journal");
  step("the notebook selector opens again without reading the notebooks again; its button reads them now");

  // A click with the mouse on a notebook in the selector selects that notebook and closes the selector.
  const clickNotebook = async (name) => {
    const at = await inObsidian(`
      const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
      view.querySelector(".extendlm-notebook-button").click();
      const item = await wait(() => q(".prompt .suggestion-item").find((el) => el.innerText.includes(${JSON.stringify(name)})));
      await sleep(300);
      const box = item.getBoundingClientRect();
      return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2), open: q(".prompt").length };
    `);
    await mouseClick(at.x, at.y);
    return inObsidian(`
      const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
      const closed = await wait(() => q(".prompt").length === 0, 5000);
      await wait(() => view.querySelector(".extendlm-notebook-label").innerText.includes(${JSON.stringify(name)}), 5000);
      const state = { closed: !!closed, label: view.querySelector(".extendlm-notebook-label").innerText, saved: plugin.settings.notebook.title };
      for (const bg of q(".modal-container .modal-bg")) bg.click();
      return state;
    `);
  };
  const clickedOther = await clickNotebook("Research");
  const clickedBack = await clickNotebook("Journal");
  assert.deepEqual([clickedOther.closed, clickedOther.saved, clickedBack.closed, clickedBack.saved], [true, "Research", true, "Journal"], "a click on a notebook did not select it and close the selector: " + JSON.stringify([clickedOther, clickedBack]));
  step("a mouse click on a notebook in the selector selects it and closes the selector");

  // The account at the top of the sidebar: switching it switches the sidebar, each account keeps its notebook,
  // and a notebook that was just selected shows its latest conversation from Gemini Notebook.
  // Its one source was added in the browser: no file of this vault stands behind it.
  server.state.notebooks["1"][0].sources.push({ id: "src-memo", title: "Memo", content: "# Memo\n\nThe launch moved to March.\n\nEverything else stays as planned." });
  server.state.chats["nb-work"] = {
    conversation_id: "conv-work",
    turns: [{ question: "Asked at work?", answer: "Yes, at work [1].", citations: [{ index: 0, citation_number: 1, source_ids: ["src-memo"], source_start: 0, source_end: 10, source_text: "The launch moved to March", answer_ranges: [] }], citation_mappings: [] }],
  };
  const switching = await inObsidian(`
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    const accountSelect = () => view.querySelector(".extendlm-account select");
    const label = () => view.querySelector(".extendlm-notebook-label").innerText;
    const questions = () => [...view.querySelectorAll(".extendlm-question")].map((el) => el.innerText);
    const use = async (id) => { const select = accountSelect(); select.value = id; select.dispatchEvent(new Event("change")); await wait(() => plugin.settings.accountId === id, 15000); await sleep(500); };
    clearNotices();
    const start = { account: accountSelect().value, notebook: label(), row: [...view.querySelectorAll(".extendlm-account-row > *")].map((el) => (el.tagName === "BUTTON" ? el.getAttribute("aria-label") : el.className)) };
    // The second account has no notebook yet: the sidebar asks to select one, and offers that account's notebooks.
    await use("1");
    const select = await wait(() => view.querySelector(".extendlm-empty button.extendlm-select-notebook"));
    const other = { account: accountSelect().value, notebook: plugin.settings.notebook ?? null, button: !!select, footer: view.querySelector(".extendlm-footer").isShown(), notice: notices().find((text) => /Google account/.test(text)) };
    select.click();
    const offered = await wait(() => { const items = q(".prompt .suggestion-item"); return items.length ? items.map((item) => item.innerText) : null; });
    // While the conversation is read the chat shows a spinner with a line that says so.
    const seen = { spinner: false, line: "" };
    const watcher = new MutationObserver(() => {
      const row = view.querySelector(".extendlm-feed .extendlm-chat-loading");
      if (row && row.querySelector(".extendlm-spinner")) { seen.spinner = true; seen.line = row.innerText.trim(); }
    });
    watcher.observe(view, { childList: true, subtree: true });
    q(".prompt .suggestion-item").find((item) => item.innerText.includes("Work")).click();
    await wait(() => plugin.settings.notebook && plugin.settings.notebook.id === "nb-work");
    // No click on "Restore": the conversation the browser holds for the notebook is there.
    const loaded = await wait(() => (questions().length ? questions() : null), 20000);
    await wait(() => plugin.savedChat("nb-work").turns.length === 1, 15000);
    watcher.disconnect();
    const work = { spinner: seen, spinnersLeft: view.querySelectorAll(".extendlm-chat-loading").length, saved: plugin.settings.notebook, loaded, answers: view.querySelectorAll(".extendlm-answer:not(.is-pending)").length, kept: plugin.savedChat("nb-work").turns.length, modals: q(".modal").length, restoredNotice: notices().some((text) => /Loaded/.test(text)) };
    // The citation's number is a link although its source is not from this vault: a click shows the cited text.
    const marker = view.querySelector(".extendlm-answer-text button.extendlm-cite-link");
    const cited = { label: marker ? marker.getAttribute("aria-label") : null, title: null, passage: null, inVault: null };
    if (marker) {
      marker.click();
      const shown = await wait(() => q(".modal.extendlm-citation-modal")[0], 15000);
      cited.title = shown ? shown.querySelector(".modal-title").innerText : null;
      cited.passage = shown ? shown.querySelector(".extendlm-cited-quote").innerText : null;
      cited.inVault = shown ? (shown.querySelector(".extendlm-cited-vault")?.innerText ?? null) : null;
      for (const bg of q(".modal-container .modal-bg")) bg.click();
      await wait(() => q(".modal.extendlm-citation-modal").length === 0);
    }
    // Back to the first account: the notebook it had is in use again, with its own (empty) chat.
    await use("0");
    const back = { account: accountSelect().value, notebook: label(), saved: plugin.settings.notebook.id, questions: questions().length };
    await use("1");
    const again = { notebook: label(), questions: await wait(() => (questions().length ? questions() : null), 15000) };
    await use("0");
    return { start, other, offered, work, cited, back, again, end: [plugin.settings.accountId, plugin.settings.notebook.id] };
  `);
  assert.deepEqual(switching.start, { account: "0", notebook: "Journal", row: ["extendlm-account", "Read the Google accounts and notebooks from your browser again", "Gemini Notebook limits and usage", "Plugin settings"] });
  assert.deepEqual(switching.other, { account: "1", notebook: null, button: true, footer: false, notice: "Google account: Google account 2" });
  // Only the second account's notebook is offered, after the entry that makes a new one.
  assert.deepEqual([switching.offered.length, switching.offered[0], switching.offered[1].startsWith("Work")], [2, "+ New notebook…", true]);
  assert.deepEqual(switching.work, { spinner: { spinner: true, line: "Loading the chat from Gemini Notebook…" }, spinnersLeft: 0, saved: { id: "nb-work", title: "Work", emoji: "", authUserId: "1" }, loaded: ["Asked at work?"], answers: 1, kept: 1, modals: 0, restoredNotice: false });
  // Not from this vault: no location is named.
  assert.deepEqual(switching.cited, { label: "Memo", title: "Memo", passage: "The launch moved to March", inVault: null });
  assert.deepEqual(switching.back, { account: "0", notebook: "Journal", saved: "nb-journal", questions: 0 });
  assert.deepEqual(switching.again, { notebook: "Work", questions: ["Asked at work?"] });
  assert.deepEqual(switching.end, ["0", "nb-journal"]);
  // The button reads the browser's accounts again: one that was signed in since is listed, and gone when it signs out.
  server.state.users.push({ auth_user_id: "2", is_selected: false, email: "third@example.com" });
  const reread = await inObsidian(`
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    const names = () => [...view.querySelectorAll(".extendlm-account select option")].map((option) => option.text);
    const before = names();
    view.querySelector(".extendlm-account-row button").click();
    await wait(() => names().length === 3, 15000);
    return { before, after: names(), inUse: view.querySelector(".extendlm-account select").value };
  `);
  server.state.users.pop();
  const rereadBack = await inObsidian(`
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    const names = () => [...view.querySelectorAll(".extendlm-account select option")].map((option) => option.text);
    view.querySelector(".extendlm-account-row button").click();
    await wait(() => names().length === 2, 15000);
    return names();
  `);
  delete server.state.chats["nb-work"];
  assert.deepEqual(reread, { before: ["first@example.com", "Google account 2"], after: ["first@example.com", "Google account 2", "third@example.com"], inUse: "0" });
  assert.deepEqual(rereadBack, ["first@example.com", "Google account 2"]);
  // The button also had the lists of notebooks forgotten: the selector reads the account's list anew, once.
  const readsAfterReload = server.state.calls.list_notebooks || 0;
  const afterReload = await inObsidian(openSelector);
  const readsForOneOpening = (server.state.calls.list_notebooks || 0) - readsAfterReload;
  assert.deepEqual([afterReload.first, afterReload.second], [4, 4]);
  // Three notebooks, two to a page: one reading of the list is two calls, for the first opening only.
  assert.equal(readsForOneOpening, 2);
  step("the account at the top of the sidebar switches the sidebar; a selected notebook loads its latest conversation");

  // A new notebook: the dialog stays open with a spinner while Gemini Notebook makes it, then a message says
  // that it was made. It is in the selector at once, without the list being read again.
  const created = await inObsidian(`
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    const use = async (id) => { const select = view.querySelector(".extendlm-account select"); select.value = id; select.dispatchEvent(new Event("change")); await wait(() => plugin.settings.accountId === id, 15000); await sleep(500); };
    const listReads = async () => (await requestUrl({ url: ${JSON.stringify(server.origin)} + "/__state" })).json.calls.list_notebooks || 0;
    const offered = async () => {
      view.querySelector(".extendlm-notebook-button").click();
      const names = await wait(() => { const items = q(".prompt .suggestion-item"); return items.length ? items.map((item) => item.innerText.split("·")[0].trim()) : null; });
      for (const bg of q(".modal-container .modal-bg")) bg.click();
      await wait(() => q(".prompt").length === 0);
      return names;
    };
    await use("1");
    const before = await offered();
    const readsBefore = await listReads();
    clearNotices();
    view.querySelector('.extendlm-chat-header [aria-label="New notebook…"]').click();
    const dialog = await wait(() => q(".modal").find((modal) => modal.querySelector(".modal-title")?.innerText === "New notebook"), 15000);
    const input = dialog.querySelector(".extendlm-prompt-input");
    input.value = "Plans";
    input.dispatchEvent(new Event("input"));
    const seen = { spinner: false, line: "", waiting: false };
    const watcher = new MutationObserver(() => {
      if (!dialog.querySelector(".extendlm-prompt-status .extendlm-spinner")) return;
      seen.spinner = true;
      seen.line = dialog.querySelector(".extendlm-prompt-status").innerText.trim();
      seen.waiting = input.disabled && [...dialog.querySelectorAll("button")].filter((button) => button.innerText).every((button) => button.disabled);
    });
    watcher.observe(dialog, { childList: true, subtree: true });
    [...dialog.querySelectorAll("button")].find((button) => button.innerText === "Create").click();
    const message = await wait(() => q(".modal.extendlm-message")[0], 30000);
    watcher.disconnect();
    const said = { title: message.querySelector(".modal-title").innerText, text: message.querySelector("p").innerText, promptGone: !q(".modal").some((modal) => modal.querySelector(".modal-title")?.innerText === "New notebook") };
    [...message.querySelectorAll("button")].find((button) => button.innerText === "OK").click();
    await wait(() => q(".modal").length === 0);
    const inUse = { title: plugin.settings.notebook.title, account: plugin.settings.notebook.authUserId, label: view.querySelector(".extendlm-notebook-label").innerText, toasts: notices().filter((text) => /^Notebook: /.test(text)).length };
    const after = await offered();
    const reads = (await listReads()) - readsBefore;
    await use("0");
    return { before, seen, said, inUse, after, reads, end: plugin.settings.notebook.id };
  `);
  assert.deepEqual(created.before, ["+ New notebook…", "Work"]);
  assert.deepEqual(created.seen, { spinner: true, line: "Creating the notebook…", waiting: true });
  assert.deepEqual(created.said, { title: "Notebook created", text: "“Plans” was created in Gemini Notebook and is now the notebook in use.", promptGone: true });
  assert.deepEqual(created.inUse, { title: "Plans", account: "1", label: "Plans", toasts: 0 });
  assert.deepEqual([created.after, created.reads, created.end], [["+ New notebook…", "Plans", "Work"], 0, "nb-journal"]);
  assert.ok(server.state.notebooks["1"].some((notebook) => notebook.title === "Plans"), "the notebook was not made on the server");
  step("a new notebook: the dialog waits with a spinner, a message says it was made, and the selector has it");

  const sendCurrent = `
    clearNotices();
    await app.workspace.getLeaf(false).openFile(note("Alpha"));
    await sleep(300);
    app.commands.executeCommandById("extendlm:send-current-note");
    return await wait(() => notices().find((text) => /Alpha/.test(text)), 30000);
  `;
  assert.match(await inObsidian(sendCurrent), /^Sent “Alpha” to “Journal”/);
  assert.deepEqual(journal().map((source) => [source.title, source.content]), [["Alpha", "---\ntags: [test]\n---\n# Alpha\n\nAlpha links to Beta."]]);
  step("send the current note (links sent as text)");

  assert.match(await inObsidian(sendCurrent), /already in “Journal” and has not changed/);
  assert.equal(journal().length, 1);
  step("an unchanged note is not sent again");

  const batch = await inObsidian(`
    clearNotices();
    const files = app.vault.getMarkdownFiles().filter((file) => file.path.startsWith(FOLDER + "/"));
    const sending = plugin.sendFiles(files);
    const confirm = await wait(() => q(".modal .mod-cta")[0]);
    const question = q(".modal")[0].innerText;
    confirm.click();
    await sending;
    return { count: files.length, question, summary: notices().find((text) => /added/.test(text)) };
  `);
  assert.equal(batch.count, 3);
  assert.match(batch.question, /Send 2 files to “Journal”/);
  assert.match(batch.summary, /1 added, 0 updated, 1 unchanged/);
  assert.match(batch.summary, /1 exported by ExtendLM skipped/);
  assert.deepEqual(journal().map((source) => source.title), ["Alpha", "Beta"]);
  step("send several notes: asks first, skips the exported note");

  const cancelled = await inObsidian(`
    await app.vault.modify(note("Alpha"), (await app.vault.read(note("Alpha"))) + "\\nA new line.\\n");
    await sleep(300);
    const sending = plugin.sendFiles([note("Alpha")]);
    const modal = await wait(() => q(".modal").find((m) => m.querySelector(".extendlm-replacements")));
    const text = modal.innerText;
    [...modal.querySelectorAll("button")].find((b) => b.innerText === "Cancel").click();
    await sending;
    return text;
  `);
  assert.match(cancelled, /Replace a source in “Journal”/);
  assert.match(cancelled, /Alpha/);
  assert.ok(!journal().find((source) => source.title === "Alpha").content.includes("A new line."));
  step("cancel a replacement without changing the notebook");

  const changed = await inObsidian(`
    clearNotices();
    app.commands.executeCommandById("extendlm:send-current-note");
    (await wait(() => q(".modal .mod-cta").find((b) => b.innerText === "Send and replace"))).click();
    return await wait(() => notices().find((text) => /Alpha/.test(text)), 30000);
  `);
  assert.match(changed, /^Updated “Alpha” in “Journal”/);
  assert.equal(journal().length, 2);
  assert.ok(journal().find((source) => source.title === "Alpha").content.endsWith("A new line."));
  step("a changed note replaces its source");

  const asNote = await inObsidian(`
    clearNotices();
    app.commands.executeCommandById("extendlm:send-current-note-as-note");
    return await wait(() => notices().find((text) => /Alpha/.test(text)), 30000);
  `);
  assert.match(asNote, /^Added “Alpha” to the notes of “Journal”/);
  assert.deepEqual(server.state.notebooks["0"][1].notes.map((item) => item.title), ["Alpha"]);
  assert.equal(journal().length, 2);
  step("send the current note as a note (sources untouched)");

  const chat = await inObsidian(`
    clearNotices();
    await plugin.openChat();
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    await askInChat(view, "What do my notes say?", 1);
    await askInChat(view, "And then?", 2);
    return {
      header: view.querySelector(".extendlm-notebook-label").innerText,
      answers: [...view.querySelectorAll(".extendlm-answer-text")].map((el) => el.innerText.trim()),
      citations: [...view.querySelectorAll(".extendlm-citation")].map((el) => el.textContent),
      errors: view.querySelectorAll(".extendlm-answer.is-error").length,
    };
  `);
  assert.equal(chat.header, "Journal");
  assert.equal(chat.errors, 0);
  assert.equal(chat.answers.length, 2);
  assert.match(chat.answers[0], /What do my notes say\? \[1\]/);
  assert.match(chat.citations[0], /\[1\] /);
  assert.equal(server.state.questions[0].conversation_id, null);
  assert.ok(server.state.questions[1].conversation_id, "the follow-up did not continue the conversation");
  step("ask in the sidebar, with citations and a follow-up");

  // A question that was asked stays in sight: while it is answered the status area gains a line and the chat
  // loses that much room, and the chat follows its end. A reader who scrolled up is left where they are.
  const following = await inObsidian(`
    const chatView = app.workspace.getLeavesOfType("extendlm-chat")[0].view;
    const view = chatView.contentEl;
    const feed = view.querySelector(".extendlm-feed");
    const fromEnd = () => Math.round(feed.scrollHeight - feed.clientHeight - feed.scrollTop);
    const startCount = chatView.turnCount;
    const startNodes = new Set([...feed.children]);
    const out = {};
    try {
      // enough waiting turns to fill the chat, as asking adds them
      for (let i = 0; i < 14; i++) chatView.addTurn("Filling the chat " + (i + 1));
      out.overflows = feed.scrollHeight > feed.clientHeight + 100;
      out.afterAsk = fromEnd();
      const roomBefore = feed.clientHeight;
      plugin.setActivity("Thinking…");
      await sleep(250);
      out.roomLost = roomBefore - feed.clientHeight > 5;
      out.whileThinking = fromEnd();
      // the waiting bubble grows into an answer
      const last = [...feed.querySelectorAll(".extendlm-answer")].pop();
      last.createDiv({ text: "A long answer. ".repeat(200) });
      await sleep(250);
      out.afterAnswerGrew = fromEnd();
      plugin.setActivity(null);
      await sleep(250);
      // the reader scrolls up to read: the next change does not pull them down
      feed.scrollTop = 0;
      await sleep(150);
      plugin.setActivity("Thinking…");
      await sleep(250);
      out.readerStays = feed.scrollTop === 0;
    } finally {
      plugin.setActivity(null);
      for (const node of [...feed.children]) if (!startNodes.has(node)) node.remove();
      chatView.turnCount = startCount;
      feed.scrollTop = feed.scrollHeight;
    }
    await sleep(150);
    return out;
  `);
  assert.deepEqual(following, { overflows: true, afterAsk: 0, roomLost: true, whileThinking: 0, afterAnswerGrew: 0, readerStays: true });
  step("the chat stays at its end while a question is answered, and leaves a reader who scrolled up alone");

  // "Insert into note" puts the question above its answer, as a callout. A note that already has the answer
  // is asked about first; cancelling leaves the note as it is.
  const chatReadsBeforeInsert = server.state.calls.get_last_notebook_chat || 0;
  const inserting = await inObsidian(`
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    const turn = plugin.savedChat(plugin.settings.notebook.id).turns[0];
    const target = await app.vault.create("Insert target.md", "Before.");
    await app.workspace.getLeaf(false).openFile(target);
    await sleep(400);
    const editor = app.workspace.getMostRecentLeaf(app.workspace.rootSplit).view.editor;
    // the cursor at the end of a line that has text: the callout still starts on a line of its own
    editor.setCursor(0, "Before.".length);
    const press = () => [...view.querySelectorAll(".extendlm-answer-actions")][0].querySelector("button:nth-of-type(2)");
    const label = press().innerText;
    const hint = press().getAttribute("title");
    const count = () => editor.getValue().split(turn.answer.trim()).length - 1;
    const dialog = () => wait(() => q(".modal").find((modal) => modal.querySelector(".modal-title")?.innerText === "Insert again?"), 10000);
    const button = (modal, text) => [...modal.querySelectorAll("button")].find((item) => item.innerText === text);
    clearNotices();
    press().click();
    await wait(() => count() === 1, 10000);
    const first = { text: editor.getValue(), notice: notices().find((text) => /Inserted into/.test(text)), asked: q(".modal").length };
    // again: asked, and Cancel inserts nothing
    press().click();
    let modal = await dialog();
    const asked = { text: modal.querySelector("p").innerText, buttons: [...modal.querySelectorAll("button")].map((item) => item.innerText).filter(Boolean) };
    button(modal, "Cancel").click();
    await wait(() => q(".modal").length === 0, 10000);
    await sleep(300);
    const afterCancel = count();
    // again, and this time it is meant
    press().click();
    modal = await dialog();
    button(modal, "Insert again").click();
    await wait(() => count() === 2, 10000);
    const afterConfirm = count();
    // The tab shows another note before its file goes: a tab whose file is deleted moves by itself, later.
    await app.workspace.getLeaf(false).openFile(note("Alpha"));
    await app.vault.delete(target);

    // The whole conversation: the two buttons above the question field. "Insert entire chat into note" puts every
    // question with its answer into the note, in order, and asks before doing so a second time.
    const turns = plugin.savedChat(plugin.settings.notebook.id).turns;
    const row = view.querySelector(".extendlm-chat-actions");
    const whole = { hint: [...row.querySelectorAll("button")][0].getAttribute("title"), buttons: [...row.querySelectorAll("button")].map((item) => item.innerText.trim()), aboveInput: !!(row.compareDocumentPosition(view.querySelector(".extendlm-input")) & Node.DOCUMENT_POSITION_FOLLOWING), turns: turns.length };
    const all = await app.vault.create("Insert chat.md", "");
    await app.workspace.getLeaf(false).openFile(all);
    await sleep(400);
    const allEditor = app.workspace.getMostRecentLeaf(app.workspace.rootSplit).view.editor;
    const callouts = () => allEditor.getValue().split("> [!question]").length - 1;
    const rowButton = (text) => [...row.querySelectorAll("button")].find((item) => item.innerText.trim() === text);
    clearNotices();
    rowButton("Insert entire chat into note").click();
    await wait(() => callouts() === turns.length, 10000);
    whole.inserted = { callouts: callouts(), inOrder: turns.every((item, index) => index === 0 || allEditor.getValue().indexOf(item.answer.trim()) > allEditor.getValue().indexOf(turns[index - 1].answer.trim())), startsWith: allEditor.getValue().startsWith("> [!question]\\n> " + turns[0].question), asked: q(".modal").length };
    rowButton("Insert entire chat into note").click();
    modal = await dialog();
    whole.again = modal.querySelector("p").innerText;
    button(modal, "Cancel").click();
    await wait(() => q(".modal").length === 0, 10000);
    await sleep(300);
    whole.afterCancel = callouts();
    // "Save entire chat" is the saving of the conversation as a note: it asks where the note goes.
    rowButton("Save entire chat").click();
    const saving = await wait(() => q(".modal").find((item) => item.querySelector(".modal-title")), 10000);
    whole.saveDialog = saving ? saving.querySelector(".modal-title").innerText : null;
    for (const bg of q(".modal-container .modal-bg")) bg.click();
    await wait(() => q(".modal").length === 0, 10000);
    await app.workspace.getLeaf(false).openFile(note("Alpha"));
    await app.vault.delete(all);
    return { label, hint, question: turn.question, answer: turn.answer.trim(), first, asked, afterCancel, afterConfirm, whole };
  `);
  assert.equal(inserting.label, "Insert into note");
  // Both buttons say, on hover, where the chat goes.
  assert.equal(inserting.hint, "Inserts the question and its answer at the cursor of the open note. In reading view it is added at the end of the note. Selected text is replaced.");
  assert.ok(inserting.first.text.startsWith("Before.\n\n> [!question]\n> " + inserting.question + "\n\n" + inserting.answer + "\n\n[1] [["), "the note has no question above the answer: " + inserting.first.text.slice(0, 200));
  assert.deepEqual([inserting.first.notice, inserting.first.asked], ["Inserted into “Insert target”.", 0]);
  assert.deepEqual(inserting.asked, { text: "“Insert target” already has this answer. Insert it once more?", buttons: ["Insert again", "Cancel"] });
  assert.deepEqual([inserting.afterCancel, inserting.afterConfirm], [1, 2]);
  assert.deepEqual(inserting.whole, {
    hint: "Inserts every question and answer at the cursor of the open note. In reading view they are added at the end of the note. Selected text is replaced.",
    buttons: ["Insert entire chat into note", "Save entire chat"],
    aboveInput: true,
    turns: 2,
    inserted: { callouts: 2, inOrder: true, startsWith: true, asked: 0 },
    again: "“Insert chat” already has answers of this chat. Insert the whole chat anyway?",
    afterCancel: 2,
    saveDialog: "Save chat as a note",
  });
  // A short conversation is all in the sidebar: nothing is read for its entire chat.
  assert.equal((server.state.calls.get_last_notebook_chat || 0) - chatReadsBeforeInsert, 0);
  step("insert an answer or the entire chat into a note with the questions; a second time asks first");

  // A citation shows the text it stands for, and says where its source is in the vault. Only that: the source
  // is not read, and no note is opened, so the file that is open stays open.
  const sourceReads = server.state.calls.get_notebook_source || 0;
  const jump = await inObsidian(`
    const marker = q(".extendlm-answer-text button.extendlm-cite-link")[0];
    await app.workspace.getLeaf(false).openFile(note("Exported"));
    const before = app.workspace.getActiveFile().path;
    marker.click();
    const shown = await wait(() => q(".modal.extendlm-citation-modal")[0], 15000);
    await sleep(300);
    const viewer = {
      label: marker.textContent,
      tip: marker.getAttribute("aria-label"),
      heading: shown.querySelector(".extendlm-section-label").innerText,
      passage: shown.querySelector(".extendlm-cited-quote").innerText,
      inVault: shown.querySelector(".extendlm-cited-vault")?.innerText ?? null,
      buttons: [...shown.querySelectorAll(".modal-content button")].map((button) => button.innerText),
      sourceText: shown.querySelectorAll(".extendlm-source-text, .markdown-rendered").length,
    };
    // Copy puts the cited text on the clipboard; Close closes the dialog.
    clearNotices();
    const press = (label) => [...shown.querySelectorAll(".modal-content button")].find((button) => button.innerText === label).click();
    press("Copy");
    viewer.copied = !!(await wait(() => notices().find((text) => text === "Copied."), 10000));
    viewer.clipboard = await navigator.clipboard.readText().catch(() => "unreadable");
    press("Close");
    viewer.closed = !!(await wait(() => q(".modal.extendlm-citation-modal").length === 0, 10000));
    return { ...viewer, before, after: app.workspace.getActiveFile().path };
  `);
  const citedFile = FOLDER + "/" + journal()[0].title + ".md";
  assert.deepEqual(jump, {
    label: "[1]",
    tip: citedFile,
    heading: "Cited passage",
    passage: "quoted text",
    inVault: "This source is in your vault: " + citedFile,
    buttons: ["Copy", "Close"],
    sourceText: 0,
    copied: true,
    clipboard: "quoted text",
    closed: true,
    before: FOLDER + "/Exported.md",
    after: FOLDER + "/Exported.md",
  });
  assert.equal((server.state.calls.get_notebook_source || 0) - sourceReads, 0, "the citation read its source");
  step("click an answer citation to see the cited text, without reading its source or opening its vault file");

  const panels = await inObsidian(`
    clearNotices();
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    const status = await wait(() => view.querySelector(".extendlm-status.is-connected .extendlm-status-text")?.innerText);
    const tab = (id) => view.querySelector('.extendlm-tab[data-tab="' + id + '"]');
    const shownPanes = () => [...view.querySelectorAll(".extendlm-pane")].filter((pane) => !pane.classList.contains("is-hidden")).length;
    tab("sources").click();
    const sources = await wait(() => { const rows = [...view.querySelectorAll(".extendlm-source")]; return rows.length ? rows.map((row) => row.innerText.replace(/\\s+/g, " ").trim()) : null; });
    const panesOnSources = shownPanes();
    // One source is switched off: the next question is limited to the others.
    view.querySelector(".extendlm-source input").click();
    await sleep(300);
    tab("chat").click();
    await askInChat(view, "Only some sources?", 3);
    const chatRow = { languageChoice: view.querySelectorAll(".extendlm-chat-language").length, maxLength: view.querySelector(".extendlm-input").maxLength };
    tab("sources").click();
    (await wait(() => view.querySelector(".extendlm-source input"))).click();
    await sleep(300);
    // A mind map is started from the Studio section and saved once it is ready.
    await plugin.generate({ info: { kind: "mind_map", tool: "generate_mind_map", options: [], promptRequired: false, icon: "git-fork" }, options: {}, prompt: "", language: "en", folder: FOLDER });
    const pendingText = await wait(() => view.querySelector(".extendlm-status-activity")?.innerText);
    await plugin.checkStudio();
    await plugin.checkStudio();
    const job = plugin.settings.jobs[plugin.settings.jobs.length - 1];
    const saved = job.path ? await app.vault.adapter.read(job.path) : "";
    tab("studio").click();
    const artifacts = await wait(() => { const rows = [...view.querySelectorAll(".extendlm-artifact-title")]; return rows.length ? rows.map((row) => row.innerText) : null; });
    const tabs = [...view.querySelectorAll(".extendlm-tab")].map((button) => button.innerText.replace(/\\s+/g, " ").trim());
    const kinds = view.querySelectorAll(".extendlm-kind").length;
    const panesOnStudio = shownPanes();
    tab("chat").click();
    return { status, sources, pendingText, job: { status: job.status, path: job.path }, saved, artifacts, tabs, kinds, panes: [panesOnSources, panesOnStudio, shownPanes()], chatRow, remembered: plugin.settings.outputLanguage };
  `);
  assert.equal(panels.status, "Connected to your browser");
  assert.equal(panels.sources.length, 3);
  assert.ok(panels.sources.some((row) => row.endsWith("Note")), "the note is not marked in the source list");
  // Two sources and a note are listed and one source is off: only the other source is named, never the note.
  assert.equal(server.state.questions[2].source_ids.length, 1);
  // The chat has no language choice: a question goes to the notebook exactly as it was written.
  assert.deepEqual(panels.chatRow, { languageChoice: 0, maxLength: 10000 });
  assert.equal(server.state.questions[2].question, "Only some sources?");
  // The mind map above was made in English: that is where the next Generate dialog starts.
  assert.equal(panels.remembered, "en");
  assert.match(panels.pendingText, /1 Studio item is being made/);
  assert.equal(panels.job.status, "saved");
  assert.match(panels.job.path, /^ExtendLM plugin test\/.+\.md$/);
  assert.ok(panels.saved.includes("mindmap") && panels.saved.includes("- First branch"), "the mind map note has no diagram or outline");
  assert.equal(panels.artifacts.length, 1);
  assert.deepEqual(panels.tabs, ["Sources 3", "Chat", "Studio 1"]);
  assert.equal(panels.kinds, 8);
  assert.deepEqual(panels.panes, [1, 1, 1], "more than one tab's content is shown at a time");
  step("sidebar: status, tabs, sources with a switch, a mind map made and saved");

  // The "Sources" link of the Chat tab, the Studio tab and the Generate dialog opens one dialog: the same
  // choice as the switches of the Sources tab.
  const choosing = await inObsidian(`
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    const tab = (id) => view.querySelector('.extendlm-tab[data-tab="' + id + '"]');
    const notebookId = plugin.settings.notebook.id;
    const off = () => (plugin.settings.disabledSources[notebookId] || []).length;
    const dialog = () => wait(() => q(".modal").find((m) => m.querySelector(".modal-title")?.innerText === "Select sources"), 15000);
    const closed = () => wait(() => !q(".modal").some((m) => m.querySelector(".modal-title")?.innerText === "Select sources"), 15000);
    const rows = (modal) => [...modal.querySelectorAll(".extendlm-import-row")].map((row) => row.querySelector("input").checked);
    const count = (modal) => [...modal.querySelectorAll(".setting-item-name")].map((el) => el.innerText).filter(Boolean).join("|");
    const press = (modal, label) => [...modal.querySelectorAll("button")].find((button) => button.innerText === label).click();
    const chatLink = () => view.querySelector(".extendlm-chips .extendlm-sources-link");
    const studioLink = () => view.querySelector(".extendlm-section-row .extendlm-sources-link");

    // From the chat: both sources are ticked, the note is not offered; one is unticked and saved.
    tab("chat").click();
    await sleep(200);
    const chat = { before: chatLink().innerText.trim(), tip: chatLink().getAttribute("title") };
    chatLink().click();
    let modal = await dialog();
    chat.listed = rows(modal);
    chat.count = count(modal);
    modal.querySelector(".extendlm-import-row input").click();
    chat.countAfter = count(modal);
    press(modal, "Save");
    await closed();
    await sleep(300);
    chat.after = chatLink().innerText.trim();
    chat.off = off();
    chat.used = await plugin.enabledSourceCount();
    // The Sources tab shows the same choice on its switches.
    tab("sources").click();
    const switches = (await wait(() => { const boxes = [...view.querySelectorAll(".extendlm-source input")]; return boxes.length ? boxes.map((box) => box.checked) : null; }));

    // From the Studio tab: the same dialog with the same state. Nothing ticked cannot be saved.
    tab("studio").click();
    await wait(() => studioLink());
    const studio = { before: studioLink().innerText.trim() };
    studioLink().click();
    modal = await dialog();
    studio.listed = rows(modal);
    press(modal, "Clear selection");
    clearNotices();
    press(modal, "Save");
    await sleep(300);
    studio.refused = notices();
    studio.stillOpen = q(".modal").some((m) => m.querySelector(".modal-title")?.innerText === "Select sources");
    press(modal, "Select visible");
    studio.count = count(modal);
    press(modal, "Save");
    await closed();
    await sleep(300);
    studio.after = studioLink().innerText.trim();
    studio.off = off();
    // Closing without saving changes nothing.
    studioLink().click();
    modal = await dialog();
    modal.querySelector(".extendlm-import-row input").click();
    press(modal, "Cancel");
    await closed();
    studio.afterCancel = [studioLink().innerText.trim(), off()];

    // In the Generate dialog the line that counts the sources leads to the same choice and follows it.
    plugin.openGenerate("audio");
    const generate = await wait(() => q(".modal").find((m) => m.querySelector(".modal-title")?.innerText === "Generate a Studio item"), 15000);
    await wait(() => !generate.querySelector(".extendlm-generate-sources.is-checking"), 15000);
    const line = () => generate.querySelector(".extendlm-generate-sources").innerText.replace(/\\s+/g, " ").trim();
    const making = { before: line() };
    generate.querySelector(".extendlm-generate-sources .extendlm-sources-link").click();
    modal = await dialog();
    modal.querySelector(".extendlm-import-row input").click();
    press(modal, "Save");
    await closed();
    await wait(() => line().startsWith("1 source"), 15000);
    making.after = line();
    making.studioLink = studioLink().innerText.trim();
    for (const bg of q(".modal-container .modal-bg")) bg.click();
    await sleep(300);
    // Everything on again for the steps that follow.
    delete plugin.settings.disabledSources[notebookId];
    await plugin.saveSettings();
    plugin.refreshViews();
    tab("chat").click();
    await sleep(200);
    return { chat, switches, studio, making, end: chatLink().innerText.trim() };
  `);
  assert.deepEqual(choosing.chat, {
    before: "Sources: all",
    tip: "Choose which sources questions and Studio items use.",
    listed: [true, true],
    count: "2 of 2 selected",
    countAfter: "1 of 2 selected",
    after: "Sources: 1 of 2",
    off: 1,
    used: 1,
  });
  // Two sources and the note: the first source's switch is off, the note has none.
  assert.deepEqual(choosing.switches, [false, true]);
  assert.deepEqual(choosing.studio, {
    before: "Sources: 1 of 2",
    listed: [false, true],
    refused: ["Select at least one source."],
    stillOpen: true,
    count: "2 of 2 selected",
    after: "Sources: all",
    off: 0,
    afterCancel: ["Sources: all", 0],
  });
  assert.deepEqual(choosing.making, { before: "2 sources will be used. Choose sources", after: "1 source will be used. Choose sources", studioLink: "Sources: 1 of 2" });
  assert.equal(choosing.end, "Sources: all");
  step("the Sources link of the chat, the Studio tab and the Generate dialog chooses the sources in one dialog");

  // That dialog can be narrowed to one type of source and sorted, like the list of the Sources tab.
  const typedChoices = [
    { id: "src-pick-1", title: "Zeta paper", type: "PDF", content: "A paper." },
    { id: "src-pick-2", title: "alpha video", type: "YOUTUBE", content: "A video." },
  ];
  journal().push(...typedChoices);
  const picking = await inObsidian(`
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    const notebookId = plugin.settings.notebook.id;
    const offBefore = JSON.stringify(plugin.settings.disabledSources[notebookId] || []);
    await plugin.sources(true);
    view.querySelector('.extendlm-tab[data-tab="chat"]').click();
    await sleep(200);
    view.querySelector(".extendlm-chips .extendlm-sources-link").click();
    const modal = await wait(() => q(".modal").find((m) => m.querySelector(".modal-title")?.innerText === "Select sources" && m.querySelector(".extendlm-import-row")), 15000);
    const titles = () => [...modal.querySelectorAll(".extendlm-import-row .extendlm-source-title")].map((el) => el.innerText);
    const pick = async (cls, value) => { const select = modal.querySelector(".extendlm-import-view " + cls); select.value = value; select.dispatchEvent(new Event("change")); await sleep(200); };
    const options = (cls) => [...modal.querySelectorAll(".extendlm-import-view " + cls + " option")].map((option) => option.text);
    const press = (label) => [...modal.querySelectorAll("button")].find((button) => button.innerText === label).click();
    const counted = () => [...modal.querySelectorAll(".setting-item-name")].map((el) => el.innerText).filter(Boolean).join("|");
    const original = titles();
    const state = { types: options(".extendlm-list-type").map((text) => text.replace(/ \\(\\d+\\)$/, "")), all: options(".extendlm-list-type")[0] === "All types (" + original.length + ")", orders: options(".extendlm-list-order"), order: modal.querySelector(".extendlm-import-view .extendlm-list-order").value };
    await pick(".extendlm-list-type", "youtube");
    state.videos = titles();
    await pick(".extendlm-list-type", "");
    await pick(".extendlm-list-order", "title");
    const sorted = titles();
    state.byTitle = JSON.stringify(sorted) === JSON.stringify([...original].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }))) && JSON.stringify(sorted) !== JSON.stringify(original);
    // Narrowed to one type, "Select visible" ticks the sources of that type only.
    press("Clear selection");
    await pick(".extendlm-list-type", "pdf");
    press("Select visible");
    await sleep(200);
    state.pdfs = titles();
    state.counted = counted().split(" of ")[0];
    press("Cancel");
    await wait(() => !q(".modal").some((m) => m.querySelector(".modal-title")?.innerText === "Select sources"), 15000);
    state.unchanged = JSON.stringify(plugin.settings.disabledSources[notebookId] || []) === offBefore;
    return state;
  `);
  for (const source of typedChoices) journal().splice(journal().indexOf(source), 1);
  await inObsidian(`await plugin.sources(true); return true;`);
  assert.ok(["All types", "Pasted text", "PDF", "YouTube"].every((name) => picking.types.includes(name)), "the dialog's list of source types lacks some: " + picking.types.join(", "));
  assert.deepEqual({ ...picking, types: null }, { types: null, all: true, orders: ["Original order", "A–Z"], order: "original", videos: ["alpha video"], byTitle: true, pdfs: ["Zeta paper"], counted: "1", unchanged: true });
  step("the dialog that chooses the sources is narrowed to one type of source and sorted");

  const canvas = await inObsidian(`
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    view.querySelector('[data-tab="studio"]').click();
    view.querySelector('[aria-label="Save mind map as Canvas"]').click();
    const file = await wait(() => app.workspace.getActiveFile()?.extension === "canvas" && app.workspace.getActiveFile());
    const data = JSON.parse(await app.vault.read(file));
    view.querySelector('[data-tab="chat"]').click();
    await app.workspace.getLeaf(false).openFile(note("Alpha"));
    return { path: file.path, nodes: data.nodes.length, edges: data.edges.length, original: plugin.settings.jobs.at(-1).path };
  `);
  assert.deepEqual(canvas, { path: panels.job.path.replace(/\.md$/, ".canvas"), nodes: 4, edges: 3, original: panels.job.path });
  step("save a separate editable Canvas from an existing mind map");

  // Items that were made in the browser have no folder yet: saving one asks, and the next dialog starts with a
  // folder that was remembered.
  const browserItems = [
    { id: "art-browser-1", title: "Browser report", kind: "report", lifecycle: "ready", checks: 0 },
    { id: "art-browser-2", title: "Second report", kind: "report", lifecycle: "ready", checks: 0 },
  ];
  server.state.notebooks["0"][1].artifacts.push(...browserItems);
  const studioSave = await inObsidian(`
    const slowDownloads = (ms) => requestUrl({ url: ${JSON.stringify(server.origin)} + "/__set", method: "POST", contentType: "application/json", body: JSON.stringify({ downloadDelayMs: ms }) });
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    view.querySelector('[data-tab="studio"]').click();
    plugin.refreshViews("studio");
    const row = (title) => wait(() => [...view.querySelectorAll(".extendlm-artifact")].find((el) => el.innerText.includes(title)), 15000);
    const saveDialog = () => wait(() => q(".modal").find((m) => m.innerText.includes("Remember this folder")), 15000);
    const press = (modal, label) => [...modal.querySelectorAll("button")].find((button) => button.innerText === label).click();
    const savedTo = (title) => wait(() => plugin.settings.jobs.find((job) => job.title === title && job.path)?.path, 15000);
    // Backing out saves nothing.
    (await row("Browser report")).querySelector('[aria-label="Save to vault"]').click();
    let dialog = await saveDialog();
    const shown = { title: dialog.querySelector(".modal-title").innerText, folder: dialog.querySelector('input[type="text"]').value };
    press(dialog, "Cancel");
    await sleep(600);
    const backedOut = plugin.settings.jobs.filter((job) => job.title === "Browser report").length;
    // A folder of one's own, remembered as the folder for Studio files.
    (await row("Browser report")).querySelector('[aria-label="Save to vault"]').click();
    dialog = await saveDialog();
    const input = dialog.querySelector('input[type="text"]');
    input.value = FOLDER + "/Studio";
    input.dispatchEvent(new Event("input"));
    dialog.querySelector(".checkbox-container").click();
    press(dialog, "Save");
    const first = await savedTo("Browser report");
    const setting = plugin.settings.studioFolder;
    // The next one asks again: the dialog starts with the remembered folder, its switch on. While the item is
    // downloaded, its row turns and its buttons wait.
    await slowDownloads(1500);
    (await row("Second report")).querySelector('[aria-label="Save to vault"]').click();
    dialog = await saveDialog();
    const askedAgain = { folder: dialog.querySelector('input[type="text"]').value, remembers: dialog.querySelector(".checkbox-container").classList.contains("is-enabled") };
    press(dialog, "Save");
    const turning = await wait(() => [...view.querySelectorAll(".extendlm-artifact.is-saving")].find((el) => el.innerText.includes("Second report")), 10000);
    const whileSaving = turning ? { play: view.querySelectorAll('.extendlm-artifact [aria-label="Play"]').length + view.querySelectorAll("audio").length, hover: turning.querySelector(".extendlm-artifact-title").getAttribute("title") === turning.querySelector(".extendlm-artifact-title").textContent, spinner: !!turning.querySelector('.extendlm-artifact-actions [aria-label="Save to vault"] .extendlm-spinner'), saveIcon: !!turning.querySelector('.extendlm-artifact-actions [aria-label="Save to vault"] svg'), kindIcon: !!turning.querySelector(".extendlm-artifact-icon svg") && !turning.querySelector(".extendlm-artifact-icon .extendlm-spinner"), line: turning.querySelector(".extendlm-muted").innerText, buttons: [...turning.querySelectorAll(".extendlm-artifact-actions button")].map((button) => button.getAttribute("aria-label") + ":" + button.disabled), others: [...view.querySelectorAll(".extendlm-artifact:not(.is-saving) .extendlm-artifact-actions button")].some((button) => button.disabled) } : null;
    const second = await savedTo("Second report");
    await slowDownloads(0);
    await sleep(300);
    const afterSaving = { rows: view.querySelectorAll(".extendlm-artifact.is-saving").length, spinners: view.querySelectorAll(".extendlm-artifact .extendlm-spinner").length };
    // The dialog for an audio overview offers what Gemini Notebook's own dialog offers, row by row.
    // The dialog opens at once: the list of sources is read while it is open. With no list read before, the
    // line that counts the sources waits with a spinner, and the button does not wait for it.
    const readSources = plugin.api.sources.bind(plugin.api);
    let letSourcesGo = null;
    plugin.api.sources = async (...args) => { await new Promise((resolve) => (letSourcesGo = resolve)); return readSources(...args); };
    plugin.sourcesCache = null;
    [...view.querySelectorAll(".extendlm-kind")].find((button) => button.innerText.trim() === "Audio").click();
    const genDialog = await wait(() => q(".modal").find((m) => m.querySelector(".modal-title")?.innerText === "Generate a Studio item"), 15000);
    await wait(() => letSourcesGo !== null, 10000);
    const sourcesLine = () => genDialog.querySelector(".extendlm-generate-sources > span");
    const atOnce = { opened: !!genDialog, reading: letSourcesGo !== null, spinner: !!sourcesLine().querySelector(".extendlm-spinner"), line: sourcesLine().innerText.trim(), button: genDialog.querySelector("button.mod-cta").disabled };
    delete plugin.api.sources;
    if (letSourcesGo) letSourcesGo();
    await wait(() => !genDialog.querySelector(".extendlm-generate-sources.is-checking"), 15000);
    atOnce.after = { spinner: !!sourcesLine().querySelector(".extendlm-spinner"), counted: / sources? will be used\.$/.test(sourcesLine().innerText.trim()) };
    const dropdowns = () => [...genDialog.querySelectorAll(".setting-item")].filter((item) => item.querySelector("select") && item.querySelector(".setting-item-name").innerText !== "Language").map((item) => item.querySelector(".setting-item-name").innerText + ": " + [...item.querySelector("select").options].map((option) => option.text).join("/"));
    const pick = async (name, value) => { const select = [...genDialog.querySelectorAll(".setting-item")].find((item) => item.querySelector(".setting-item-name")?.innerText === name).querySelector("select"); select.value = value; select.dispatchEvent(new Event("change")); await sleep(200); };
    const audioDialog = { deepDive: dropdowns().slice(1) };
    // The language is a list of Gemini Notebook's languages; "Long" is for English only.
    const languageSelect = () => [...genDialog.querySelectorAll(".setting-item")].find((item) => item.querySelector(".setting-item-name")?.innerText === "Language").querySelector("select");
    const languageState = () => ({ count: languageSelect().options.length, chosen: languageSelect().selectedOptions[0].text });
    audioDialog.language = languageState();
    await pick("Language", "de");
    audioDialog.german = dropdowns().slice(1);
    await pick("Language", "en");
    await pick("Format", "brief");
    audioDialog.brief = dropdowns().slice(1);
    await pick("Format", "immersive");
    audioDialog.immersive = dropdowns().slice(1);
    // The other kinds: a video's style and review, a quiz's images and question types, a deck's review.
    const rowNames = () => [...genDialog.querySelectorAll(".setting-item-name")].map((el) => el.innerText).filter(Boolean);
    const between = (names, from, to) => names.slice(names.indexOf(from) + 1, names.indexOf(to));
    await pick("What to make", "video");
    const otherDialogs = { video: between(rowNames(), "What to make", "Instructions"), videoFormats: dropdowns()[1] };
    await pick("Visual style", "custom");
    otherDialogs.videoCustom = between(rowNames(), "What to make", "Instructions");
    // A Short video takes fewer languages and has English variants: Thai gives way to the usual language.
    await pick("Language", "th");
    otherDialogs.thai = languageState();
    await pick("Format", "vertical");
    otherDialogs.videoShort = between(rowNames(), "What to make", "Instructions");
    otherDialogs.shortLanguage = { ...languageState(), last: [...languageSelect().options].slice(-3).map((option) => option.text), thai: [...languageSelect().options].some((option) => option.value === "th") };
    await pick("What to make", "quiz");
    // In a short window the fields scroll, while Generate stays in view.
    genDialog.style.maxHeight = "360px";
    const fields = genDialog.querySelector(".extendlm-generate-body");
    const generate = genDialog.querySelector("button.mod-cta");
    const beforeScroll = generate.getBoundingClientRect();
    fields.scrollTop = fields.scrollHeight;
    const afterScroll = generate.getBoundingClientRect();
    otherDialogs.fixedFooter = fields.scrollTop > 0 && beforeScroll.top === afterScroll.top
      && afterScroll.top >= fields.getBoundingClientRect().bottom && afterScroll.bottom <= genDialog.getBoundingClientRect().bottom;
    genDialog.style.removeProperty("max-height");
    otherDialogs.quiz = between(rowNames(), "What to make", "Instructions").slice(2);
    otherDialogs.quizCount = between(rowNames(), "What to make", "Instructions")[0];
    otherDialogs.quizTypes = [...genDialog.querySelectorAll(".extendlm-option-several label")].map((label) => label.innerText.trim() + ":" + label.querySelector("input").checked);
    await pick("What to make", "slide_deck");
    otherDialogs.deck = between(rowNames(), "What to make", "Instructions").slice(2);
    for (const bg of q(".modal-container .modal-bg")) bg.click();
    await sleep(300);
    // The list narrowed to one kind of item, and back; the buttons above it are labelled.
    const titles = () => [...view.querySelectorAll(".extendlm-artifact-title")].map((el) => el.innerText);
    const choose = async (value) => { const select = view.querySelector(".extendlm-studio-filter select"); select.value = value; select.dispatchEvent(new Event("change")); await sleep(300); };
    const filtering = { labels: [...view.querySelectorAll(".extendlm-pane:not(.is-hidden) .extendlm-section-label")].map((el) => el.innerText), options: [...view.querySelectorAll(".extendlm-studio-filter .extendlm-list-type option")].map((el) => el.innerText), all: titles().length };
    await choose("report");
    filtering.reports = titles();
    await choose("mind_map");
    filtering.maps = titles().length;
    await choose("");
    filtering.back = titles().length;
    // "Open" shows the saved file; a second click says it is already open instead of doing nothing.
    clearNotices();
    const openButton = async () => (await wait(async () => (await row("Browser report")).querySelector('[aria-label="Open"]'), 15000));
    (await openButton()).click();
    const opened = await wait(() => app.workspace.getActiveFile()?.basename === "Browser report", 15000);
    const quiet = notices().filter((text) => /already open/.test(text)).length;
    (await openButton()).click();
    const again = await wait(() => notices().find((text) => /already open/.test(text)), 15000);
    let tabsWithIt = 0;
    app.workspace.iterateRootLeaves((leaf) => { if (leaf.getViewState().state?.file === first) tabsWithIt++; });
    await app.workspace.getLeaf(false).openFile(note("Alpha"));
    clearNotices();
    const reopening = { opened: !!opened, quiet, again, tabsWithIt };
    // A saved item can be saved once more, into a folder asked for this once; "Open" then leads to that copy.
    const savedRow = await row("Browser report");
    const savedButtons = [...savedRow.querySelectorAll(".extendlm-artifact-actions button")].map((button) => button.getAttribute("aria-label"));
    savedRow.querySelector('[aria-label="Save a copy to another folder"]').click();
    const copyDialog = await wait(() => q(".modal").find((m) => m.querySelector(".modal-title")?.innerText === "Save a copy to another folder"), 15000);
    const copyField = copyDialog.querySelector('input[type="text"]');
    const copying = { buttons: savedButtons, remember: copyDialog.innerText.includes("Remember this folder"), offered: copyField.value, note: copyDialog.querySelector(".extendlm-folder-note")?.innerText ?? null };
    copyField.value = FOLDER + "/Copies";
    copyField.dispatchEvent(new Event("input"));
    press(copyDialog, "Save");
    copying.copy = await wait(() => plugin.settings.jobs.find((job) => job.title === "Browser report" && job.path !== first)?.path, 15000);
    copying.earlierKept = !!app.vault.getFileByPath(first);
    copying.setting = plugin.settings.studioFolder;
    clearNotices();
    const asked = q(".modal").length;
    const text = second ? await app.vault.adapter.read(second) : "";
    // The later steps start from the folder of the open note again.
    plugin.settings.studioFolder = "";
    await plugin.saveSettings();
    clearNotices();
    view.querySelector('[data-tab="chat"]').click();
    return { shown, backedOut, first, setting, askedAgain, second, asked, text, whileSaving, afterSaving, reopening, filtering, copying, audioDialog, otherDialogs, atOnce };
  `);
  server.state.notebooks["0"][1].artifacts = server.state.notebooks["0"][1].artifacts.filter((artifact) => !browserItems.includes(artifact));
  assert.deepEqual(studioSave.shown, { title: "Save to vault", folder: FOLDER });
  assert.deepEqual([studioSave.backedOut, studioSave.setting, studioSave.asked], [0, FOLDER + "/Studio", 0]);
  assert.deepEqual(studioSave.askedAgain, { folder: FOLDER + "/Studio", remembers: true });
  assert.deepEqual([studioSave.first, studioSave.second], [FOLDER + "/Studio/Browser report.md", FOLDER + "/Studio/Second report.md"]);
  assert.ok(studioSave.text.includes("Made by the fake server."));
  // The ring stands where the save icon was; the item keeps its own icon.
  // No row plays audio: a saved audio file opens in Obsidian.
  assert.deepEqual(studioSave.whileSaving, { play: 0, hover: true, spinner: true, saveIcon: false, kindIcon: true, line: "Report · Saving to vault…", buttons: ["Save to vault:true", "Delete:true"], others: false });
  assert.deepEqual(studioSave.afterSaving, { rows: 0, spinners: 0 });
  assert.deepEqual(studioSave.atOnce, { opened: true, reading: true, spinner: true, line: "Checking the sources…", button: false, after: { spinner: false, counted: true } });
  assert.deepEqual(studioSave.audioDialog, {
    deepDive: ["Format: Deep dive/Brief/Immersive", "Length: Default/Short/Long"],
    brief: ["Format: Deep dive/Brief/Immersive"],
    immersive: ["Format: Deep dive/Brief/Immersive", "Length: 5 minutes/10 minutes/20 minutes/30 minutes/40 minutes"],
    language: { count: 80, chosen: "English" },
    german: ["Format: Deep dive/Brief/Immersive", "Length: Default/Short"],
  });
  assert.deepEqual(studioSave.otherDialogs, {
    video: ["Format", "Visual style", "Review producer notes"],
    videoFormats: "Format: Explainer/Short",
    videoCustom: ["Format", "Visual style", "Custom visual style", "Review producer notes"],
    thai: { count: 80, chosen: "ไทย" },
    videoShort: ["Format", "Review producer notes"],
    shortLanguage: { count: 72, chosen: "English", last: ["English (Australia)", "English (India)", "English (United Kingdom)"], thai: false },
    fixedFooter: true,
    quiz: ["Include images", "Question types"],
    quizCount: "Number of questions",
    quizTypes: ["Multiple choice:true", "Multiple select:true", "Fill in the blank:false", "Short answer:false"],
    deck: ["Review slide outline"],
  });
  assert.deepEqual(studioSave.filtering, { labels: ["Generate"], options: ["All types (3)", "Mind map (1)", "Report (2)"], all: 3, reports: ["Browser report", "Second report"], maps: 1, back: 3 });
  assert.deepEqual(studioSave.copying, { buttons: ["Open", "Save a copy to another folder", "Delete"], remember: false, offered: FOLDER, note: "“Browser report” is already in your vault at " + FOLDER + "/Studio/Browser report.md. You can save another copy below; the earlier file stays where it is.", copy: FOLDER + "/Copies/Browser report.md", earlierKept: true, setting: FOLDER + "/Studio" });
  assert.deepEqual(studioSave.reopening, { opened: true, quiet: 0, again: "“Browser report” is already open.", tabsWithIt: 1 });
  step("an item made in the browser asks for its folder; a remembered folder serves the next one, with a spinner while it is saved");

  // Several Studio items at once: "Save several…" lists the finished ones to tick, and they go into one folder.
  const manyItems = [
    { id: "art-many-1", title: "First of many", kind: "report", lifecycle: "ready", checks: 0, created: 2000 },
    { id: "art-many-2", title: "Second of many", kind: "report", lifecycle: "ready", checks: 0, created: 3000 },
    { id: "art-many-3", title: "Still being made", kind: "report", lifecycle: "generating", checks: -100000, created: 4000 },
  ];
  server.state.notebooks["0"][1].artifacts.push(...manyItems);
  const many = await inObsidian(`
    clearNotices();
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    view.querySelector('[data-tab="studio"]').click();
    plugin.refreshViews("studio");
    // While the list is read the tab shows a turning ring with a line that says so.
    const loadingRow = () => view.querySelector(".extendlm-pane:not(.is-hidden) .extendlm-list-loading");
    const loading = { spinner: !!loadingRow()?.querySelector(".extendlm-spinner"), text: loadingRow()?.innerText.trim() ?? null };
    const row = (title) => wait(() => [...view.querySelectorAll(".extendlm-artifact")].find((el) => el.innerText.includes(title)), 15000);
    await row("Second of many");
    loading.left = view.querySelectorAll(".extendlm-list-loading").length;
    const several = () => view.querySelector('.extendlm-studio-filter [aria-label="Choose several Studio items and save them into your vault"]');
    const dialog = () => wait(() => q(".modal").find((m) => m.querySelector(".modal-title")?.innerText === "Save Studio items to vault" && m.querySelector(".extendlm-import-row")), 15000);
    const press = (modal, label) => [...modal.querySelectorAll("button")].find((button) => button.innerText === label).click();
    const listed = (modal) => [...modal.querySelectorAll(".extendlm-import-row")].map((item) => ({ title: item.querySelector(".extendlm-import-title").innerText.trim(), detail: item.querySelector(".extendlm-import-detail")?.innerText.trim() ?? "", box: item.querySelector("input") }));
    // The list is sorted, newest first when the items say when they were made, and can be searched by title.
    const rowTitles = () => [...view.querySelectorAll(".extendlm-artifact .extendlm-artifact-title")].map((el) => el.innerText);
    const known = (titles) => titles.filter((title) => /many|Still/.test(title));
    const orderSelect = () => view.querySelector(".extendlm-studio-filter .extendlm-list-order");
    const setOrder = async (value) => { const select = orderSelect(); select.value = value; select.dispatchEvent(new Event("change")); await sleep(200); };
    const sorting = { orders: [...orderSelect().options].map((option) => option.text), chosen: orderSelect().value, newest: known(rowTitles()), undatedLast: !/many|Still/.test(rowTitles().at(-1)) };
    await setOrder("oldest");
    sorting.oldest = known(rowTitles());
    await setOrder("title");
    sorting.byTitle = known(rowTitles());
    sorting.kept = plugin.settings.studioOrder;
    await setOrder("newest");
    const search = view.querySelector(".extendlm-list-search-input");
    const type = async (words) => { search.value = words; search.dispatchEvent(new Event("input")); await sleep(200); };
    search.focus();
    await type("SECOND");
    sorting.searched = rowTitles();
    // The field that is typed in stays the same field: only the rows are drawn anew.
    sorting.stillTyping = search.isConnected && search.ownerDocument.activeElement === search;
    await type("no such item");
    sorting.none = view.querySelector(".extendlm-pane:not(.is-hidden) .extendlm-pane-body").innerText.trim();
    await type("");
    sorting.placeholder = search.getAttribute("placeholder");
    const label = several().innerText.trim();
    several().click();
    let modal = await dialog();
    // The list of items is what scrolls: the filters above it and the buttons below it stay in place.
    const scrolls = { list: getComputedStyle(modal.querySelector(".extendlm-note-list")).overflowY, dialog: getComputedStyle(modal.querySelector(".modal-content")).overflowY };
    const rows = listed(modal);
    // The dialog has the same two lists, and starts with the type and the order of the list it was opened from.
    const pickIn = async (cls, value) => { const select = modal.querySelector(".extendlm-import-view " + cls); select.value = value; select.dispatchEvent(new Event("change")); await sleep(200); };
    const inDialog = { types: [...modal.querySelectorAll(".extendlm-import-view .extendlm-list-type option")].map((option) => option.text), orders: [...modal.querySelectorAll(".extendlm-import-view .extendlm-list-order option")].map((option) => option.text), order: modal.querySelector(".extendlm-import-view .extendlm-list-order").value, newest: rows.map((item) => item.title).filter((title) => /many/.test(title)) };
    const offered = rows.filter((item) => item.title !== "Still being made" && /many/.test(item.title)).map((item) => item.title + " | " + item.detail);
    const beingMade = rows.some((item) => item.title === "Still being made");
    const others = rows.filter((item) => !/many|Still/.test(item.title)).map((item) => item.detail);
    const folderOffered = modal.querySelector('input[type="text"]').value;
    const buttons = [...modal.querySelectorAll("button")].map((button) => button.innerText).filter(Boolean);
    // Nothing ticked: the dialog says so and stays.
    press(modal, "Save");
    const nothing = await wait(() => notices().find((text) => /Select at least one item/.test(text)), 10000);
    // Narrowed to the reports and sorted by title, "Select visible" ticks just those.
    await pickIn(".extendlm-list-type", "report");
    await pickIn(".extendlm-list-order", "title");
    inDialog.reports = listed(modal).map((item) => item.title);
    press(modal, "Select visible");
    const counted = [...modal.querySelectorAll(".setting-item-name")].map((el) => el.innerText).find((text) => text.startsWith("Selected"));
    const input = modal.querySelector('input[type="text"]');
    input.value = FOLDER + "/Many";
    input.dispatchEvent(new Event("input"));
    clearNotices();
    press(modal, "Save");
    const summary = await wait(() => notices().find((text) => /^Saved 2 items/.test(text)), 30000);
    // One line for all of them, not one for each.
    const each = notices().filter((text) => text.startsWith("Saved “")).length;
    const files = app.vault.getFiles().filter((file) => file.path.startsWith(FOLDER + "/Many/")).map((file) => file.name).sort();
    const open = [];
    for (const title of ["First of many", "Second of many"]) open.push(!!(await wait(async () => (await row(title)).querySelector('[aria-label="Open"]'), 15000)));
    // Asked again, the dialog says which ones the vault has. A narrowed list offers what it shows.
    several().click();
    modal = await dialog();
    const marked = listed(modal).filter((item) => /in vault/.test(item.detail) && /of many/.test(item.title)).map((item) => item.title + " | " + item.detail).sort();
    press(modal, "Cancel");
    await wait(() => q(".modal").length === 0, 10000);
    let select = view.querySelector(".extendlm-studio-filter select");
    select.value = "mind_map";
    select.dispatchEvent(new Event("change"));
    await sleep(300);
    several().click();
    modal = await dialog();
    const narrowed = listed(modal).map((item) => item.detail.split(" · ")[0]).concat(modal.querySelector(".extendlm-import-view .extendlm-list-type").value);
    press(modal, "Cancel");
    await wait(() => q(".modal").length === 0, 10000);
    select = view.querySelector(".extendlm-studio-filter select");
    select.value = "";
    select.dispatchEvent(new Event("change"));
    clearNotices();
    view.querySelector('[data-tab="chat"]').click();
    return { loading, scrolls, label, sorting, inDialog, offered: offered.sort(), beingMade, others, folderOffered, buttons, nothing: !!nothing, counted, summary, each, files, open, marked, narrowed };
  `);
  server.state.notebooks["0"][1].artifacts = server.state.notebooks["0"][1].artifacts.filter((artifact) => !manyItems.includes(artifact));
  assert.deepEqual(many, {
    loading: { spinner: true, text: "Loading Studio items…", left: 0 },
    scrolls: { list: "auto", dialog: "hidden" },
    sorting: {
      orders: ["Newest", "Oldest", "A–Z"],
      chosen: "newest",
      newest: ["Still being made", "Second of many", "First of many"],
      undatedLast: true,
      oldest: ["First of many", "Second of many", "Still being made"],
      byTitle: ["First of many", "Second of many", "Still being made"],
      kept: "title",
      searched: ["Second of many"],
      stillTyping: true,
      none: "Nothing matches.",
      placeholder: "Search by title",
    },
    inDialog: { types: ["All types (3)", "Mind map (1)", "Report (2)"], orders: ["Newest", "Oldest", "A–Z"], order: "newest", newest: ["Second of many", "First of many"], reports: ["First of many", "Second of many"] },
    label: "Save several…",
    offered: ["First of many | Report", "Second of many | Report"],
    beingMade: false,
    others: ["Mind map · in vault"],
    folderOffered: FOLDER,
    buttons: ["Select visible", "Clear selection", "Cancel", "Save"],
    nothing: true,
    counted: "Selected items · 2",
    summary: "Saved 2 items into " + FOLDER + "/Many.",
    each: 0,
    files: ["First of many.md", "Second of many.md"],
    open: [true, true],
    marked: ["First of many | Report · in vault", "Second of many | Report · in vault"],
    narrowed: ["Mind map", "mind_map"],
  });
  step("save several Studio items at once into one folder, picked in a dialog");

  // The same Studio button sets, shows, changes and stops a notebook's background downloads.
  const autoItems = server.state.notebooks["0"][1].artifacts;
  autoItems.push({ id: "art-existing", title: "Existing audio", kind: "audio", lifecycle: "ready" });
  const firstDownload = await inObsidian(`
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    view.querySelector('[data-tab="studio"]').click();
    const button = () => view.querySelector(".extendlm-auto-download");
    const label = button().innerText.trim();
    button().click();
    const modal = await wait(() => q(".modal").find((m) => m.querySelector(".modal-title")?.innerText === "Auto-download"));
    const input = modal.querySelector("input");
    input.value = FOLDER + "/Studio downloads/First";
    input.dispatchEvent(new Event("input"));
    modal.querySelector("button.mod-cta").click();
    const existing = await wait(() => app.vault.getFileByPath(FOLDER + "/Studio downloads/First/Existing audio.m4a"));
    const open = await wait(() => [...view.querySelectorAll(".extendlm-artifact")].find((item) => item.innerText.includes("Existing audio"))?.querySelector('[aria-label="Open"]'));
    return { label, existing: !!existing, open: !!open, shown: button().querySelector(".extendlm-auto-folder")?.innerText };
  `);
  assert.deepEqual(firstDownload, { label: "Auto-download", existing: true, open: true, shown: FOLDER + "/Studio downloads/First" });
  autoItems.push({ id: "art-future", title: "Later report", kind: "report", lifecycle: "ready" });
  const nextDownload = await inObsidian(`
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    const openDialog = () => {
      view.querySelector(".extendlm-auto-download").click();
      return wait(() => q(".modal").find((m) => m.querySelector(".modal-title")?.innerText === "Auto-download"));
    };
    await plugin.syncStudioDownloads();
    await plugin.syncStudioDownloads();
    const files = (folder) => app.vault.getFolderByPath(FOLDER + "/Studio downloads/" + folder).children.map((file) => file.name).sort();
    const first = files("First");
    await app.vault.createFolder(FOLDER + "/Studio downloads/Second");
    let modal = await openDialog();
    const input = modal.querySelector("input");
    const current = input.value;
    input.value = FOLDER + "/Studio downloads/Second";
    input.dispatchEvent(new Event("input"));
    modal.querySelector("button.mod-cta").click();
    await wait(() => files("Second").length === first.length);
    modal = await openDialog();
    const changed = modal.querySelector("input").value;
    [...modal.querySelectorAll("button")].find((button) => button.innerText === "Turn off").click();
    await wait(() => plugin.studioDownloadFolder() === null);
    view.querySelector('[data-tab="chat"]').click();
    return { first, kept: files("First"), second: files("Second"), current, changed, off: plugin.studioDownloadFolder() === null };
  `);
  assert.equal(nextDownload.first.length, 3);
  assert.ok(nextDownload.first.includes("Existing audio.m4a") && nextDownload.first.includes("Later report.md"));
  assert.deepEqual(nextDownload.kept, nextDownload.first);
  assert.deepEqual(nextDownload.second, nextDownload.first);
  assert.equal(nextDownload.current, FOLDER + "/Studio downloads/First");
  assert.equal(nextDownload.changed, FOLDER + "/Studio downloads/Second");
  assert.equal(nextDownload.off, true);
  autoItems.splice(-2);
  step("Studio auto-download gets existing and future items once and can change folders or stop");

  // The dialog's options as ExtendLM publishes them. The plugin asked for the file when it started; here the
  // server gets one with a format and an option this plugin version has no texts for.
  const readsAtStart = server.state.studioConfigReads;
  server.state.studioConfig = {
    schemaVersion: 1,
    kinds: {
      audio: { options: [{ key: "format", values: ["deep_dive", "roundtable"] }, { key: "pace", values: ["calm", "quick"], sentWhen: { format: ["roundtable"] } }] },
      // Not an option: the plugin fills this in itself. The quiz keeps its built-in options.
      quiz: { options: [{ key: "notebook_id", values: ["other"] }] },
    },
    labels: { en: { studio_value_roundtable: "Roundtable show" } },
  };
  const published = await inObsidian(`
    const keys = (kind) => plugin.studioKinds().find((info) => info.kind === kind).options.map((option) => option.key);
    const readAgain = async () => {
      plugin.settings.studioConfig = undefined;
      plugin.refreshStudioConfig();
      return !!(await wait(() => plugin.settings.studioConfig?.reached === true && !plugin.readingStudioConfig, 15000));
    };
    const builtIn = { audio: keys("audio"), quiz: keys("quiz") };
    const read = await readAgain();
    // Fresh: opening the dialog does not ask the server again. It starts at the language used last.
    const usedLast = plugin.settings.outputLanguage;
    plugin.settings.outputLanguage = "pt-BR";
    plugin.openGenerate("audio");
    const dialog = await wait(() => q(".modal").find((m) => m.querySelector(".modal-title")?.innerText === "Generate a Studio item"), 15000);
    await wait(() => !dialog.querySelector(".extendlm-generate-sources.is-checking"), 15000);
    const dropdowns = () => [...dialog.querySelectorAll(".setting-item")].filter((item) => item.querySelector("select") && item.querySelector(".setting-item-name").innerText !== "Language").map((item) => item.querySelector(".setting-item-name").innerText + ": " + [...item.querySelector("select").options].map((option) => option.text).join("/"));
    const first = dropdowns().slice(1);
    const startsAt = [...dialog.querySelectorAll(".setting-item")].find((item) => item.querySelector(".setting-item-name")?.innerText === "Language").querySelector("select").selectedOptions[0].text;
    plugin.settings.outputLanguage = usedLast;
    const format = [...dialog.querySelectorAll(".setting-item")].find((item) => item.querySelector(".setting-item-name")?.innerText === "Format").querySelector("select");
    format.value = "roundtable";
    format.dispatchEvent(new Event("change"));
    await sleep(200);
    const second = dropdowns().slice(1);
    for (const bg of q(".modal-container .modal-bg")) bg.click();
    await sleep(300);
    const withConfig = { audio: keys("audio"), quiz: keys("quiz") };
    return { builtIn, read, first, second, withConfig, startsAt };
  `);
  const readsWithConfig = server.state.studioConfigReads;
  server.state.studioConfig = null;
  const unpublished = await inObsidian(`
    plugin.settings.studioConfig = undefined;
    plugin.refreshStudioConfig();
    await wait(() => plugin.settings.studioConfig?.reached === true && !plugin.readingStudioConfig, 15000);
    return { audio: plugin.studioKinds().find((info) => info.kind === "audio").options.map((option) => option.key), kept: plugin.settings.studioConfig.data === undefined };
  `);
  assert.ok(readsAtStart >= 1, "the plugin asked for the Studio config when it started");
  assert.equal(readsWithConfig, readsAtStart + 1);
  assert.deepEqual(published, {
    builtIn: { audio: ["format", "length", "duration_minutes"], quiz: ["count", "difficulty", "include_images", "question_types"] },
    read: true,
    first: ["Format: Deep dive/Roundtable show"],
    second: ["Format: Deep dive/Roundtable show", "Pace: Calm/Quick"],
    withConfig: { audio: ["format", "pace"], quiz: ["count", "difficulty", "include_images", "question_types"] },
    startsAt: "português (Brasil)",
  });
  assert.deepEqual(unpublished, { audio: ["format", "length", "duration_minutes"], kept: true });
  step("the Generate dialog follows the options ExtendLM publishes, and the built-in ones without them");

  // The whole notebook as a folder of notes, laid out like the extension's export to Obsidian.
  const savedNotebook = await inObsidian(`
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    const press = (modal, label) => [...modal.querySelectorAll("button")].find((button) => button.innerText === label).click();
    const run = async (folder) => {
      clearNotices();
      view.querySelector('.extendlm-chat-header [aria-label="Save notebook to vault"]').click();
      const dialog = await wait(() => q(".modal").find((m) => m.querySelector(".modal-title")?.innerText === "Save notebook to vault"), 15000);
      const shown = { folder: dialog.querySelector('input[type="text"]').value, parts: [...dialog.querySelectorAll(".setting-item-name")].map((el) => el.innerText).filter(Boolean) };
      if (folder !== undefined) {
        const input = dialog.querySelector('input[type="text"]');
        input.value = folder;
        input.dispatchEvent(new Event("input"));
      }
      press(dialog, "Save");
      const summary = await wait(() => notices().find((text) => /^Saved “Journal” to/.test(text)), 60000);
      // The index note opens in a tab of its own.
      await wait(() => app.workspace.getActiveFile()?.basename === "Journal", 15000);
      app.workspace.getLeaf(false).detach();
      return { shown, summary };
    };
    const root = FOLDER + "/Saved/Journal";
    const first = await run(FOLDER + "/Saved");
    const files = app.vault.getFiles().filter((file) => file.path.startsWith(root + "/")).map((file) => file.path.slice(root.length + 1)).sort();
    const index = await app.vault.adapter.read(root + "/Journal.md");
    const chat = await app.vault.adapter.read(root + "/Chat/Chat.md");
    // Saving again changes nothing; a file edited here is then left as it is.
    const second = await run();
    await app.vault.modify(app.vault.getFileByPath(root + "/Journal.md"), "My own index.");
    const third = await run();
    const kept = await app.vault.adapter.read(root + "/Journal.md");
    await app.workspace.getLeaf(false).openFile(note("Alpha"));
    clearNotices();
    return { first, files, index, chat, second, third: third.summary, kept, setting: plugin.settings.notebookFolder };
  `);
  assert.deepEqual(savedNotebook.first.shown, { folder: "Gemini Notebook", parts: ["Save to folder", "Sources", "Notes", "Studio", "Media files", "Chat"] });
  assert.match(savedNotebook.first.summary, /^Saved “Journal” to ExtendLM plugin test\/Saved\/Journal: [1-9]\d* new, 0 updated, 0 unchanged\.\n\d+ items? came from this vault/);
  assert.ok(savedNotebook.files.includes("Journal.md") && savedNotebook.files.includes("Chat/Chat.md") && savedNotebook.files.some((path) => /^Studio\/.+\.md$/.test(path)), "the saved notebook lacks its index, chat or Studio note: " + savedNotebook.files.join(", "));
  assert.ok(!savedNotebook.files.some((path) => path.startsWith("Sources/Alpha")), "a note sent from this vault was copied instead of linked");
  assert.match(savedNotebook.index, /^---\ntype: "notebooklm-notebook"\nnotebooklm_id: "nb-journal"\nnotebooklm_url: "https:\/\/notebooklm\.google\.com\/notebook\/nb-journal"\n---\n# Journal\n\n## Sources\n\n/);
  assert.ok(savedNotebook.index.includes("- [[" + FOLDER + "/Alpha|") && savedNotebook.index.includes("## Studio") && savedNotebook.index.includes("- [[" + FOLDER + "/Saved/Journal/Chat/Chat|Chat]]"), "the index lacks its links: " + savedNotebook.index);
  assert.match(savedNotebook.chat, /type: "notebooklm-chat"[\s\S]*# Chat: Journal\n\n> \[!question\]\n> /);
  assert.equal(savedNotebook.second.shown.folder, FOLDER + "/Saved");
  assert.match(savedNotebook.second.summary, /: 0 new, 0 updated, [1-9]\d* unchanged\./);
  assert.match(savedNotebook.third, /1 file was edited in Obsidian and left as it is\./);
  assert.deepEqual([savedNotebook.kept, savedNotebook.setting], ["My own index.", FOLDER + "/Saved"]);
  step("save the whole notebook as a folder of notes; saving again follows the rules");

  // A source's own icons: read its text and save it as a note. What came from this vault opens its file.
  const webSource = { id: "src-web", title: "Web page", content: "# Web page\n\nText from the web.", url: "https://example.com/page" };
  journal().push(webSource);
  const sourceRow = await inObsidian(`
    // Sources tests below use visible button labels. A fresh vault starts with an icon-only sidebar.
    app.workspace.rightSplit.setSize(420);
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    view.querySelector('[data-tab="sources"]').click();
    (await wait(() => view.querySelector('.extendlm-list-search [aria-label="Refresh"]'))).click();
    const web = await wait(() => [...view.querySelectorAll(".extendlm-source")].find((el) => el.querySelector(".extendlm-source-title")?.innerText === "Web page"), 15000);
    const labelsOf = (row) => [...row.querySelectorAll(".extendlm-source-actions button")].map((button) => button.getAttribute("aria-label"));
    const own = [...view.querySelectorAll(".extendlm-source")].map(labelsOf).find((labels) => labels.some((label) => label.startsWith("Open “")));
    const labels = labelsOf(web);
    // Hovering a row's title shows it in full.
    const hover = web.querySelector(".extendlm-source-title").getAttribute("title");
    const box = web.querySelector('input[type="checkbox"]');
    const checked = box.checked;
    // The download is a link with a file name that is clicked: caught here instead of saved.
    const downloads = [];
    const clickLink = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.hasAttribute("download")) downloads.push({ name: this.getAttribute("download"), href: this.href });
      else clickLink.call(this);
    };
    web.querySelector('[aria-label="Download as Markdown"]').click();
    const got = await wait(() => downloads[0], 15000);
    HTMLAnchorElement.prototype.click = clickLink;
    const downloaded = got ? { name: got.name, text: await (await fetch(got.href)).text() } : null;
    const switchAfterDownload = box.isConnected && box.checked === checked;
    web.querySelector('[aria-label="View text"]').click();
    const modal = await wait(() => q(".modal.extendlm-source-modal").find((m) => m.querySelector(".extendlm-source-text")), 15000);
    const shown = { title: modal.querySelector(".modal-title").innerText, text: modal.querySelector(".extendlm-source-text").innerText.replace(/\\n+/g, " | "), link: modal.querySelector(".extendlm-source-modal-actions a")?.getAttribute("href"), switchKept: box.checked === checked };
    // Saving from the dialog asks for the folder, then closes the dialog and opens the note.
    [...modal.querySelectorAll("button")].find((button) => button.innerText === "Save to vault as a note").click();
    const dialog = await wait(() => q(".modal").find((m) => m.innerText.includes("Remember this folder")), 15000);
    const input = dialog.querySelector('input[type="text"]');
    const offered = input.value;
    input.value = FOLDER + "/Sources";
    input.dispatchEvent(new Event("input"));
    [...dialog.querySelectorAll("button")].find((button) => button.innerText === "Save").click();
    const file = await wait(() => app.workspace.getActiveFile()?.path === FOLDER + "/Sources/Web page.md" && app.workspace.getActiveFile(), 15000);
    const text = file ? await app.vault.read(file) : "";
    await wait(() => q(".modal.extendlm-source-modal").length === 0, 5000);
    const closed = q(".modal.extendlm-source-modal").length === 0;
    app.workspace.getLeaf(false).detach();
    // From the row: its save icon turns into a ring while the source is saved, here while the folder is asked for.
    const rowOfWeb = () => [...view.querySelectorAll(".extendlm-source")].find((el) => el.querySelector(".extendlm-source-title")?.innerText === "Web page");
    const saveIcon = () => rowOfWeb().querySelector('[aria-label="Save to vault as a note"]');
    saveIcon().click();
    const asking = await wait(() => q(".modal").find((m) => m.innerText.includes("Remember this folder")), 15000);
    const rowSaving = { spinner: !!saveIcon().querySelector(".extendlm-spinner"), waits: saveIcon().disabled, icon: !!saveIcon().querySelector("svg"), rings: view.querySelectorAll(".extendlm-source-actions .extendlm-spinner").length };
    [...asking.querySelectorAll("button")].find((button) => button.innerText === "Cancel").click();
    await wait(() => !saveIcon().querySelector(".extendlm-spinner"), 10000);
    rowSaving.after = { spinner: !!saveIcon().querySelector(".extendlm-spinner"), waits: saveIcon().disabled, icon: !!saveIcon().querySelector("svg") };
    // With no note open there is no folder to start from: the dialog offers one of its own. Every tab
    // that shows a file is emptied; Obsidian still names the note that was open last.
    for (let round = 0; round < 5; round++) {
      const showing = [];
      app.workspace.iterateRootLeaves((leaf) => { if (leaf.getViewState().state?.file) showing.push(leaf); });
      if (showing.length === 0) break;
      for (const leaf of showing) await leaf.setViewState({ type: "empty", state: {} });
      await sleep(300);
    }
    const noNote = { tabsWithFile: 0 };
    app.workspace.iterateRootLeaves((leaf) => { if (leaf.getViewState().state?.file) noNote.tabsWithFile++; });
    saveIcon().click();
    const lone = await wait(() => q(".modal").find((m) => m.innerText.includes("Remember this folder")), 15000);
    noNote.offered = lone.querySelector('input[type="text"]').value;
    [...lone.querySelectorAll("button")].find((button) => button.innerText === "Cancel").click();
    await sleep(300);
    // And "Send open file as source" has no open file: it asks which file to send.
    const sendOpen = [...view.querySelectorAll(".extendlm-tabs-actions .extendlm-small-button")].find((button) => button.innerText.trim() === "Send open file as source");
    sendOpen.click();
    const picker = await wait(() => q(".prompt input")[0], 5000);
    noNote.picker = picker ? { placeholder: picker.getAttribute("placeholder"), files: q(".prompt .suggestion-item").length > 0 } : null;
    for (const bg of q(".modal-container .modal-bg")) bg.click();
    await sleep(300);
    noNote.pickerClosed = q(".prompt").length === 0;
    await app.workspace.getLeaf(false).openFile(note("Alpha"));
    clearNotices();
    view.querySelector('[data-tab="chat"]').click();
    return { labels, hover, own, shown, offered, path: file ? file.path : null, text, closed, setting: plugin.settings.sourceFolder, downloaded, switchAfterDownload, noNote, rowSaving };
  `);
  journal().splice(journal().indexOf(webSource), 1);
  assert.deepEqual(sourceRow.labels, ["View text", "Save to vault as a note", "Download as Markdown"]);
  assert.equal(sourceRow.hover, "Web page");
  assert.deepEqual(sourceRow.rowSaving, { spinner: true, waits: true, icon: false, rings: 1, after: { spinner: false, waits: false, icon: true } });
  assert.deepEqual(sourceRow.downloaded, { name: "Web page.md", text: sourceRow.text });
  assert.equal(sourceRow.switchAfterDownload, true);
  assert.deepEqual(sourceRow.noNote, { tabsWithFile: 0, offered: "Gemini Notebook", picker: { placeholder: "Choose a file to add as a source", files: true }, pickerClosed: true });
  assert.ok(sourceRow.own && sourceRow.own.length === 1 && sourceRow.own[0].startsWith("Open “" + FOLDER + "/"), "a source from this vault does not open its file: " + JSON.stringify(sourceRow.own));
  assert.deepEqual(sourceRow.shown, { title: "Web page", text: "Web page | Text from the web.", link: "https://example.com/page", switchKept: true });
  assert.deepEqual([sourceRow.offered, sourceRow.path, sourceRow.closed, sourceRow.setting], [FOLDER, FOLDER + "/Sources/Web page.md", true, ""]);
  assert.equal(sourceRow.text, '---\ntype: "notebooklm-source"\nnotebooklm_id: "src-web"\nsource_url: "https://example.com/page"\n---\n# Web page\n\nText from the web.\n');
  step("a source's icons show its text, save it as a note and download it; a source from this vault opens its file");

  // Several sources at once: the chosen ones become notes, and one the folder already holds is left as it is.
  const secondSource = { id: "src-web-2", title: "Second page", content: "More from the web." };
  journal().push(webSource, secondSource);
  const importedSources = await inObsidian(`
    clearNotices();
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    view.querySelector('[data-tab="sources"]').click();
    // "Save several…" stands above the list of sources, as it does above the Studio items.
    const several = await wait(() => view.querySelector('.extendlm-list-actions [aria-label="Save sources as notes"]'));
    const severalLabel = several.innerText.trim() + (view.querySelector('.extendlm-tabs-actions [aria-label="Save sources as notes"]') ? " (also in the tab bar)" : "");
    several.click();
    const modal = await wait(() => q(".modal").find((m) => m.querySelector(".modal-title")?.innerText === "Save sources as notes" && m.querySelector(".extendlm-import-row")), 15000);
    const rows = [...modal.querySelectorAll(".extendlm-import-row")];
    const offered = rows.map((row) => row.innerText.trim());
    for (const row of rows) if (["Web page", "Second page"].includes(row.innerText.trim())) row.querySelector("input").click();
    const input = modal.querySelector('input[type="text"]');
    input.value = FOLDER + "/Sources";
    input.dispatchEvent(new Event("input"));
    const counted = [...modal.querySelectorAll(".setting-item-name")].map((el) => el.innerText).find((text) => text.startsWith("Selected"));
    // The dialog saves into the vault, and its button says so.
    const saveButtons = [...modal.querySelectorAll("button")].map((button) => button.innerText).filter((text) => text === "Save" || text === "Import");
    [...modal.querySelectorAll("button")].find((button) => button.innerText === "Save").click();
    const summary = await wait(() => notices().find((text) => text.startsWith("Saved ") && text.includes(" into ")), 30000);
    const files = app.vault.getFiles().filter((file) => file.path.startsWith(FOLDER + "/Sources/")).map((file) => file.name).sort();
    const text = await app.vault.adapter.read(FOLDER + "/Sources/Second page.md");
    clearNotices();
    view.querySelector('[data-tab="chat"]').click();
    return { offered, counted, summary, files, text, severalLabel, saveButtons };
  `);
  for (const source of [webSource, secondSource]) journal().splice(journal().indexOf(source), 1);
  assert.equal(importedSources.severalLabel, "Save several…");
  assert.ok(importedSources.offered.includes("Web page") && importedSources.offered.includes("Second page") && !importedSources.offered.includes("Alpha"), "the dialog offers the wrong sources: " + importedSources.offered.join(", "));
  assert.equal(importedSources.counted, "Selected sources · 2");
  assert.equal(importedSources.summary, "Saved 1 source into " + FOLDER + "/Sources.\n1 source is already in that folder and was left as it is.");
  assert.deepEqual(importedSources.saveButtons, ["Save"]);
  assert.deepEqual(importedSources.files, ["Second page.md", "Web page.md"]);
  assert.equal(importedSources.text, '---\ntype: "notebooklm-source"\nnotebooklm_id: "src-web-2"\n---\n# Second page\n\nMore from the web.\n');
  step("import several sources as notes; one already in the folder is left as it is");

  // The list of sources can be searched, narrowed to one type of source and sorted. Gemini Notebook does not say
  // when a source was added, so there is no order by date here.
  const typedSources = [
    { id: "src-typed-1", title: "Zeta paper", type: "PDF", content: "A paper." },
    { id: "src-typed-2", title: "alpha video", type: "YOUTUBE", content: "A video." },
    { id: "src-typed-3", title: "Beta sheet", type: "DRIVE_SHEET", content: "A sheet." },
  ];
  journal().push(...typedSources);
  const sourceList = await inObsidian(`
    clearNotices();
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    view.querySelector('[data-tab="sources"]').click();
    view.querySelector('.extendlm-list-search [aria-label="Refresh"]').click();
    // While the list is read the tab shows a turning ring with a line that says so.
    const loadingRow = () => view.querySelector(".extendlm-pane:not(.is-hidden) .extendlm-list-loading");
    const loading = { spinner: !!loadingRow()?.querySelector(".extendlm-spinner"), text: loadingRow()?.innerText.trim() ?? null };
    const titles = () => [...view.querySelectorAll(".extendlm-source .extendlm-source-title")].map((el) => el.innerText);
    await wait(() => titles().includes("Beta sheet"), 20000);
    loading.left = view.querySelectorAll(".extendlm-list-loading").length;
    const pane = view.querySelector(".extendlm-pane:not(.is-hidden)");
    const pick = async (cls, value) => { const select = pane.querySelector(".extendlm-list-actions " + cls); select.value = value; select.dispatchEvent(new Event("change")); await sleep(200); };
    const options = (cls) => [...pane.querySelectorAll(".extendlm-list-actions " + cls + " option")].map((option) => option.text);
    const original = titles();
    const list = { loading, types: options(".extendlm-list-type").map((text) => text.replace(/ \\(\\d+\\)$/, "")), all: options(".extendlm-list-type")[0] === "All types (" + original.length + ")", orders: options(".extendlm-list-order"), order: pane.querySelector(".extendlm-list-order").value };
    await pick(".extendlm-list-type", "youtube");
    list.videos = titles();
    await pick(".extendlm-list-type", "drive_sheets");
    list.sheets = titles();
    await pick(".extendlm-list-type", "");
    await pick(".extendlm-list-order", "title");
    const sorted = titles();
    list.byTitle = JSON.stringify(sorted) === JSON.stringify([...original].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }))) && JSON.stringify(sorted) !== JSON.stringify(original);
    list.kept = plugin.settings.sourceOrder;
    const search = pane.querySelector(".extendlm-list-search-input");
    const type = async (words) => { search.value = words; search.dispatchEvent(new Event("input")); await sleep(200); };
    await type("PAPER");
    list.searched = titles();
    await type("no such source");
    list.none = pane.querySelector(".extendlm-pane-body").innerText.trim().split("\\n")[0];
    await type("");
    // "Save several…" opens its dialog on the type and the order of this list.
    await pick(".extendlm-list-type", "pdf");
    pane.querySelector('.extendlm-list-actions [aria-label="Save sources as notes"]').click();
    const modal = await wait(() => q(".modal").find((m) => m.querySelector(".modal-title")?.innerText === "Save sources as notes" && m.querySelector(".extendlm-import-row")), 15000);
    list.dialog = { type: modal.querySelector(".extendlm-import-view .extendlm-list-type").value, order: modal.querySelector(".extendlm-import-view .extendlm-list-order").value, rows: [...modal.querySelectorAll(".extendlm-import-row")].map((row) => row.innerText.trim()) };
    [...modal.querySelectorAll("button")].find((button) => button.innerText === "Cancel").click();
    await wait(() => q(".modal").length === 0, 10000);
    await pick(".extendlm-list-type", "");
    await pick(".extendlm-list-order", "original");
    list.back = JSON.stringify(titles()) === JSON.stringify(original);
    clearNotices();
    view.querySelector('[data-tab="chat"]').click();
    return list;
  `);
  for (const source of typedSources) journal().splice(journal().indexOf(source), 1);
  assert.ok(["All types", "Pasted text", "PDF", "YouTube", "Google Sheets"].every((name) => sourceList.types.includes(name)), "the list of source types lacks some: " + sourceList.types.join(", "));
  assert.deepEqual({ ...sourceList, types: null }, {
    loading: { spinner: true, text: "Loading sources…", left: 0 },
    types: null,
    all: true,
    orders: ["Original order", "A–Z"],
    order: "original",
    videos: ["alpha video"],
    sheets: ["Beta sheet"],
    byTitle: true,
    kept: "title",
    searched: ["Zeta paper"],
    none: "Nothing matches.",
    dialog: { type: "pdf", order: "title", rows: ["Zeta paper"] },
    back: true,
  });
  step("the list of sources is searched, narrowed to one type and sorted; its dialog starts the same way");

  // "Add files" lists the vault's files to tick, with a search, the types and an order, and sends the ticked
  // ones as sources. The dialog is the question: nothing more is asked.
  const sourcesBeforeAdd = journal().length;
  const adding = await inObsidian(`
    clearNotices();
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    await app.vault.create(FOLDER + "/Pick one.md", "The first pick.");
    await app.vault.create(FOLDER + "/Pick two.md", "The second pick.");
    await app.vault.create(FOLDER + "/Pick three.txt", "The third pick, a text file.");
    view.querySelector('[data-tab="sources"]').click();
    await sleep(300);
    const button = [...view.querySelectorAll(".extendlm-tabs-actions button")].find((item) => item.innerText.trim() === "Add files");
    const state = { tip: button.getAttribute("aria-label") };
    button.click();
    const modal = await wait(() => q(".modal").find((m) => m.querySelector(".modal-title")?.innerText === "Add files" && m.querySelector(".extendlm-import-row")), 15000);
    const titles = () => [...modal.querySelectorAll(".extendlm-import-row .extendlm-import-title")].map((el) => el.innerText);
    const pick = async (cls, value) => { const select = modal.querySelector(".extendlm-import-view " + cls); select.value = value; select.dispatchEvent(new Event("change")); await sleep(200); };
    const press = (label) => [...modal.querySelectorAll("button")].find((item) => item.innerText === label).click();
    const counted = () => [...modal.querySelectorAll(".setting-item-name")].map((el) => el.innerText).find((text) => text.startsWith("Selected"));
    const filter = modal.querySelector('input[type="search"]');
    state.folderField = !!modal.querySelector('input[type="text"]');
    state.orders = [...modal.querySelectorAll(".extendlm-import-view .extendlm-list-order option")].map((option) => option.text);
    // The files that changed last come first.
    state.newestFirst = titles().slice(0, 3).sort();
    state.types = [...modal.querySelectorAll(".extendlm-import-view .extendlm-list-type option")].map((option) => option.text.replace(/ \\(\\d+\\)$/, ""));
    // A file the notebook already has says so.
    const marks = [...modal.querySelectorAll(".extendlm-import-row")].map((row) => ({ title: row.querySelector(".extendlm-import-title").innerText, detail: row.querySelector(".extendlm-import-detail").innerText }));
    state.inNotebook = marks.filter((row) => row.detail.endsWith("· in notebook")).map((row) => row.title.split("/").pop());
    state.pickMarked = marks.filter((row) => /Pick /.test(row.title) && row.detail.includes("in notebook")).length;
    // The list of folders narrows the files to one folder and what lies below it.
    const folderSelect = modal.querySelector(".extendlm-import-view .extendlm-list-folder");
    const inFolder = async (value) => { folderSelect.value = value; folderSelect.dispatchEvent(new Event("change")); await sleep(200); };
    const sub = [...folderSelect.options].map((option) => option.value).find((value) => value.startsWith(FOLDER + "/"));
    state.folders = { first: folderSelect.options[0].text.replace(/ \\(\\d+\\)$/, ""), hasTestFolder: [...folderSelect.options].some((option) => option.value === FOLDER), row: [...modal.querySelector(".extendlm-import-view").children].map((child) => child.className.split(" ").pop()) };
    const everything = titles().length;
    await inFolder(sub);
    state.inSubfolder = { found: !!sub, some: titles().length > 0, fewer: titles().length < everything, all: titles().every((title) => title.startsWith(sub + "/")) };
    await inFolder(FOLDER);
    state.withSubfolders = titles().some((title) => title.startsWith(sub + "/")) && titles().some((title) => title.startsWith(FOLDER + "/Pick"));
    await inFolder("/");
    state.backToAll = titles().length === everything;
    filter.value = "pick";
    filter.dispatchEvent(new Event("input"));
    await sleep(200);
    state.searched = [...modal.querySelectorAll(".extendlm-import-row")].map((row) => row.querySelector(".extendlm-import-title").innerText + " | " + row.querySelector(".extendlm-import-detail").innerText).sort();
    await pick(".extendlm-list-type", "note");
    state.notes = titles().sort();
    press("Select visible");
    state.twoTicked = counted();
    await pick(".extendlm-list-type", "");
    [...modal.querySelectorAll(".extendlm-import-row")].find((row) => row.innerText.includes("Pick three.txt")).querySelector("input").click();
    state.threeTicked = counted();
    press("Add");
    state.summary = await wait(() => notices().find((text) => text.includes("3 added")), 60000);
    // No second question about sending several.
    state.dialogsAfter = q(".modal").length;
    clearNotices();
    view.querySelector('[data-tab="chat"]').click();
    return state;
  `);
  // What the dialog marked as in the notebook is in the notebook, and it marked something.
  const journalTitles = journal().map((source) => source.title);
  assert.ok(adding.inNotebook.length > 0 && adding.inNotebook.every((title) => journalTitles.includes(title)), "the Add files dialog marks the wrong files as in the notebook: " + JSON.stringify(adding.inNotebook) + " of " + JSON.stringify(journalTitles));
  const pickedTitles = journal().filter((source) => /^Pick /.test(source.title)).map((source) => source.title).sort();
  assert.deepEqual(pickedTitles, ["Pick one", "Pick three.txt", "Pick two"], "Add files sent the wrong files");
  assert.equal(journal().length - sourcesBeforeAdd, 3);
  assert.ok(["All types", "Note", "Text file"].every((name) => adding.types.includes(name)), "the Add files dialog lacks types: " + adding.types.join(", "));
  assert.deepEqual({ ...adding, types: null, inNotebook: null }, {
    tip: "Choose files of your vault and send them to the notebook as sources",
    types: null,
    inNotebook: null,
    pickMarked: 0,
    folderField: false,
    orders: ["Newest", "Oldest", "A–Z"],
    newestFirst: [FOLDER + "/Pick one", FOLDER + "/Pick three.txt", FOLDER + "/Pick two"],
    folders: { first: "All folders", hasTestFolder: true, row: ["extendlm-list-type", "extendlm-list-folder", "extendlm-list-order"] },
    inSubfolder: { found: true, some: true, fewer: true, all: true },
    withSubfolders: true,
    backToAll: true,
    searched: [FOLDER + "/Pick one | Note", FOLDER + "/Pick three.txt | Text file", FOLDER + "/Pick two | Note"],
    notes: [FOLDER + "/Pick one", FOLDER + "/Pick two"],
    twoTicked: "Selected files · 2",
    threeTicked: "Selected files · 3",
    summary: "“Journal”: 3 added, 0 updated, 0 unchanged.",
    dialogsAfter: 0,
  });
  for (const source of journal().filter((item) => /^Pick /.test(item.title))) journal().splice(journal().indexOf(source), 1);
  await inObsidian(`await plugin.sources(true); return true;`);
  step("Add files ticks several files of the vault in one dialog and sends them as sources");

  // While files are sent, the Sources tab says "Importing…" under its buttons. The link opens what is being
  // sent right now, with Stop and Close.
  const importing = await inObsidian(`
    clearNotices();
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    const halt = FOLDER + "/Halt";
    await app.vault.createFolder(halt);
    for (const name of ["Halt one", "Halt two", "Halt three"]) await app.vault.create(halt + "/" + name + ".md", name + ".");
    view.querySelector('[data-tab="sources"]').click();
    await sleep(300);
    const pane = () => view.querySelector(".extendlm-pane:not(.is-hidden)");
    const link = () => pane().querySelector(".extendlm-importing:not(.is-hidden) .extendlm-sources-link");
    const tabButton = (label) => [...view.querySelectorAll(".extendlm-tabs-actions button")].find((item) => item.innerText.trim() === label);
    const press = (modal, label) => [...modal.querySelectorAll("button")].find((item) => item.innerText.trim() === label).click();
    const shown = (dialog) => ({ lines: [...dialog.querySelectorAll(".extendlm-importing-run > div, .extendlm-importing-none")].map((el) => el.innerText.trim()), spinner: !!dialog.querySelector(".extendlm-spinner"), buttons: [...dialog.querySelectorAll("button")].filter((item) => item.innerText.trim()).map((item) => item.innerText.trim() + (item.disabled ? " (off)" : "")) });
    const importingDialog = () => wait(() => q(".modal").find((m) => m.querySelector(".modal-title")?.innerText === "Importing"), 10000);
    const state = { atRest: !!link() };
    // Each file waits at a gate, so what the plugin shows meanwhile can be read.
    const put = plugin.sync.putSource.bind(plugin.sync);
    let gate = null;
    let held = 0;
    plugin.sync.putSource = async (...args) => { held++; await new Promise((resolve) => (gate = resolve)); return put(...args); };
    const letOneGo = async () => { const go = await wait(() => gate, 15000); gate = null; go(); };
    // Add files: the three files, ticked in the dialog.
    tabButton("Add files").click();
    const adding = await wait(() => q(".modal").find((m) => m.querySelector(".modal-title")?.innerText === "Add files" && m.querySelector(".extendlm-import-row")), 15000);
    const filter = adding.querySelector('input[type="search"]');
    filter.value = "halt";
    filter.dispatchEvent(new Event("input"));
    await sleep(300);
    press(adding, "Select visible");
    press(adding, "Add");
    await wait(() => held === 1, 20000);
    const first = link();
    state.link = first ? { text: first.innerText.trim(), spinner: !!first.parentElement.querySelector(".extendlm-spinner"), underButtons: !!(view.querySelector(".extendlm-tabs-actions").compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING), aboveSearch: !!(first.compareDocumentPosition(pane().querySelector(".extendlm-list-search")) & Node.DOCUMENT_POSITION_FOLLOWING) } : null;
    first.click();
    let dialog = await importingDialog();
    state.first = shown(dialog);
    await letOneGo();
    await wait(() => held === 2, 20000);
    state.second = shown(dialog).lines;
    // Stop ends it there: what was sent stays, and the files that follow are not sent.
    press(dialog, "Stop");
    state.stopping = shown(dialog);
    await letOneGo();
    await wait(() => !link(), 20000);
    state.stopped = { ...shown(dialog), link: !!link(), held };
    press(dialog, "Close");
    await wait(() => q(".modal").length === 0, 10000);
    // Import folder: the same link, and the dialog names the folder. What the notebook has is not sent again.
    clearNotices();
    tabButton("Import folder").click();
    const importDialog = await wait(() => q(".modal").find((m) => m.querySelector(".modal-title")?.innerText === "Import folder"), 15000);
    await sleep(300);
    const field = importDialog.querySelector("input.extendlm-folder-search");
    field.value = halt;
    field.dispatchEvent(new Event("input"));
    await sleep(200);
    const heldBefore = held;
    press(importDialog, "Import");
    await wait(() => held === heldBefore + 1, 20000);
    state.folderLink = !!link();
    link().click();
    dialog = await importingDialog();
    state.folder = shown(dialog).lines.map((line) => line.replace(halt, "HALT"));
    const deadline = Date.now() + 30000;
    while (link() && Date.now() < deadline) {
      if (gate) { const go = gate; gate = null; go(); }
      await sleep(100);
    }
    state.done = { ...shown(dialog), link: !!link() };
    press(dialog, "Close");
    await wait(() => q(".modal").length === 0, 10000);
    delete plugin.sync.putSource;
    view.querySelector('[data-tab="chat"]').click();
    return state;
  `);
  assert.equal(importing.atRest, false);
  assert.deepEqual(importing.link, { text: "Importing…", spinner: true, underButtons: true, aboveSearch: true });
  assert.deepEqual([importing.first.lines[0], importing.first.spinner, importing.first.buttons], ["Files are being sent to “Journal”.", true, ["Stop", "Close"]]);
  assert.match(importing.first.lines[1], /^Sending 1 of 3: Halt (one|two|three)$/);
  assert.match(importing.second[1], /^Sending 2 of 3: Halt (one|two|three)$/);
  assert.deepEqual(importing.stopping, { lines: ["Files are being sent to “Journal”.", "Stopping…"], spinner: true, buttons: ["Stop (off)", "Close"] });
  assert.deepEqual(importing.stopped, { lines: ["Nothing is being imported right now."], spinner: false, buttons: ["Close"], link: false, held: 2 });
  assert.equal(importing.folderLink, true);
  assert.equal(importing.folder[0], "“HALT” is being imported into “Journal”.");
  assert.match(importing.folder[1], /^Sending 1 of [12]: Halt (one|two|three)$/);
  assert.deepEqual(importing.done, { lines: ["Nothing is being imported right now."], spinner: false, buttons: ["Close"], link: false });
  assert.deepEqual(journal().map((source) => source.title).filter((title) => title.startsWith("Halt")).sort(), ["Halt one", "Halt three", "Halt two"], "the stopped files were not sent once each");
  step("Importing… shows while files are sent, with what is sent right now, Stop and Close");

  // "Import folder" sends the files of a folder to the notebook as sources, once. With auto sync the folder is
  // kept in sync: a file that is added later goes by itself, each file once, as far as the notebook has room.
  // "Synced folders" lists the folders with auto sync and removes one. The gauge shows what the plan allows.
  const sourcesBeforeWatch = journal().length;
  const watching = await inObsidian(`
    clearNotices();
    const setServer = (values) => requestUrl({ url: ${JSON.stringify(server.origin)} + "/__set", method: "POST", contentType: "application/json", body: JSON.stringify(values) });
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    const inbox = FOLDER + "/Inbox";
    const clips = FOLDER + "/Clips";
    const once = FOLDER + "/Once";
    for (const folder of [inbox, clips, once]) await app.vault.createFolder(folder);
    await app.vault.create(inbox + "/First clip.md", "The first clip.");
    await app.vault.create(inbox + "/Second clip.md", "The second clip.");
    await app.vault.create(inbox + "/Empty.md", "");
    await app.vault.create(clips + "/Other clip.md", "Another clip.");
    await app.vault.create(once + "/Single clip.md", "A clip that is imported once.");
    view.querySelector('[data-tab="sources"]').click();
    await sleep(300);
    const tabButtons = () => [...view.querySelectorAll(".extendlm-tabs-actions button")];
    const importButton = () => tabButtons().find((button) => button.innerText.trim() === "Import folder");
    const syncedIcon = () => view.querySelector('.extendlm-list-search [aria-label*="synced folder"]');
    const importDialog = () => wait(() => q(".modal").find((m) => m.querySelector(".modal-title")?.innerText === "Import folder"), 15000);
    const syncedDialog = () => wait(() => q(".modal").find((m) => m.querySelector(".modal-title")?.innerText === "Synced folders"), 15000);
    const noDialog = () => wait(() => q(".modal").length === 0, 10000);
    const press = (modal, label) => [...modal.querySelectorAll("button")].find((button) => button.innerText.trim() === label).click();
    const sentNotice = (count, folder) => wait(() => notices().find((text) => text.startsWith("Sent " + count + " new file") && text.includes(folder + "”")), 30000);
    const lines = (modal) => [...modal.querySelectorAll(".extendlm-watch-info > div")].map((el) => el.innerText);
    const rows = (modal) => [...modal.querySelectorAll(".extendlm-watch-list .setting-item")].map((item) => [item.querySelector(".setting-item-name").innerText, item.querySelector(".setting-item-description").innerText, [...item.querySelectorAll("button")].map((button) => button.innerText.trim()).join(",")].join(" | "));
    const footer = (modal) => { const item = [...modal.querySelectorAll(".modal-content > .setting-item")].pop(); return item.querySelector(".setting-item-name").innerText + " | " + [...item.querySelectorAll("button")].map((button) => button.innerText.trim()).join(","); };
    // The folder is a search field with the vault's folders under it.
    const folderField = (modal) => modal.querySelector("input.extendlm-folder-search");
    const offers = () => { const box = q(".suggestion-container").pop(); return box ? [...box.querySelectorAll(".suggestion-item")].map((item) => item.innerText) : []; };
    const typeFolder = async (modal, value) => { const input = folderField(modal); input.value = value; input.dispatchEvent(new Event("input")); await sleep(200); };
    const syncSwitch = (modal) => modal.querySelector(".extendlm-folder-sync .checkbox-container");
    const syncText = (modal) => modal.querySelector(".extendlm-folder-sync .setting-item-description").innerText;
    // The tab bar has the three ways to add to the notebook; the tab's tools stand after the search field.
    const searchRow = () => view.querySelector(".extendlm-pane:not(.is-hidden) .extendlm-list-search");
    const state = {
      labelled: tabButtons().map((button) => button.innerText.trim()).filter(Boolean),
      tabBarIcons: tabButtons().filter((button) => !button.innerText.trim()).length,
      searchRow: [...searchRow().children].map((child) => (child.tagName === "INPUT" ? "search" : child.getAttribute("aria-label"))),
      syncedIconAtFirst: !!syncedIcon(),
    };
    // Once, without auto sync: the files go, and the folder is not kept in sync.
    importButton().click();
    let modal = await importDialog();
    state.autoSyncOff = !syncSwitch(modal).classList.contains("is-enabled");
    // The folder is not typed out: clicking the field lists the vault's folders by path, without the vault's
    // top folder and without an offer to create one. Typing narrows the list, and a click picks a folder.
    // The dialog gives its button the focus a moment after it opens: the list does not open by itself.
    await sleep(300);
    const field = folderField(modal);
    const openedByItself = offers().length > 0;
    field.focus();
    const all = (await wait(() => (offers().length ? offers() : null), 5000)) || [];
    const byPath = [...all].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
    state.folders = { select: !!modal.querySelector("select"), openedByItself, placeholder: field.getAttribute("placeholder"), lists: [inbox, clips, once, FOLDER].every((folder) => all.includes(folder)), top: all.some((folder) => folder === "" || folder === "/"), create: all.some((text) => text.startsWith("Create folder")), sorted: JSON.stringify(all) === JSON.stringify(byPath) };
    field.value = "inb";
    field.dispatchEvent(new Event("input"));
    const narrowed = (await wait(() => (offers().length > 0 && offers().length < all.length ? offers() : null), 5000)) || [];
    state.folders.narrowed = narrowed.length > 0 && narrowed.includes(inbox) && narrowed.every((folder) => folder.toLowerCase().includes("inb"));
    [...q(".suggestion-container").pop().querySelectorAll(".suggestion-item")].find((item) => item.innerText === inbox).click();
    await sleep(300);
    state.folders.picked = field.value === inbox;
    state.folders.info = lines(modal)[0];
    // With a choice in the field, a click on it shows the whole list again, the choice marked.
    field.click();
    state.folders.wholeAgain = !!(await wait(() => offers().length === all.length, 5000));
    state.folders.marked = [...q(".suggestion-container").pop().querySelectorAll(".suggestion-item.extendlm-chosen-folder")].map((item) => item.innerText === inbox);
    state.syncText = syncText(modal);
    await typeFolder(modal, "");
    state.top = lines(modal)[0];
    await typeFolder(modal, once);
    state.info = await wait(() => (lines(modal).length === 2 ? lines(modal) : null), 15000);
    state.buttons = [...modal.querySelectorAll("button")].map((button) => button.innerText.trim()).filter(Boolean);
    press(modal, "Import");
    state.once = await sentNotice(1, "Once");
    state.closes = !!(await noDialog());
    state.afterOnce = { synced: plugin.settings.watches.length, icon: !!syncedIcon() };
    // A second time there is nothing to import: the dialog says so and stays. The list of folders is read
    // again every time the dialog opens: a folder that was made in the meantime is in it.
    const madeLater = FOLDER + "/Made later";
    await app.vault.createFolder(madeLater);
    clearNotices();
    importButton().click();
    modal = await importDialog();
    await sleep(300);
    folderField(modal).focus();
    state.fresh = !!(await wait(() => offers().includes(madeLater), 5000));
    await typeFolder(modal, once);
    state.infoAgain = lines(modal)[0];
    press(modal, "Import");
    state.nothing = await wait(() => notices().find((text) => text.includes("already has every file")), 10000);
    state.stays = q(".modal").length === 1;
    // With auto sync: the folder is imported and kept in sync from then on.
    clearNotices();
    await typeFolder(modal, inbox);
    syncSwitch(modal).click();
    press(modal, "Import");
    state.first = await sentNotice(2, "Inbox");
    state.started = notices().find((text) => text.includes("is kept in sync with")) ?? null;
    await noDialog();
    await wait(() => syncedIcon(), 10000);
    state.tipOne = syncedIcon().getAttribute("aria-label");
    clearNotices();
    importButton().click();
    modal = await importDialog();
    await typeFolder(modal, clips);
    syncSwitch(modal).click();
    press(modal, "Import");
    state.second = await sentNotice(1, "Clips");
    await noDialog();
    // The dialog says of a folder that it is kept in sync already.
    importButton().click();
    modal = await importDialog();
    await typeFolder(modal, inbox);
    state.alreadySynced = syncText(modal).endsWith("This folder is already kept in sync with “Journal”.");
    press(modal, "Cancel");
    await noDialog();
    state.watched = plugin.settings.watches.map((watch) => watch.folder + " for " + watch.notebookId);
    state.tipTwo = syncedIcon().getAttribute("aria-label");
    state.searchRowSynced = [...searchRow().children].map((child) => (child.tagName === "INPUT" ? "search" : child.getAttribute("aria-label").split(":")[0]));
    // "Synced folders" lists them with what is left in each.
    syncedIcon().click();
    modal = await syncedDialog();
    state.listTwo = rows(modal);
    state.footerTwo = footer(modal);
    press(modal, "Close");
    await noDialog();
    // A file that is added later waits until it is whole, then goes by itself. Not in the folder that was imported once.
    clearNotices();
    await app.vault.create(clips + "/Third clip.md", "The third clip.");
    await app.vault.create(once + "/Later in once.md", "Not sent: its folder was imported once.");
    await plugin.syncWatchedFolders();
    state.tooSoon = notices().filter((text) => text.startsWith("Sent")).length;
    plugin.watchSettle = { note: 0, file: 0 };
    await plugin.syncWatchedFolders();
    state.later = await sentNotice(1, "Clips");
    // A file that changes is not sent again, and a file that is deleted leaves its source.
    clearNotices();
    await app.vault.modify(app.vault.getFileByPath(inbox + "/First clip.md"), "The first clip, reworded.");
    await app.vault.delete(app.vault.getFileByPath(inbox + "/Second clip.md"));
    await plugin.syncWatchedFolders();
    state.afterChange = notices().filter((text) => text.startsWith("Sent")).length;
    // A full notebook: said once, and the file goes when there is room again.
    const count = (await plugin.sources(true)).filter((source) => source.kind === "source").length;
    await setServer({ sourceLimit: count });
    plugin.limitsCache.clear();
    await app.vault.create(inbox + "/Fourth clip.md", "The fourth clip.");
    await plugin.syncWatchedFolders();
    state.full = notices().find((text) => text.includes("is full")) ?? null;
    state.fullKept = plugin.settings.watches.map((watch) => watch.full === true);
    clearNotices();
    await plugin.syncWatchedFolders();
    state.fullAgain = notices().filter((text) => text.includes("is full")).length;
    // A folder that is removed is not kept in sync any more; the other is.
    syncedIcon().click();
    modal = await syncedDialog();
    state.listFull = rows(modal);
    [...modal.querySelectorAll(".extendlm-watch-list .setting-item")].find((item) => item.querySelector(".setting-item-name").innerText === clips).querySelector("button").click();
    state.removed = await wait(() => notices().find((text) => text.includes("no longer kept in sync")), 10000);
    state.listAfterRemove = await wait(() => (rows(modal).length === 1 ? rows(modal).map((row) => row.split(" | ")[0]).concat(footer(modal)) : null), 10000);
    await app.vault.create(clips + "/Fifth clip.md", "Not sent: its folder is no longer kept in sync.");
    await setServer({ sourceLimit: 300 });
    plugin.limitsCache.clear();
    clearNotices();
    press(modal, "Sync now");
    state.room = await sentNotice(1, "Inbox");
    state.fullCleared = plugin.settings.watches.map((watch) => watch.full === true);
    await wait(() => rows(modal).length === 1 && /1 new file is empty/.test(rows(modal)[0]) && !/full/.test(rows(modal)[0]), 15000);
    press(modal, "Close");
    await noDialog();
    // The gauge at the top right, between the accounts' reload and the gear: the plan, how full the notebook
    // is, and the usage meter.
    const topRight = [...view.querySelectorAll(".extendlm-account-row button")].map((button) => button.getAttribute("aria-label"));
    state.gaugeBetween = topRight.indexOf("Gemini Notebook limits and usage") === topRight.indexOf("Read the Google accounts and notebooks from your browser again") + 1 && topRight.indexOf("Plugin settings") === topRight.indexOf("Gemini Notebook limits and usage") + 1;
    state.gaugeInSources = !!view.querySelector('.extendlm-tabs-actions [aria-label="Gemini Notebook limits and usage"]');
    view.querySelector('.extendlm-account-row [aria-label="Gemini Notebook limits and usage"]').click();
    const limits = await wait(() => q(".modal").find((m) => m.querySelector(".modal-title")?.innerText === "Gemini Notebook limits" && m.querySelector(".extendlm-limit-value")), 20000);
    state.limits = [...limits.querySelectorAll(".setting-item")].filter((item) => item.querySelector(".setting-item-name").innerText).map((item) => item.querySelector(".setting-item-name").innerText + ": " + (item.querySelector(".extendlm-limit-value")?.innerText ?? item.querySelector(".setting-item-description").innerText));
    state.limitNotes = [...limits.querySelectorAll(".setting-item")].filter((item) => item.querySelector(".extendlm-limit-value") && item.querySelector(".setting-item-description").innerText).map((item) => item.querySelector(".setting-item-description").innerText.replace(/Starts anew .*/, "Starts anew WHEN."));
    press(limits, "Close");
    await noDialog();
    // Removing the last folder leaves the sources where they are, and the icon for the list goes.
    clearNotices();
    syncedIcon().click();
    modal = await syncedDialog();
    modal.querySelector(".extendlm-watch-list .setting-item button").click();
    await wait(() => plugin.settings.watches.length === 0, 10000);
    state.listAtEnd = await wait(() => (rows(modal).length === 0 ? modal.querySelector(".modal-content > .extendlm-muted")?.innerText ?? "no line" : null), 10000);
    state.footerAtEnd = footer(modal);
    press(modal, "Close");
    await wait(() => !syncedIcon(), 10000);
    state.iconAtEnd = !!syncedIcon();
    plugin.watchSettle = { note: 120000, file: 20000 };
    clearNotices();
    view.querySelector('[data-tab="chat"]').click();
    return state;
  `);
  const clipTitles = journal().filter((source) => / clip$/.test(source.title)).map((source) => source.title).sort();
  const inboxFolder = FOLDER + "/Inbox";
  const clipsFolder = FOLDER + "/Clips";
  const onceFolder = FOLDER + "/Once";
  const idle = "The notebook has every file of the folder.";
  const emptyWaits = "1 new file is empty or still being written, and is sent when it is done.";
  const syncDesc = "Keep the folder in sync: a file that is added to it later is sent to the notebook by itself. Each file is sent once; a file you change later is not sent again, and deleting or moving a file leaves its source in the notebook.";
  assert.deepEqual(clipTitles, ["First clip", "Fourth clip", "Other clip", "Second clip", "Single clip", "Third clip"], "the folders sent the wrong files");
  assert.equal(journal().length - sourcesBeforeWatch, 6);
  assert.ok(!journal().some((source) => source.title === "Empty" || source.title === "Later in once"), "an empty file, or a file of a folder that was imported once, was sent");
  assert.deepEqual(watching, {
    labelled: ["Send open file as source", "Add files", "Import folder"],
    tabBarIcons: 0,
    searchRow: ["search", "Import notebook notes", "Sync linked notes", "Refresh"],
    syncedIconAtFirst: false,
    autoSyncOff: true,
    folders: {
      select: false,
      openedByItself: false,
      placeholder: "Choose a folder…",
      lists: true,
      top: false,
      create: false,
      sorted: true,
      narrowed: true,
      picked: true,
      info: "2 files of this folder are not in the notebook yet and are imported now.",
      wholeAgain: true,
      marked: [true],
    },
    syncText: syncDesc,
    top: "Choose a folder of your vault. The vault's top folder cannot be imported.",
    info: ["1 file of this folder is not in the notebook yet and is imported now.", "“Journal” has " + sourcesBeforeWatch + " of 300 sources."],
    buttons: ["Import", "Cancel"],
    once: "Sent 1 new file from “" + onceFolder + "” to “Journal”.",
    closes: true,
    afterOnce: { synced: 0, icon: false },
    fresh: true,
    infoAgain: "The notebook already has every file of this folder.",
    nothing: "The notebook already has every file of this folder.",
    stays: true,
    first: "Sent 2 new files from “" + inboxFolder + "” to “Journal”.",
    started: "“" + inboxFolder + "” is kept in sync with “Journal”.",
    tipOne: "1 synced folder: its new files are sent as sources",
    second: "Sent 1 new file from “" + clipsFolder + "” to “Journal”.",
    alreadySynced: true,
    watched: [inboxFolder + " for nb-journal", clipsFolder + " for nb-journal"],
    tipTwo: "2 synced folders: their new files are sent as sources",
    searchRowSynced: ["search", "2 synced folders", "Import notebook notes", "Sync linked notes", "Refresh"],
    listTwo: [inboxFolder + " | Sent to “Journal”. " + emptyWaits + " | Remove", clipsFolder + " | Sent to “Journal”. " + idle + " | Remove"],
    footerTwo: "2 folders are kept in sync | Sync now,Close",
    tooSoon: 0,
    later: "Sent 1 new file from “" + clipsFolder + "” to “Journal”.",
    afterChange: 0,
    full: "“Journal” is full (" + (sourcesBeforeWatch + 5) + " sources). New files in “" + inboxFolder + "” wait until there is room.",
    fullKept: [true, false],
    fullAgain: 0,
    listFull: [inboxFolder + " | Sent to “Journal”. The notebook is full: new files wait until there is room. " + emptyWaits + " | Remove", clipsFolder + " | Sent to “Journal”. " + idle + " | Remove"],
    removed: "“" + clipsFolder + "” is no longer kept in sync. Its sources stay in the notebook.",
    listAfterRemove: [inboxFolder, "1 folder is kept in sync | Sync now,Close"],
    room: "Sent 1 new file from “" + inboxFolder + "” to “Journal”.",
    fullCleared: [false],
    limits: [
      "Plan: Google AI Pro",
      "Sources in “Journal”: " + (sourcesBeforeWatch + 6) + " of 300",
      watching.limits[2],
      "5-hour usage: 73% left",
      "Weekly usage: 91% left",
      "Not enough left now for: Video overview",
    ],
    gaugeBetween: true,
    gaugeInSources: false,
    limitNotes: ["Your plan takes up to 300 sources in one notebook.", "Your plan takes up to 500 notebooks in this account.", "Starts anew WHEN."],
    listAtEnd: "No folder is kept in sync. “Import folder” with auto sync adds one.",
    footerAtEnd: " | Close",
    iconAtEnd: false,
  });
  assert.match(watching.limits[2], /^Notebooks: \d+ of 500$/);
  // The later steps count the notebook's sources: the clips leave it again.
  for (const source of journal().filter((item) => / clip$/.test(item.title))) journal().splice(journal().indexOf(source), 1);
  await inObsidian(`await plugin.sources(true); return true;`);
  step("Import folder sends a folder's files once or keeps the folder in sync; Synced folders lists and removes them; the gauge shows the limits");

  const oldIds = journal().map((source) => source.id);
  const attachments = await inObsidian(`
    const files = [note("Alpha"), note("Beta")];
    for (const file of files) await app.vault.append(file, "\\nChanged for chat.\\n");
    await sleep(300);
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view;
    const input = view.contentEl.querySelector(".extendlm-input");
    view.contextFiles = files;
    input.value = "Which files changed?";
    const sending = view.ask();
    const modal = await wait(() => q(".modal").find((m) => m.querySelector(".extendlm-replacements")));
    const titles = [...modal.querySelectorAll("li")].map((li) => li.innerText);
    [...modal.querySelectorAll("button")].find((b) => b.innerText === "Cancel").click();
    await sending;
    return { titles, draft: input.value, turns: view.contentEl.querySelectorAll(".extendlm-answer").length };
  `);
  assert.deepEqual(attachments, { titles: ["Alpha", "Beta"], draft: "Which files changed?", turns: 3 });
  assert.deepEqual(journal().map((source) => source.id), oldIds);
  assert.equal(server.state.questions.length, 3);
  step("one confirmation for two chat attachments, cancellation preserves the draft and sends nothing");

  const cleared = await inObsidian(`
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    const startNew = (choice) => {
      view.querySelector('.extendlm-tabs-actions [aria-label="New chat"]').click();
      q(".modal button").find((button) => button.innerText === choice).click();
    };
    startNew("Cancel");
    await sleep(300);
    const kept = view.querySelectorAll(".extendlm-answer").length;
    startNew("Clear and start new");
    await wait(() => view.querySelector(".extendlm-empty"));
    return { kept, remaining: view.querySelectorAll(".extendlm-answer").length, saved: plugin.savedChat("nb-journal").turns.length };
  `);
  assert.deepEqual(cleared, { kept: 3, remaining: 0, saved: 0 });
  step("New chat retains the conversation on cancel and clears it on confirmation");

  // A conversation that was held in the browser: restored, continued, replaced only when asked, and saved.
  const citedNote = journal()[0].title;
  server.state.chats["nb-journal"] = {
    conversation_id: "conv-browser",
    turns: [
      { question: "Asked in the browser?", answer: "Yes, in the browser [1].", citations: [{ index: 0, citation_number: 1, source_ids: [journal()[0].id], source_start: 0, source_end: 6, source_text: "quoted", answer_ranges: [] }], citation_mappings: [] },
      { question: "And a second one?", answer: "Also yes.", citations: [], citation_mappings: [] },
    ],
  };
  const restored = await inObsidian(`
    clearNotices();
    // The files attached two steps ago would ask for a replacement again.
    app.workspace.getLeavesOfType("extendlm-chat")[0].view.contextFiles = [];
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    const act = (label) => view.querySelector('.extendlm-tabs-actions [aria-label="' + label + '"]');
    act("Restore chat from Gemini Notebook").click();
    await wait(() => view.querySelectorAll(".extendlm-answer:not(.is-pending)").length === 2 && view.querySelectorAll(".extendlm-answer-actions").length === 2, 30000);
    const questions = [...view.querySelectorAll(".extendlm-question")].map((el) => el.innerText);
    const linked = view.querySelectorAll(".extendlm-answer-text button.extendlm-cite-link").length;
    const notice = notices().find((text) => /Loaded/.test(text));
    await askInChat(view, "Continued in Obsidian?", 3);
    // Restoring what is already shown changes nothing.
    clearNotices();
    act("Restore chat from Gemini Notebook").click();
    const same = await wait(() => notices().find((text) => /already shows/.test(text)), 15000);
    return { questions, linked, notice, same, kept: plugin.savedChat("nb-journal").turns.length, modals: q(".modal").length };
  `);
  assert.deepEqual(restored.questions, ["Asked in the browser?", "And a second one?"]);
  assert.equal(restored.linked, 1);
  assert.match(restored.notice, /Loaded 2 questions from Gemini Notebook/);
  assert.equal(server.state.questions.at(-1).conversation_id, "conv-browser");
  assert.match(restored.same, /already shows this chat/);
  assert.deepEqual([restored.kept, restored.modals], [3, 0]);
  step("restore the browser's chat and continue it");

  server.state.chats["nb-journal"].turns.push({ question: "Asked later in the browser?", answer: "Later, yes.", citations: [], citation_mappings: [] });
  const replaced = await inObsidian(`
    clearNotices();
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    const restore = async (choice) => {
      view.querySelector('.extendlm-tabs-actions [aria-label="Restore chat from Gemini Notebook"]').click();
      const modal = await wait(() => q(".modal").find((m) => m.innerText.includes("Replace the chat in the sidebar?")), 15000);
      [...modal.querySelectorAll("button")].find((button) => button.innerText === choice).click();
    };
    await restore("Cancel");
    await sleep(500);
    const afterCancel = view.querySelectorAll(".extendlm-question").length;
    await restore("Replace");
    await wait(() => view.querySelectorAll(".extendlm-question").length === 4, 15000);
    const afterReplace = [...view.querySelectorAll(".extendlm-question")].map((el) => el.innerText).pop();
    // The conversation is written into a note of its own, in a folder that is asked for.
    await app.workspace.getLeaf(false).openFile(note("Alpha"));
    clearNotices();
    const saveButton = () => view.querySelector('.extendlm-tabs-actions [aria-label="Save chat as a note"]');
    const saveDialog = () => wait(() => q(".modal").find((m) => m.innerText.includes("Remember this folder")), 15000);
    const press = (modal, label) => [...modal.querySelectorAll("button")].find((button) => button.innerText === label).click();
    const savedNote = (not) => wait(() => { const file = app.workspace.getActiveFile(); return file && /^Chat with Journal/.test(file.basename) && file.path !== not && file; }, 15000);
    // It starts at the folder of the open note, whatever the folder for Studio files is. Backing out saves nothing.
    const studioFolder = plugin.settings.studioFolder;
    plugin.settings.studioFolder = "Elsewhere";
    saveButton().click();
    let dialog = await saveDialog();
    const offered = dialog.querySelector('input[type="text"]').value;
    press(dialog, "Cancel");
    plugin.settings.studioFolder = studioFolder;
    await sleep(500);
    const backedOut = { saved: notices().filter((text) => /Saved the chat/.test(text)).length, setting: plugin.settings.chatFolder, active: app.workspace.getActiveFile().basename };
    // A folder of one's own, remembered for later.
    saveButton().click();
    dialog = await saveDialog();
    // Next to where the note goes, the dialog offers to keep it in sync afterwards: a switch that is off until
    // it is turned on.
    const syncRow = dialog.querySelector(".extendlm-chat-sync");
    const syncSwitch = syncRow.querySelector(".checkbox-container");
    const syncText = () => syncRow.querySelector(".setting-item-description").innerText;
    const sync = { name: syncRow.querySelector(".setting-item-name").innerText, offAtFirst: !syncSwitch.classList.contains("is-enabled") && plugin.settings.chatSync === false, textOff: syncText(), buttons: syncRow.querySelectorAll("button").length };
    syncSwitch.click();
    sync.text = syncText();
    const input = dialog.querySelector('input[type="text"]');
    input.focus();
    input.value = FOLDER + "/Chats/";
    input.dispatchEvent(new Event("input"));
    const field = { placeholder: input.getAttribute("placeholder"), hint: dialog.querySelector(".setting-item-description").innerText, offer: await wait(() => q(".suggestion-container .suggestion-item").map((el) => el.innerText).find((text) => text.startsWith("Create folder")), 5000) };
    dialog.querySelector(".checkbox-container").click();
    press(dialog, "Save");
    const saved = await wait(() => notices().find((text) => /Saved the chat to/.test(text)), 15000);
    const file = await savedNote(null);
    sync.first = plugin.settings.chatNote?.path === file?.path;
    sync.setting = plugin.settings.chatSync;
    // Once a chat note is in sync, a lit icon after "Save entire chat" says so.
    sync.icon = !!view.querySelector(".extendlm-chat-actions .extendlm-chat-sync-icon.is-active");
    const text = file ? await app.vault.read(file) : "";
    app.workspace.getLeaf(false).detach();
    // The entire chat asks again: the dialog starts with the remembered folder, its switch on, and with auto
    // sync as it was left.
    clearNotices();
    saveButton().click();
    dialog = await saveDialog();
    const again = { folder: dialog.querySelector('input[type="text"]').value, remembers: dialog.querySelector(".checkbox-container").classList.contains("is-enabled"), sync: dialog.querySelector(".extendlm-chat-sync .checkbox-container").classList.contains("is-enabled") };
    press(dialog, "Save");
    const second = await savedNote(file ? file.path : null);
    // Only the chat note that was saved last is kept in sync.
    sync.second = plugin.settings.chatNote?.path === second?.path;
    const asked = q(".modal").length;
    app.workspace.getLeaf(false).detach();
    // One question and its answer on their own, in a note named after the question.
    [...view.querySelector(".extendlm-answer-actions").querySelectorAll("button")].find((button) => button.innerText === "Save as note").click();
    const single = await wait(() => { const active = app.workspace.getActiveFile(); return active && active.basename.startsWith("Asked in the browser") && active; }, 15000);
    const singleText = single ? await app.vault.read(single) : "";
    // One answer on its own is not a chat to keep in sync.
    sync.afterSingle = plugin.settings.chatNote?.path === second?.path;
    app.workspace.getLeaf(false).detach();
    await app.workspace.getLeaf(false).openFile(note("Alpha"));
    return { afterCancel, afterReplace, offered, backedOut, saved, sync, again, path: file ? file.path : null, text, setting: plugin.settings.chatFolder, second: second ? second.path : null, asked, single: single ? single.path : null, singleText, field };
  `);
  assert.deepEqual([replaced.offered, replaced.backedOut], [FOLDER, { saved: 0, setting: "", active: "Alpha" }]);
  assert.deepEqual([replaced.setting, replaced.asked], [FOLDER + "/Chats", 0]);
  assert.deepEqual(replaced.again, { folder: FOLDER + "/Chats", remembers: true, sync: true });
  assert.match(replaced.second, /^ExtendLM plugin test\/Chats\/Chat with Journal \d{4}-\d{2}-\d{2} .+\.md$/);
  assert.notEqual(replaced.second, replaced.path);
  assert.deepEqual(replaced.field, { placeholder: "Vault's top folder", hint: "Where the note goes. Empty means the vault's top folder. Pick a folder, or type a new name and it is created.", offer: "Create folder “" + FOLDER + "/Chats”" });
  assert.equal(replaced.single, FOLDER + "/Chats/Asked in the browser.md");
  assert.ok(replaced.singleText.includes("> [!question]\n> Asked in the browser?") && (replaced.singleText.match(/\[!question\]/g) || []).length === 1, "the note of one answer has more or less than that answer: " + replaced.singleText.slice(0, 300));
  assert.equal(replaced.afterCancel, 3);
  assert.equal(replaced.afterReplace, "Asked later in the browser?");
  assert.match(replaced.path, /^ExtendLM plugin test\/Chats\/Chat with Journal \d{4}-\d{2}-\d{2}\.md$/);
  assert.match(replaced.text, /^Chat with “Journal” in Gemini Notebook, saved on \d{4}-\d{2}-\d{2}\./);
  assert.ok(replaced.text.includes("> [!question]\n> Asked in the browser?\n\nYes, in the browser [1].\n\n[1] [[" + citedNote + "]]: quoted"), "the saved chat has no question, answer or link: " + replaced.text.slice(0, 300));
  assert.ok(replaced.text.includes("> [!question]\n> Asked later in the browser?\n\nLater, yes."));
  assert.deepEqual(replaced.sync, {
    icon: true,
    name: "Auto sync",
    offAtFirst: true,
    textOff: "Keep this note in sync: every 15 minutes, questions and answers that are new in Gemini Notebook are added to it. Only the chat note you saved last is kept in sync.",
    buttons: 0,
    text: "Keep this note in sync: every 15 minutes, questions and answers that are new in Gemini Notebook are added to it. Only the chat note you saved last is kept in sync. No chat note is in sync yet.",
    first: true,
    setting: true,
    second: true,
    afterSingle: true,
  });
  assert.ok(replaced.saved.endsWith("\nIt is kept in sync every 15 minutes."), "saving the chat does not say that it is kept in sync: " + replaced.saved);
  step("replace the sidebar's chat only when asked; save a chat as a note in a chosen folder, remembered for the next");

  // A long conversation: the sidebar keeps its newest 30 questions. The two buttons for the entire chat read
  // the earlier ones from Gemini Notebook, with a spinner on the button that was pressed.
  server.state.chats["nb-journal"] = {
    conversation_id: "conv-long",
    turns: Array.from({ length: 35 }, (_, index) => ({ question: "Long question " + (index + 1) + "?", answer: "Long answer " + (index + 1) + ".", citations: [], citation_mappings: [] })),
  };
  const chatReadsBeforeLong = server.state.calls.get_last_notebook_chat || 0;
  const long = await inObsidian(`
    clearNotices();
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    view.querySelector('.extendlm-tabs-actions [aria-label="Restore chat from Gemini Notebook"]').click();
    const replace = await wait(() => q(".modal").find((m) => m.innerText.includes("Replace the chat in the sidebar?")), 15000);
    [...replace.querySelectorAll("button")].find((button) => button.innerText === "Replace").click();
    await wait(() => view.querySelectorAll(".extendlm-question").length === 30, 20000);
    const shown = { first: view.querySelector(".extendlm-question").innerText, kept: plugin.savedChat("nb-journal").turns.length };
    const row = view.querySelector(".extendlm-chat-actions");
    const rowButton = (text) => [...row.querySelectorAll("button.extendlm-small-button")].find((item) => item.innerText.trim() === text);
    const seen = [];
    const watcher = new MutationObserver(() => {
      const turning = [...row.querySelectorAll("button.extendlm-small-button")].find((item) => item.querySelector(".extendlm-spinner"));
      if (turning) seen.push(turning.innerText.trim() + ", both wait: " + [...row.querySelectorAll("button.extendlm-small-button")].every((item) => item.disabled));
    });
    watcher.observe(row, { childList: true, subtree: true });
    const target = await app.vault.create("Long chat.md", "");
    await app.workspace.getLeaf(false).openFile(target);
    await sleep(400);
    const editor = app.workspace.getMostRecentLeaf(app.workspace.rootSplit).view.editor;
    const callouts = (text) => text.split("> [!question]").length - 1;
    rowButton("Insert entire chat into note").click();
    await wait(() => callouts(editor.getValue()) >= 30, 20000);
    const inserted = { callouts: callouts(editor.getValue()), first: editor.getValue().startsWith("> [!question]\\n> Long question 1?"), last: editor.getValue().includes("Long answer 35.") };
    rowButton("Save entire chat").click();
    // The entire chat always asks where it goes: the dialog starts with the remembered folder, its switch on.
    const asking = await wait(() => q(".modal").find((m) => m.innerText.includes("Remember this folder")), 20000);
    const askedWhere = asking ? { folder: asking.querySelector('input[type="text"]').value, remembers: asking.querySelector(".checkbox-container").classList.contains("is-enabled") } : null;
    if (asking) [...asking.querySelectorAll("button")].find((button) => button.innerText === "Save").click();
    const file = await wait(() => { const active = app.workspace.getActiveFile(); return active && active.basename.startsWith("Chat with Journal") && active; }, 20000);
    const text = file ? await app.vault.read(file) : "";
    await sleep(300);
    watcher.disconnect();
    const saved = { callouts: callouts(text), first: text.includes("Long question 1?"), last: text.includes("Long answer 35.") };
    const after = [...row.querySelectorAll("button.extendlm-small-button")].map((item) => item.innerText.trim() + ", waits: " + item.disabled + ", turns: " + !!item.querySelector(".extendlm-spinner"));
    app.workspace.getLeaf(false).detach();
    await app.workspace.getLeaf(false).openFile(note("Alpha"));
    await app.vault.delete(target);
    clearNotices();
    const kept = plugin.settings.chatNote;
    const synced = kept ? { thisNote: kept.path === file?.path, conversation: kept.conversationId, turns: kept.turns } : null;
    return { shown, seen: [...new Set(seen)], inserted, askedWhere, saved, after, synced, sidebar: view.querySelectorAll(".extendlm-question").length };
  `);
  assert.deepEqual(long, {
    askedWhere: { folder: FOLDER + "/Chats", remembers: true },
    shown: { first: "Long question 6?", kept: 30 },
    seen: ["Insert entire chat into note, both wait: true", "Save entire chat, both wait: true"],
    inserted: { callouts: 35, first: true, last: true },
    saved: { callouts: 35, first: true, last: true },
    after: ["Insert entire chat into note, waits: false, turns: false", "Save entire chat, waits: false, turns: false"],
    synced: { thisNote: true, conversation: "conv-long", turns: 35 },
    sidebar: 30,
  });
  // Three reads of the conversation, page by page: one to restore it, and one for each of the two buttons.
  assert.equal((server.state.calls.get_last_notebook_chat || 0) - chatReadsBeforeLong, 3 * Math.ceil(35 / server.state.chatPageSize));
  step("a long conversation: the sidebar keeps 30 questions, the entire chat is read for inserting and saving, with a spinner");

  // Chat auto sync: the chat note that was saved last and the sidebar follow the conversation in Gemini
  // Notebook. "Sync now" does at once what the timer does every 15 minutes.
  const longChat = server.state.chats["nb-journal"];
  const browserTurn = (n) => ({ question: "Long question " + n + "?", answer: "Long answer " + n + ".", citations: [], citation_mappings: [] });
  longChat.turns.push(browserTurn(36), browserTurn(37));
  const syncing = await inObsidian(`
    clearNotices();
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    const synced = plugin.settings.chatNote;
    const file = app.vault.getFileByPath(synced.path);
    const callouts = (text) => text.split("> [!question]").length - 1;
    const chatNotes = () => app.vault.getFiles().filter((item) => item.path.startsWith(FOLDER + "/Chats/")).length;
    const notesBefore = chatNotes();
    // What the user wrote into the note stays where it is.
    await app.vault.append(file, "\\nMy own remark.\\n");
    // The dialog that asks where the chat is saved names the note that is in sync, and has "Sync now".
    [...view.querySelectorAll(".extendlm-chat-actions button")].find((item) => item.innerText.trim() === "Save entire chat").click();
    const dialog = await wait(() => q(".modal").find((m) => m.innerText.includes("Remember this folder")), 20000);
    const row = dialog.querySelector(".extendlm-chat-sync");
    const shown = { name: row.querySelector(".setting-item-name").innerText, text: row.querySelector(".setting-item-description").innerText.replace(synced.path, "PATH"), buttons: [...row.querySelectorAll("button")].map((button) => button.innerText.trim()) };
    const syncNow = row.querySelector("button");
    const seen = { spinner: false, waits: false };
    const watcher = new MutationObserver(() => {
      if (syncNow.querySelector(".extendlm-spinner")) { seen.spinner = true; seen.waits = syncNow.disabled; }
    });
    watcher.observe(syncNow, { childList: true, subtree: true, attributes: true });
    syncNow.click();
    const added = await wait(() => notices().find((text) => text.startsWith("Added ")), 20000);
    await wait(() => !syncNow.disabled, 10000);
    watcher.disconnect();
    [...dialog.querySelectorAll("button")].find((button) => button.innerText === "Cancel").click();
    await wait(() => q(".modal").length === 0, 10000);
    const text = await app.vault.read(file);
    const afterNow = { added: added ? added.replace(synced.path, "PATH") : null, callouts: callouts(text), remarkStays: text.indexOf("My own remark.") > 0 && text.indexOf("My own remark.") < text.indexOf("Long question 36?"), once: text.split("Long answer 35.").length - 1, last: text.trimEnd().endsWith("Long answer 37."), kept: plugin.settings.chatNote.turns, newNotes: chatNotes() - notesBefore };
    const questions = [...view.querySelectorAll(".extendlm-question")].map((el) => el.innerText);
    const sidebar = { count: questions.length, first: questions[0], last: questions[questions.length - 1] };
    // Again: nothing is new.
    clearNotices();
    await plugin.syncChat(true);
    const again = { notice: notices().find((item) => item.includes("up to date")) ?? null, same: (await app.vault.read(file)) === text };
    clearNotices();
    return { shown, seen, afterNow, sidebar, again };
  `);
  assert.deepEqual(syncing, {
    shown: {
      name: "Auto sync",
      text: "Keep this note in sync: every 15 minutes, questions and answers that are new in Gemini Notebook are added to it. Only the chat note you saved last is kept in sync. In sync now: PATH. Saving here moves auto sync to the new note.",
      buttons: ["Sync now"],
    },
    seen: { spinner: true, waits: true },
    afterNow: { added: "Added 2 new questions to PATH.", callouts: 37, remarkStays: true, once: 1, last: true, kept: 37, newNotes: 0 },
    sidebar: { count: 30, first: "Long question 8?", last: "Long question 37?" },
    again: { notice: "The chat is up to date.", same: true },
  });
  // The timer's run says nothing. The note is open for editing here, so the new question goes in through its editor.
  longChat.turns.push(browserTurn(38));
  const quietSync = await inObsidian(`
    clearNotices();
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    const file = app.vault.getFileByPath(plugin.settings.chatNote.path);
    const callouts = (text) => text.split("> [!question]").length - 1;
    await app.workspace.getLeaf("tab").openFile(file);
    await sleep(500);
    const editor = app.workspace.getMostRecentLeaf(app.workspace.rootSplit).view.editor;
    await plugin.syncChat();
    const quiet = { callouts: callouts(editor.getValue()), last: editor.getValue().trimEnd().endsWith("Long answer 38."), notices: notices().length, kept: plugin.settings.chatNote.turns, sidebarLast: [...view.querySelectorAll(".extendlm-question")].pop().innerText };
    quiet.onDisk = await wait(async () => callouts(await app.vault.read(file)) === 38, 15000);
    app.workspace.getLeaf(false).detach();
    await app.workspace.getLeaf(false).openFile(note("Alpha"));
    return quiet;
  `);
  assert.deepEqual(quietSync, { callouts: 38, last: true, notices: 0, kept: 38, sidebarLast: "Long question 38?", onDisk: true });
  // A new chat in Gemini Notebook is another conversation: the note and the sidebar keep theirs. A deleted
  // note ends auto sync and is not made again. Switched off, a saved chat is not kept in sync, and a switch
  // that is turned on in a dialog that is then cancelled changes nothing.
  server.state.chats["nb-journal"] = { conversation_id: "conv-newer", turns: [browserTurn(1)] };
  const syncEnds = await inObsidian(`
    clearNotices();
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    const synced = plugin.settings.chatNote;
    const file = app.vault.getFileByPath(synced.path);
    const before = await app.vault.read(file);
    await plugin.syncChat(true);
    const other = { notice: notices().find((item) => item.includes("newer chat")) ?? null, same: (await app.vault.read(file)) === before, sidebarLast: [...view.querySelectorAll(".extendlm-question")].pop().innerText, still: plugin.settings.chatNote?.path === synced.path };
    // The lit icon after "Save entire chat" opens a dialog that names the note in sync, with the switch,
    // "Sync now" and "Open note". Switched off there, the icon is no longer lit.
    const syncIcon = () => view.querySelector(".extendlm-chat-actions .extendlm-chat-sync-icon");
    const icon = { lit: syncIcon()?.classList.contains("is-active") ?? null, tip: (syncIcon()?.getAttribute("aria-label") ?? "").replace(synced.path, "PATH") };
    syncIcon().click();
    const syncDialog = await wait(() => q(".modal").find((m) => m.querySelector(".modal-title")?.innerText === "Chat auto sync"), 10000);
    const iconRow = syncDialog.querySelector(".extendlm-chat-sync");
    icon.text = iconRow.querySelector(".setting-item-description").innerText.replace(synced.path, "PATH");
    icon.buttons = [...syncDialog.querySelectorAll("button")].map((button) => button.innerText.trim()).filter(Boolean);
    iconRow.querySelector(".checkbox-container").click();
    icon.off = { setting: plugin.settings.chatSync, lit: syncIcon().classList.contains("is-active"), tip: syncIcon().getAttribute("aria-label").replace(synced.path, "PATH") };
    iconRow.querySelector(".checkbox-container").click();
    icon.onAgain = { setting: plugin.settings.chatSync, lit: syncIcon().classList.contains("is-active") };
    [...syncDialog.querySelectorAll("button")].find((button) => button.innerText === "Close").click();
    await wait(() => q(".modal").length === 0, 10000);
    // Auto sync is turned on and off in the dialog that saves the entire chat, and the switch counts at once:
    // switched off, the note is no longer brought up to date, also when the dialog is cancelled afterwards.
    const saveAll = () => [...view.querySelectorAll(".extendlm-chat-actions button")].find((item) => item.innerText.trim() === "Save entire chat").click();
    const saveDialog = () => wait(() => q(".modal").find((m) => m.innerText.includes("Remember this folder")), 20000);
    const press = (modal, label) => [...modal.querySelectorAll("button")].find((button) => button.innerText === label).click();
    saveAll();
    let dialog = await saveDialog();
    let row = dialog.querySelector(".extendlm-chat-sync");
    const shownButtons = () => [...row.querySelectorAll("button")].filter((button) => getComputedStyle(button).display !== "none").map((button) => button.innerText.trim());
    const stop = { on: row.querySelector(".checkbox-container").classList.contains("is-enabled"), buttons: shownButtons() };
    row.querySelector(".checkbox-container").click();
    stop.text = row.querySelector(".setting-item-description").innerText.replace(synced.path, "PATH");
    stop.buttonsOff = shownButtons();
    press(dialog, "Cancel");
    await wait(() => q(".modal").length === 0, 10000);
    stop.setting = plugin.settings.chatSync;
    stop.record = plugin.settings.chatNote?.path === synced.path;
    const kept = await app.vault.read(file);
    await plugin.syncChat(false);
    stop.untouched = (await app.vault.read(file)) === kept;
    clearNotices();
    await app.vault.delete(file);
    await plugin.syncChat(true);
    const gone = { notice: (notices().find((item) => item.includes("no longer in the vault")) ?? "").replace(synced.path, "PATH"), record: plugin.settings.chatNote ?? null, remade: !!app.vault.getFileByPath(synced.path) };
    gone.icon = !!syncIcon();
    plugin.settings.chatSync = false;
    saveAll();
    dialog = await saveDialog();
    row = dialog.querySelector(".extendlm-chat-sync");
    const off = { on: row.querySelector(".checkbox-container").classList.contains("is-enabled"), text: row.querySelector(".setting-item-description").innerText, buttons: row.querySelectorAll("button").length };
    row.querySelector(".checkbox-container").click();
    off.turnedOn = row.querySelector(".checkbox-container").classList.contains("is-enabled");
    press(dialog, "Cancel");
    await wait(() => q(".modal").length === 0, 10000);
    off.afterCancel = plugin.settings.chatSync;
    clearNotices();
    saveAll();
    dialog = await saveDialog();
    // Switched on a moment ago, it is on in the next dialog; switched off there, the chat is saved without it.
    row = dialog.querySelector(".extendlm-chat-sync");
    off.onAgain = row.querySelector(".checkbox-container").classList.contains("is-enabled");
    row.querySelector(".checkbox-container").click();
    const input = dialog.querySelector('input[type="text"]');
    input.value = FOLDER + "/Chats";
    input.dispatchEvent(new Event("input"));
    press(dialog, "Save");
    const saved = await wait(() => notices().find((item) => item.startsWith("Saved the chat to")), 20000);
    off.savedLines = saved ? saved.split("\\n").length : 0;
    off.record = plugin.settings.chatNote ?? null;
    off.setting = plugin.settings.chatSync;
    await sleep(500);
    app.workspace.getLeaf(false).detach();
    await app.workspace.getLeaf(false).openFile(note("Alpha"));
    off.folder = plugin.settings.chatFolder;
    await plugin.saveSettings();
    clearNotices();
    return { other, icon, stop, gone, off };
  `);
  server.state.chats["nb-journal"] = longChat;
  assert.deepEqual(syncEnds, {
    other: { notice: "Gemini Notebook has a newer chat. The note keeps the chat it was saved from.", same: true, sidebarLast: "Long question 38?", still: true },
    icon: {
      lit: true,
      tip: "In sync now: PATH.",
      text: "Keep this note in sync: every 15 minutes, questions and answers that are new in Gemini Notebook are added to it. Only the chat note you saved last is kept in sync. In sync now: PATH.",
      buttons: ["Sync now", "Open note", "Close"],
      off: { setting: false, lit: false, tip: "Auto sync is off: PATH is no longer brought up to date." },
      onAgain: { setting: true, lit: true },
    },
    stop: { on: true, buttons: ["Sync now"], text: "Keep this note in sync: every 15 minutes, questions and answers that are new in Gemini Notebook are added to it. Only the chat note you saved last is kept in sync. Auto sync is off: PATH is no longer brought up to date.", buttonsOff: [], setting: false, record: true, untouched: true },
    gone: { notice: "PATH is no longer in the vault, so auto sync stopped.", record: null, remade: false, icon: false },
    off: { on: false, text: "Keep this note in sync: every 15 minutes, questions and answers that are new in Gemini Notebook are added to it. Only the chat note you saved last is kept in sync.", buttons: 0, turnedOn: true, afterCancel: true, onAgain: true, savedLines: 1, record: null, setting: false, folder: FOLDER + "/Chats" },
  });
  step("chat auto sync: Sync now and the timer add new questions to the chat note saved last and to the sidebar");

  const remote = { id: "remote-new", title: "Beta", content: "Only in the notebook." };
  server.state.notebooks["0"][1].notes.push(remote);
  server.state.notePageSize = 8;
  const imported = await inObsidian(`
    const importing = plugin.manageNotes("import");
    const row = await wait(() => q(".extendlm-import-row")[0]);
    row.querySelector("input").click();
    q(".modal .mod-cta").find((button) => button.innerText === "Import").click();
    await importing;
    return { text: await app.vault.read(note("Beta 2")), links: Object.keys(plugin.settings.sentNotes["nb-journal"]) };
  `);
  assert.equal(imported.text, remote.content);
  assert.deepEqual(imported.links, [FOLDER + "/Alpha.md", FOLDER + "/Beta 2.md"]);
  step("import a paginated note without overwriting a file with the same title");
  remote.content = "Edited remotely.";
  const synced = await inObsidian(`
    const syncing = plugin.manageNotes("sync");
    // Obsidian can add a second select for display. Only inspect the actual option values.
    const choices = () => q(".extendlm-note-list select").filter((item) => ["push", "pull", "skip"].includes(item.value));
    await wait(() => choices().length === 2);
    const directions = choices().map((item) => item.value);
    q(".modal .mod-cta").find((button) => button.innerText === "Apply changes").click();
    await syncing;
    return { directions, text: await app.vault.read(note("Beta 2")), backup: await app.vault.adapter.read("ExtendLM backups/Beta 2.md") };
  `);
  assert.deepEqual(synced, { directions: ["push", "pull"], text: remote.content, backup: "Only in the notebook." });
  assert.match(server.state.notebooks["0"][1].notes[0].content, /Changed for chat/);
  step("review both sync directions and preserve a backup");
  remote.content = "Changed online.";
  const conflict = await inObsidian(`
    await app.vault.modify(note("Beta 2"), "Changed locally.");
    const syncing = plugin.manageNotes("sync");
    const select = await wait(() => q(".extendlm-note-list select").find((item) => item.value === "skip"));
    const versions = q(".extendlm-compare pre").map((el) => el.textContent);
    q(".modal .mod-cta").find((button) => button.innerText === "Apply changes").click();
    await syncing;
    return { direction: select.value, versions, text: await app.vault.read(note("Beta 2")) };
  `);
  assert.deepEqual(conflict, { direction: "skip", versions: ["Changed locally.", "Changed online."], text: "Changed locally." });
  assert.equal(remote.content, "Changed online.");
  step("keep both copies on conflict by default");

  const exportsBefore = server.state.requests.filter((request) => request.name === "export_artifact").length;
  const { fallback, ...studioFolders } = await inObsidian(`
    const original = plugin.settings.studioFolder;
    const fallback = plugin.studioFolder();
    const folder = FOLDER + "/Quizzes";
    const openQuiz = async () => {
      plugin.openGenerate("quiz");
      return wait(() => q(".extendlm-generate-modal").find((m) => !m.querySelector(".is-checking")));
    };
    let dialog = await openQuiz();
    const field = () => dialog.querySelector(".extendlm-generate-save input");
    const toggle = () => dialog.querySelector(".extendlm-generate-save .checkbox-container");
    const state = () => [toggle().classList.contains("is-enabled"), field().disabled, field().value];
    const pick = (kind) => {
      const select = dialog.querySelector("select");
      select.value = kind;
      select.dispatchEvent(new Event("change"));
    };
    const initial = state();
    field().value = folder;
    field().dispatchEvent(new Event("input"));
    toggle().click();
    pick("audio");
    const audio = state();
    pick("quiz");
    const switchedBack = state();
    dialog.querySelector("button.mod-cta").click();
    if (!await wait(() => !dialog.isConnected, 30000)) throw new Error("Quiz did not start: " + notices());
    const job = plugin.settings.jobs.at(-1);
    dialog = await openQuiz();
    const reopened = state();
    toggle().click();
    const enabled = state();
    dialog.closest(".modal-container").querySelector(".modal-bg").click();
    await wait(() => !dialog.isConnected);
    // Changing the preference for the next quiz must leave the first one in Studio.
    await plugin.checkStudio();
    await plugin.checkStudio();
    return { fallback, initial, audio, switchedBack, reopened, enabled, status: job.status, created: !!app.vault.getAbstractFileByPath(folder), globalUnchanged: plugin.settings.studioFolder === original };
  `);
  const off = [false, true, FOLDER + "/Quizzes"];
  assert.deepEqual(studioFolders, {
    initial: [true, false, fallback], audio: [true, false, fallback],
    switchedBack: off, reopened: off, enabled: [true, false, FOLDER + "/Quizzes"],
    status: "ready", created: false, globalUnchanged: true,
  });
  assert.equal(server.state.requests.filter((request) => request.name === "export_artifact").length, exportsBefore);
  step("Studio remembers each kind's folder and switch without exporting a disabled item");

  const settingsTab = await inObsidian(`
    app.setting.open();
    app.setting.openTabById("extendlm");
    await sleep(800);
    const tab = app.setting.activeTab;
    const names = [...tab.containerEl.querySelectorAll(".setting-item-name")].map((el) => el.innerText);
    const check = () => [...tab.containerEl.querySelectorAll("button")].find((button) => button.innerText === "Check connection");
    check().click();
    const refreshed = await wait(() => tab.containerEl.innerText.includes("The ExtendLM extension is connected") && check()?.disabled === false);
    app.setting.close();
    return { names, refreshed };
  `);
  assert.equal(settingsTab.refreshed, true, "the settings tab should show the connection result and re-enable the button");
  const settings = settingsTab.names;
  // The language of a Studio item is chosen in the Generate dialog only.
  assert.equal(settings.length, 11);
  assert.ok(!settings.includes("Privacy"), "the settings tab still has its privacy row");
  // Auto sync of the chat is turned on and off where the chat is saved, not here.
  assert.ok(!settings.some((name) => /auto sync/i.test(name)), "the settings tab still has a row for chat auto sync");
  assert.ok(!settings.some((name) => /language/i.test(name)), "the settings tab still has a language row");
  assert.ok(["Folder for saved chats", "Folder for saved sources", "Folder for saved notebooks"].every((name) => settings.includes(name)));
  assert.equal(settings[0], "Requires the ExtendLM browser extension");
  step("settings tab lists its rows and refreshes the connection result");

  // The gear at the top right of the sidebar opens Obsidian's settings on the plugin's tab.
  const gear = await inObsidian(`
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    const buttons = [...view.querySelectorAll(".extendlm-account-row button")];
    const button = buttons.find((item) => item.getAttribute("aria-label") === "Plugin settings");
    button.click();
    const open = await wait(() => app.setting.activeTab && app.setting.activeTab.id === "extendlm", 10000);
    const rows = open ? app.setting.activeTab.containerEl.querySelectorAll(".setting-item-name").length : 0;
    app.setting.close();
    await sleep(300);
    return { last: buttons.indexOf(button) === buttons.length - 1, icon: !!button.querySelector("svg"), open: !!open, rows: rows > 0 };
  `);
  assert.deepEqual(gear, { last: true, icon: true, open: true, rows: true });
  step("the gear next to the accounts opens the plugin's settings");

  const signedOut = await inObsidian(`
    await plugin.signOut();
    return { signedIn: plugin.session.isSignedIn(), secret: app.secretStorage.getSecret("extendlm-session") || "" };
  `);
  assert.deepEqual(signedOut, { signedIn: false, secret: "" });
  assert.ok(Object.values(server.state.grants).every((grant) => grant.revoked), "sign-out did not revoke the grant");
  step("sign out revokes access and clears the stored session");

  const reconnect = await inObsidian(`
    window.__extendlmSignIn = plugin.signIn();
    return await wait(() => q(".extendlm-sign-in-link")[0]?.value);
  `);
  assert.ok(reconnect?.startsWith(server.origin + "/oauth/authorize"));
  await approve(reconnect);
  assert.equal(await inObsidian(`
    await window.__extendlmSignIn;
    return await wait(() => plugin.status.connection === "connected" && q(".extendlm-tabs")[0].isShown());
  `), true);
  // Switching MCP off invalidates the grant. The status check must update the whole sidebar.
  for (const grant of Object.values(server.state.grants)) grant.revoked = true;
  const revoked = await inObsidian(`
    await plugin.checkStatus();
    return {
      signedIn: plugin.session.isSignedIn(),
      visible: [".extendlm-chat-header", ".extendlm-tabs", ".extendlm-feed", ".extendlm-status .mod-cta"].map((sel) => q(sel)[0].isShown()),
      message: q(".extendlm-status")[0].innerText,
    };
  `);
  assert.equal(revoked.signedIn, false);
  assert.deepEqual(revoked.visible, [false, false, false, true]);
  assert.match(revoked.message, /MCP is enabled/);
  step("revoked access hides notebook content and shows how to sign in again");
} catch (error) {
  failed = true;
  console.error("FAILED: " + (error && error.stack ? error.stack : error));
} finally {
  await inObsidian(`
    clearNotices();
    for (const leaf of app.workspace.getLeavesOfType("extendlm-chat")) leaf.detach();
    const folder = app.vault.getAbstractFileByPath(FOLDER);
    if (folder) await app.vault.delete(folder, true);
  `).catch(() => undefined);
  socket.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
