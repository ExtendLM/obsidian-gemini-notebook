# Obsidian plugin for Gemini Notebook (NotebookLM)

**ExtendLM for Gemini Notebook** sends notes and files from your vault to Gemini Notebook (NotebookLM), lets you
ask your notebooks about them, and makes and saves Studio items (audio overviews, reports, mind maps and more),
without leaving Obsidian.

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

Everything lives in one sidebar (the speech-bubble icon in the ribbon). At the top you choose the notebook and see
whether your browser is connected. Below are three tabs, each using the sidebar's full height: **Sources**,
**Chat** and **Studio**. Their actions are labelled buttons: **Send note** and **Add file** on the Sources tab, one
button per kind of item on the Studio tab, and **@ File** next to the question box.

![The sidebar next to a note, on the Chat tab: a question and its answer with citations](https://raw.githubusercontent.com/extendLM/obsidian-gemini-notebook/main/docs/screenshots/sidebar.png)

- **Send notes and files as sources.** The current note, a selection, several files, or a folder's notes. Each
  becomes one source.
  - Besides notes: PDF, EPUB, Word (`.docx`), text and CSV files, images, and audio or video recordings.
    PowerPoint files are not accepted.
  - Unchanged files are skipped. If a file has changed, the plugin lists the sources it will replace and asks
    once before sending. It deletes each old source only after the new one uploads. Canceling stops the whole send.
  - `[[links]]` and `![[embeds]]` are sent as their text, and `%% comments %%` are left out.
  - Notes longer than 100,000 characters are uploaded as Markdown files.
  - Notes that ExtendLM's own "Export to Obsidian" wrote into the vault are not sent back (you can turn this off).
- **Send notes as notes.** The same choices for notes, but each one lands in the notebook's notes list instead of
  its sources. A note you send again is updated in place when it has changed. A Gemini Notebook note holds up to
  100,000 characters; send longer ones as sources.
- **Choose or create a notebook.** The box at the top of the sidebar shows the notebook in use: select it to pick
  the Google account (when you have several) and another notebook, or make a new one with the **+** next to it.
- **See and switch sources.** The Sources tab lists what is in the notebook. A source you switch off is left
  out of your questions and of the Studio items you generate.
- **Ask a notebook.** The chat answers from the notebook's sources, with citations. Insert an answer into your
  note or copy it.
  - Optionally include the note you have open, and add other vault files with **@ File** or by typing `@`: they
    are added to the notebook before the question is asked. The same confirmation applies to replacements.
    Canceling keeps your question in the input box. Including the open note is off by default.
  - The chat stays in the sidebar after a restart (you can turn this off).
- **Generate Studio items.** Audio and video overviews, reports, quizzes, flashcards, mind maps, slide decks and
  infographics, with Gemini Notebook's own options. Gemini Notebook needs a few minutes for one; the plugin saves
  the file into the folder you chose once it is ready, also if you restarted Obsidian in between.
  - A mind map is saved as a note with a diagram (Mermaid) and an outline of its branches.
  - The Studio tab lists the notebook's items: save one into the vault, open the saved file, play audio, or
    delete it from the notebook.
- **Know what is going on.** The status line shows whether you are signed in and whether the extension in your
  browser is connected. When something fails, the message says what happened and what to do.

Sending a note from the file menu, with the Sources tab open in the sidebar:

![A file's menu with "Send to Gemini Notebook as a source" and "as a note"](https://raw.githubusercontent.com/extendLM/obsidian-gemini-notebook/main/docs/screenshots/send-menu.png)

The Studio tab, and the dialog one of its buttons opens:

![The dialog for a new Studio item: what to make, its options, instructions, language and folder](https://raw.githubusercontent.com/extendLM/obsidian-gemini-notebook/main/docs/screenshots/generate.png)
- **English, German, Spanish, French and Chinese (Simplified)**, following Obsidian's language.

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
| Open notebook sidebar | Opens the sidebar with the status, sources, Studio items and chat. |
| Send current note to notebook as a source | Sends the open note or file as a source. |
| Send current note to notebook as a note | Sends the open note into the notebook's notes list. |
| Send selection to notebook as a source | Sends the selected text as its own source. |
| Send selection to notebook as a note | Sends the selected text as its own note. |
| Choose notebook | Picks the Google account (when you have several) and the notebook, or makes a new one. |
| Generate a Studio item | Opens the dialog for making an audio overview, a report, a mind map and so on. |
| Check Studio items that are being made | Looks now whether items you started are ready, and saves them. |
| Check connection | Tells you whether the extension in your browser is reachable. |
| Sign in / Sign out | Connects or disconnects this vault. |

Files and folders in the file explorer, and selected text in the editor, have the same actions in their menus.

## Network use and privacy

- **Which servers.** The plugin contacts ExtendLM's servers only: `mcp.extendlm.com` for the actions and
  `api.extendlm.com` for signing in. It never contacts Google itself.
- **What is sent.** The notes and files you send, your questions, your instructions for Studio items, and the
  choices needed to carry them out (notebook and account number). They go through the ExtendLM server to the
  extension in your browser, which passes them to Gemini Notebook under your Google account. Studio files come
  back the same way.
- **When.** Your notes, files and questions are sent only when you use a command, a menu action or the sidebar.
  In the background the plugin asks the server two things, without sending any content: whether the extension
  is connected (once a minute while the sidebar is open), and whether Studio items you started are ready (every
  30 seconds while one is being made).
- **Server records.** The ExtendLM server keeps a record of the actions it runs for you. See ExtendLM's
  [privacy policy](https://extendlm.com/privacy).
- **No analytics.** The plugin collects no telemetry and shows no ads.
- **Signing in.** While you sign in, the plugin listens on `127.0.0.1` (this computer only, a random port) for
  the browser's answer, and stops as soon as it arrives or you cancel.
- **What is stored.** The sign-in tokens are kept in Obsidian's secret storage, not in your vault's files. The
  plugin's `data.json` holds the chosen notebook, your options, which file became which source or note (so a
  changed one can replace it), a hash of the text of notes sent as sources to detect unchanged text, the
  sources you switched off, and the Studio items you started. With "Keep the
  chat between sessions" on, it also holds your recent questions and answers as plain text; "New chat" clears
  them, and so does turning the option off.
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
