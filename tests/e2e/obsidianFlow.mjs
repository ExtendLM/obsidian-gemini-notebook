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
    return { accountNames, accountInUse, notebookNames, saved, before, after: { button: !!view.querySelector(".extendlm-select-notebook"), footer: view.querySelector(".extendlm-footer").isShown(), empty: view.querySelector(".extendlm-empty-title")?.innerText } };
  `);
  assert.deepEqual(chosen.before, { button: "Select notebook", footer: false });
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
  assert.deepEqual(switching.start, { account: "0", notebook: "Journal", row: ["extendlm-account", "Read the Google accounts and notebooks from your browser again"] });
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
    await app.vault.delete(target);
    return { label, question: turn.question, answer: turn.answer.trim(), first, asked, afterCancel, afterConfirm };
  `);
  assert.equal(inserting.label, "Insert into note");
  assert.ok(inserting.first.text.startsWith("Before.\n\n> [!question]\n> " + inserting.question + "\n\n" + inserting.answer + "\n\n[1] [["), "the note has no question above the answer: " + inserting.first.text.slice(0, 200));
  assert.deepEqual([inserting.first.notice, inserting.first.asked], ["Inserted into “Insert target”.", 0]);
  assert.deepEqual(inserting.asked, { text: "“Insert target” already has this answer. Insert it once more?", buttons: ["Insert again", "Cancel"] });
  assert.deepEqual([inserting.afterCancel, inserting.afterConfirm], [1, 2]);
  step("insert an answer into a note with its question; a second time asks first");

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

  // Items that were made in the browser have no folder yet: saving one asks, and a remembered folder serves the next.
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
    // The next one goes there without a question. While it is downloaded, its row turns and its buttons wait.
    await slowDownloads(1500);
    (await row("Second report")).querySelector('[aria-label="Save to vault"]').click();
    const turning = await wait(() => [...view.querySelectorAll(".extendlm-artifact.is-saving")].find((el) => el.innerText.includes("Second report")), 10000);
    const whileSaving = turning ? { spinner: !!turning.querySelector(".extendlm-artifact-icon .extendlm-spinner"), line: turning.querySelector(".extendlm-muted").innerText, buttons: [...turning.querySelectorAll(".extendlm-artifact-actions button")].map((button) => button.getAttribute("aria-label") + ":" + button.disabled), others: [...view.querySelectorAll(".extendlm-artifact:not(.is-saving) .extendlm-artifact-actions button")].some((button) => button.disabled) } : null;
    const second = await savedTo("Second report");
    await slowDownloads(0);
    await sleep(300);
    const afterSaving = { rows: view.querySelectorAll(".extendlm-artifact.is-saving").length, spinners: view.querySelectorAll(".extendlm-artifact .extendlm-spinner").length };
    // The dialog for an audio overview offers what Gemini Notebook's own dialog offers, row by row.
    [...view.querySelectorAll(".extendlm-kind")].find((button) => button.innerText.trim() === "Audio").click();
    const genDialog = await wait(() => q(".modal").find((m) => m.querySelector(".modal-title")?.innerText === "Generate a Studio item"), 15000);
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
    const filtering = { labels: [...view.querySelectorAll(".extendlm-pane:not(.is-hidden) .extendlm-section-label")].map((el) => el.innerText), options: [...view.querySelectorAll(".extendlm-studio-filter option")].map((el) => el.innerText), all: titles().length };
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
    return { shown, backedOut, first, setting, second, asked, text, whileSaving, afterSaving, reopening, filtering, copying, audioDialog, otherDialogs };
  `);
  server.state.notebooks["0"][1].artifacts = server.state.notebooks["0"][1].artifacts.filter((artifact) => !browserItems.includes(artifact));
  assert.deepEqual(studioSave.shown, { title: "Save to vault", folder: FOLDER });
  assert.deepEqual([studioSave.backedOut, studioSave.setting, studioSave.asked], [0, FOLDER + "/Studio", 0]);
  assert.deepEqual([studioSave.first, studioSave.second], [FOLDER + "/Studio/Browser report.md", FOLDER + "/Studio/Second report.md"]);
  assert.ok(studioSave.text.includes("Made by the fake server."));
  assert.deepEqual(studioSave.whileSaving, { spinner: true, line: "Report · Saving to vault…", buttons: ["Save to vault:true", "Delete:true"], others: false });
  assert.deepEqual(studioSave.afterSaving, { rows: 0, spinners: 0 });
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
    quiz: ["Include images", "Question types"],
    quizCount: "Number of questions",
    quizTypes: ["Multiple choice:true", "Multiple select:true", "Fill in the blank:false", "Short answer:false"],
    deck: ["Review slide outline"],
  });
  assert.deepEqual(studioSave.filtering, { labels: ["Generate", "Items"], options: ["All types (3)", "Mind map (1)", "Report (2)"], all: 3, reports: ["Browser report", "Second report"], maps: 1, back: 3 });
  assert.deepEqual(studioSave.copying, { buttons: ["Open", "Save a copy to another folder", "Delete"], remember: false, offered: FOLDER, note: "“Browser report” is already in your vault at " + FOLDER + "/Studio/Browser report.md. You can save another copy below; the earlier file stays where it is.", copy: FOLDER + "/Copies/Browser report.md", earlierKept: true, setting: FOLDER + "/Studio" });
  assert.deepEqual(studioSave.reopening, { opened: true, quiet: 0, again: "“Browser report” is already open.", tabsWithIt: 1 });
  step("an item made in the browser asks for its folder; a remembered folder serves the next one, with a spinner while it is saved");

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
    const view = app.workspace.getLeavesOfType("extendlm-chat")[0].view.contentEl;
    view.querySelector('[data-tab="sources"]').click();
    (await wait(() => view.querySelector('.extendlm-tabs-actions [aria-label="Refresh"]'))).click();
    const web = await wait(() => [...view.querySelectorAll(".extendlm-source")].find((el) => el.querySelector(".extendlm-source-title")?.innerText === "Web page"), 15000);
    const labelsOf = (row) => [...row.querySelectorAll(".extendlm-source-actions button")].map((button) => button.getAttribute("aria-label"));
    const own = [...view.querySelectorAll(".extendlm-source")].map(labelsOf).find((labels) => labels.some((label) => label.startsWith("Open “")));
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
    web.querySelector('[aria-label="Save to vault as a note"]').click();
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
    return { labels: labelsOf(web), own, shown, offered, path: file ? file.path : null, text, closed, setting: plugin.settings.sourceFolder, downloaded, switchAfterDownload: box.checked === checked, noNote };
  `);
  journal().splice(journal().indexOf(webSource), 1);
  assert.deepEqual(sourceRow.labels, ["View text", "Save to vault as a note", "Download as Markdown"]);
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
    (await wait(() => view.querySelector('.extendlm-tabs-actions [aria-label="Import sources as notes"]'))).click();
    const modal = await wait(() => q(".modal").find((m) => m.querySelector(".modal-title")?.innerText === "Import sources as notes" && m.querySelector(".extendlm-import-row")), 15000);
    const rows = [...modal.querySelectorAll(".extendlm-import-row")];
    const offered = rows.map((row) => row.innerText.trim());
    for (const row of rows) if (["Web page", "Second page"].includes(row.innerText.trim())) row.querySelector("input").click();
    const input = modal.querySelector('input[type="text"]');
    input.value = FOLDER + "/Sources";
    input.dispatchEvent(new Event("input"));
    const counted = [...modal.querySelectorAll(".setting-item-name")].map((el) => el.innerText).find((text) => text.startsWith("Selected"));
    [...modal.querySelectorAll("button")].find((button) => button.innerText === "Import").click();
    const summary = await wait(() => notices().find((text) => /^Imported /.test(text)), 30000);
    const files = app.vault.getFiles().filter((file) => file.path.startsWith(FOLDER + "/Sources/")).map((file) => file.name).sort();
    const text = await app.vault.adapter.read(FOLDER + "/Sources/Second page.md");
    clearNotices();
    view.querySelector('[data-tab="chat"]').click();
    return { offered, counted, summary, files, text };
  `);
  for (const source of [webSource, secondSource]) journal().splice(journal().indexOf(source), 1);
  assert.ok(importedSources.offered.includes("Web page") && importedSources.offered.includes("Second page") && !importedSources.offered.includes("Alpha"), "the dialog offers the wrong sources: " + importedSources.offered.join(", "));
  assert.equal(importedSources.counted, "Selected sources · 2");
  assert.equal(importedSources.summary, "Imported 1 source into " + FOLDER + "/Sources.\n1 source is already in that folder and was left as it is.");
  assert.deepEqual(importedSources.files, ["Second page.md", "Web page.md"]);
  assert.equal(importedSources.text, '---\ntype: "notebooklm-source"\nnotebooklm_id: "src-web-2"\n---\n# Second page\n\nMore from the web.\n');
  step("import several sources as notes; one already in the folder is left as it is");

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
    const input = dialog.querySelector('input[type="text"]');
    input.focus();
    input.value = FOLDER + "/Chats/";
    input.dispatchEvent(new Event("input"));
    const field = { placeholder: input.getAttribute("placeholder"), hint: dialog.querySelector(".setting-item-description").innerText, offer: await wait(() => q(".suggestion-container .suggestion-item").map((el) => el.innerText).find((text) => text.startsWith("Create folder")), 5000) };
    dialog.querySelector(".checkbox-container").click();
    press(dialog, "Save");
    const saved = await wait(() => notices().find((text) => /Saved the chat to/.test(text)), 15000);
    const file = await savedNote(null);
    const text = file ? await app.vault.read(file) : "";
    app.workspace.getLeaf(false).detach();
    // The next chat goes there without a question.
    clearNotices();
    saveButton().click();
    const second = await savedNote(file ? file.path : null);
    const asked = q(".modal").length;
    app.workspace.getLeaf(false).detach();
    // One question and its answer on their own, in a note named after the question.
    [...view.querySelector(".extendlm-answer-actions").querySelectorAll("button")].find((button) => button.innerText === "Save as note").click();
    const single = await wait(() => { const active = app.workspace.getActiveFile(); return active && active.basename.startsWith("Asked in the browser") && active; }, 15000);
    const singleText = single ? await app.vault.read(single) : "";
    app.workspace.getLeaf(false).detach();
    await app.workspace.getLeaf(false).openFile(note("Alpha"));
    return { afterCancel, afterReplace, offered, backedOut, saved, path: file ? file.path : null, text, setting: plugin.settings.chatFolder, second: second ? second.path : null, asked, single: single ? single.path : null, singleText, field };
  `);
  assert.deepEqual([replaced.offered, replaced.backedOut], [FOLDER, { saved: 0, setting: "", active: "Alpha" }]);
  assert.deepEqual([replaced.setting, replaced.asked], [FOLDER + "/Chats", 0]);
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
  step("replace the sidebar's chat only when asked; save a chat as a note in a chosen folder, remembered for the next");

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

  const settingsTab = await inObsidian(`
    app.setting.open();
    app.setting.openTabById("extendlm");
    await sleep(800);
    const names = [...app.setting.activeTab.containerEl.querySelectorAll(".setting-item-name")].map((el) => el.innerText);
    app.setting.close();
    return { names };
  `);
  const settings = settingsTab.names;
  // The language of a Studio item is chosen in the Generate dialog only.
  assert.equal(settings.length, 12);
  assert.ok(!settings.some((name) => /language/i.test(name)), "the settings tab still has a language row");
  assert.ok(["Folder for saved chats", "Folder for saved sources", "Folder for saved notebooks"].every((name) => settings.includes(name)));
  assert.equal(settings[0], "Requires the ExtendLM browser extension");
  step("settings tab lists its rows");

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
