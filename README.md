# Obsidian plugin for Gemini Notebook (NotebookLM)

**ExtendLM for Gemini Notebook** sends notes from your vault to Gemini Notebook (NotebookLM), as sources or as
notes, and lets you ask your notebooks about them, without leaving Obsidian.

**[Get the ExtendLM extension from the Chrome Web Store](https://chromewebstore.google.com/detail/extendlm-notebooklm-exten/jefclkefiknlccjcjmkkhlcfkdgcmgcm)**

> [!IMPORTANT]
> **This plugin needs the ExtendLM browser extension.** It does nothing on its own: the extension in your
> browser does the work in Gemini Notebook, and this plugin talks to it through the ExtendLM server.

## What you need

- **The [ExtendLM](https://extendlm.com) browser extension**, installed in your browser, with that browser running
  while you use the plugin.
- **An ExtendLM account** (free), signed in in the extension, with **MCP enabled** in the extension's settings.
- **A Google account** signed in to Gemini Notebook in the same browser profile.
- **Obsidian 1.11.4 or later, on desktop.** The plugin does not work on mobile.

## What it does

- **Send notes to a notebook.** The current note, a selection, several notes, or a whole folder. Each note becomes
  one source.
  - A note you send again is skipped when it has not changed, and replaces its source when it has. Nothing is
    duplicated.
  - `[[links]]` and `![[embeds]]` are sent as their text, and `%% comments %%` are left out.
  - Notes longer than 100,000 characters are uploaded as Markdown files.
  - Notes that ExtendLM's own "Export to Obsidian" wrote into the vault are not sent back (you can turn this off).
- **Send notes as notes.** The same choices, but each one lands in the notebook's notes list instead of its
  sources. A note you send again is updated in place when it has changed. A Gemini Notebook note holds up to
  100,000 characters; send longer ones as sources.
- **Ask a notebook.** A chat in the right sidebar answers from the notebook's sources, with citations. Insert an
  answer into your note or copy it.
  - Optionally include the note you have open: it is added to the notebook (or replaced there if it changed)
    before the question is asked. This is off by default.

## Set up

1. Install [ExtendLM from the Chrome Web Store](https://chromewebstore.google.com/detail/extendlm-notebooklm-exten/jefclkefiknlccjcjmkkhlcfkdgcmgcm).
2. Enable MCP in the extension:
   1. Select the ExtendLM icon next to the browser's address bar. If it is not there, open the browser's
      extensions menu first. In the popup, select **Manage Notebooks**.
   2. Select the profile icon at the top right, then **Settings**. Sign in to ExtendLM if you have not yet.
   3. Scroll down to the **MCP** section and turn on **Enable MCP**.
   4. Check that **Extension connection** shows **Connected**. If it shows **Disconnected**, keep the browser
      open, make sure you are signed in to both ExtendLM and Gemini Notebook, and reload the page.

   The [setup guide](https://extendlm.com/support/mcp) covers the same steps in more detail.
3. In Obsidian, open **Settings → ExtendLM for Gemini Notebook** and select **Sign in**. Your browser opens a page
   that asks you to approve access. If a different browser opens, select **Copy link** and open the link in the
   browser that has ExtendLM.
4. Select **Choose** next to **Notebook**, or run **Choose notebook** from the command palette.

## Commands

| Command | What it does |
|---|---|
| Ask notebook | Opens the chat in the right sidebar. |
| Send current note to notebook as a source | Sends the open note as a source. |
| Send current note to notebook as a note | Sends the open note into the notebook's notes list. |
| Send selection to notebook as a source | Sends the selected text as its own source. |
| Send selection to notebook as a note | Sends the selected text as its own note. |
| Choose notebook | Picks the Google account (when you have several) and the notebook. |
| Check connection | Tells you whether the extension in your browser is reachable. |
| Sign in / Sign out | Connects or disconnects this vault. |

Files and folders in the file explorer, and selected text in the editor, have the same actions in their menus.

## Network use and privacy

- **Which servers.** The plugin contacts ExtendLM's servers only: `mcp.extendlm.com` for the actions and
  `api.extendlm.com` for signing in. It never contacts Google itself.
- **What is sent.** The notes you send (title and text), your questions, and the choices needed to carry them out
  (notebook and account number). They go through the ExtendLM server to the extension in your browser, which passes
  them to Gemini Notebook under your Google account.
- **When.** Only when you use a command, a menu action or the chat. Nothing runs in the background.
- **Server records.** The ExtendLM server keeps a record of the actions it runs for you. See ExtendLM's
  [privacy policy](https://extendlm.com/privacy).
- **No analytics.** The plugin collects no telemetry and shows no ads.
- **Signing in.** While you sign in, the plugin listens on `127.0.0.1` (this computer only, a random port) for
  the browser's answer, and stops as soon as it arrives or you cancel.
- **What is stored.** The sign-in tokens are kept in Obsidian's secret storage, not in your vault's files. The
  plugin's `data.json` holds the chosen notebook, your options, and which note became which source or note (so a changed
  note can replace it). Chats are not saved.
- **Files outside the vault.** None are read or written.

## Development

```sh
npm install
npm run build   # type check and bundle main.js
npm test        # unit tests against a fake server (tests/fakeServer.mjs)
npm run lint    # Obsidian's lint rules
```

`tests/e2e/obsidianFlow.mjs` runs the whole flow in a real Obsidian; see the comment at its top.

## Notes

ExtendLM is not affiliated with Google or with Obsidian. Gemini and NotebookLM are trademarks of Google LLC.

Released under the [MIT license](LICENSE).
