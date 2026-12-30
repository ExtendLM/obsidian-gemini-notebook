# Obsidian plugin for Gemini Notebook (NotebookLM)

**Gemini Notebook (NotebookLM) - ExtendLM** sends notes and files from your vault to your notebooks, lets you ask
them about what you sent, and makes and saves Studio items (audio overviews, reports, mind maps and more), without
leaving Obsidian.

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
whether your browser is connected. Below are three tabs, each using the sidebar's full height: **Sources**, **Chat**
and **Studio**. Their actions are labelled buttons: **Send open file as source**, **Add files** and **Import
folder** on the Sources tab, one button per kind of item on the Studio tab, and **@ File** next to the question box.

![The sidebar next to a note, on the Chat tab: a question, its answer with citations, and the buttons to copy, insert or save it](https://raw.githubusercontent.com/ExtendLM/obsidian-gemini-notebook/main/docs/screenshots/sidebar.png)

- **Send notes and files as sources.** The current note, a selection, several files, or a folder's notes. Each
  becomes one source. **Add files** on the Sources tab lists the files of your vault to tick, with a search by
  title, the types of file, the folders and an order, and sends the ticked ones. A file the notebook already has is
  marked.
  - Besides notes: PDF, EPUB, Word (`.docx`), text and CSV files, images, and audio or video recordings.
    PowerPoint files are not accepted.
  - Unchanged files are skipped. If a file has changed, the plugin lists the sources it will replace and asks
    once before sending. It deletes each old source only after the new one uploads. Canceling stops the whole send.
  - `[[links]]` and `![[embeds]]` are sent as their text, and `%% comments %%` are left out.
  - Notes longer than 100,000 characters are uploaded as Markdown files.
  - Notes that ExtendLM's own "Export to Obsidian" wrote into the vault are not sent back (you can turn this off).
- **Import a folder.** On the Sources tab, **Import folder** sends the files of a vault folder to the notebook in
  use as sources: notes, and the file types Gemini Notebook takes. You pick the folder from a list of your vault's
  folders: click the field to see them all, or type to search. The dialog says how many of them the notebook does
  not have yet and how much room it has on your plan. Notes that came out of a notebook are left out. With **Auto
  sync** switched on (it is off at first) the folder is kept in sync: a file that is added to it later is sent by
  itself once it is no longer being written (a note after two minutes without a change, another file after twenty
  seconds). Each file is sent once: a file you change later is not sent again, and deleting or moving a file leaves
  its source in the notebook. Only as many files are sent as the notebook has room for; when it is full the plugin
  says so once and goes on when there is room. Several folders can be kept in sync, for the same notebook or for
  different ones. Once there is one, a lit folder icon opens **Synced folders**: the list of them with what waits in
  each, **Sync now**, and **Remove**, which stops syncing a folder while its sources stay in the notebook. While
  files are on their way, from here or from **Add files**, the Sources tab shows **Importing…** under its buttons:
  it opens what is being sent right now, with **Stop**.
- **Send notes as notes.** The same choices for notes, but each one lands in the notebook's notes list instead of
  its sources. A note you send again is updated in place when it has changed. A Gemini Notebook note holds up to
  100,000 characters; send longer ones as sources.
- **Import and sync linked notes.** On the Sources tab, next to the search field, use the download icon to select
  notebook notes and save them as Markdown. Use the two arrows to review changes in either direction. The icon after
  them reads the list of sources again. [How sync works](#syncing-notes).
- **Choose the Google account.** The list at the top right of the sidebar shows the Google account in use. Switching
  it switches the sidebar: each account comes back with the notebook it had. The arrows next to the list read the
  accounts and their notebooks from your browser again, after you signed an account in or out there or made a
  notebook in the browser. The gauge next to them shows the limits and the usage of that account's Gemini Notebook
  plan: how many sources the notebook has of how many it takes, how many notebooks, and how much of the usage
  windows is left. The gear opens the plugin's settings.
- **Choose or create a notebook.** The box under it shows the notebook in use: select it to pick another notebook
  of that account, or make a new one with the **+** next to it. The list of notebooks is read at most every
  five minutes; the arrows next to the box read it now, for a notebook you made or renamed in the browser. A
  notebook you select shows its latest conversation from Gemini Notebook right away. Making a notebook keeps
  its dialog open, with a spinner, until Gemini Notebook has made it, and then tells you so.
- **See and switch sources.** The Sources tab lists what is in the notebook. Above the list you can search by title,
  show one type of source (PDF, web page, YouTube, note and so on) and sort by title; Gemini Notebook does not say
  when a source was added, so there is no order by date. Each row has three icons: the eye shows the text Gemini
  Notebook holds for it, the disk saves that text into the vault as a note (it asks for the folder, with **Remember
  this folder**), and the arrow downloads it as a Markdown file to your computer. A source you sent from this vault
  opens its own file instead. **Save several…** above the list opens a dialog where you tick sources and save them
  all into one folder, each as a note. A source you switch off is left out of your questions and of the Studio items
  you generate. The **Sources** link above the question field, in the Studio tab and in the Generate dialog opens
  the same choice as a dialog, and says how many are in use.
- **Ask a notebook.** The chat answers from the notebook's sources, with citations. Insert an answer into your note,
  with its question above it, or copy it. Inserting an answer the note already has asks first. Above the question
  field, **Insert entire chat into note** puts the whole conversation into the note and **Save entire chat** saves
  it as a note of its own. The sidebar keeps the newest 30 questions of a conversation; for a longer one the two
  buttons read the earlier ones from Gemini Notebook first, with a spinner on the button. Gemini Notebook answers in
  the language of your question.
  - Click a citation number or its name to see the text the answer cites. Only that text is shown: no note or
    file is opened, and for a source that came from this vault the dialog says where it is. Inserting an
    answer includes Obsidian links for matching citations.
  - Optionally include the note you have open, and add other vault files with **@ File** or by typing `@`: they
    are added to the notebook before the question is asked. The same confirmation applies to replacements.
    Canceling keeps your question in the input box. Including the open note is off by default.
  - The chat stays in the sidebar after a restart (you can turn this off).
  - Selecting a notebook loads the conversation you last had in Gemini Notebook itself, with its citations,
    and your next question continues it. **Restore chat from Gemini Notebook** (the clock icon on the Chat
    tab) does the same later on, for what you asked in the browser since; it asks before replacing a chat
    the sidebar already shows.
  - **Save chat as a note** (the stacked disks icon) writes the whole conversation into a new note: every question as a
    callout, its answer under it, and the sources with links to your vault files where it knows them. Every
    answer also has **Save as note**, for just that question and answer. Saving asks for the folder, starting
    at the folder of the note you have open, or at "Gemini Notebook" when no note is open. A folder name
    that does not exist yet is created. Switch on **Remember this folder** and the dialog of the whole
    conversation starts with that folder from then on, while a single question and answer is saved there without
    asking. Switch it off, or clear **Folder for saved chats** in the settings, and the folder is forgotten.
  - **Auto sync** is off until you turn it on: the dialog that asks where the chat goes has an **Auto sync** switch.
    Switched on, the entire chat you saved last is kept in sync: every 15 minutes the questions and answers that are
    new in Gemini Notebook are added to the end of that note, and what you wrote into the note stays. Only that one
    note is kept in sync; saving the chat again moves auto sync to the new note. The same run brings the chat in the
    sidebar up to date when the conversation went on in the browser. The dialog also names the note that is in sync
    and has **Sync now**. The switch counts at once: switched off, auto sync stops, also when you then cancel the
    dialog. Once a chat note is in sync, a small icon after **Save entire chat** shows it, lit while auto sync is
    on: it opens a dialog that names the note, with the same switch, **Sync now** and **Open note**. A new chat in
    Gemini Notebook is another conversation and is not added, and a note you delete is not made again.
- **Generate Studio items.** Audio and video overviews, reports, quizzes, flashcards, mind maps, slide decks and
  infographics, with the options of Gemini Notebook's own dialogs: Immersive audio with its length in minutes, a
  video's visual style, a quiz's question types and images, and the review step for videos and slide decks.
  - **Save to folder** is on by default. Each item type remembers its own switch and folder. Turn it off to
    keep the result in Studio and use **Save to vault** later if you want a local copy. Turning it back on
    restores your folder. With saving on, a blank folder means the vault root.
  - Each item keeps the choice you made when you clicked **Generate**, even if you change the switch or
    restart Obsidian before the item is ready.
  - A mind map is saved as a note with a diagram (Mermaid) and an outline of its branches.
    Choose **Save mind map as Canvas** beside a ready map to open a separate, editable board with one card
    per topic. The command palette also lists older maps stored as notebook notes. Saving again creates a
    new board and keeps your edits to previous copies.
  - The Studio tab lists the notebook's items: save one into the vault, open the saved file, or delete
    it from the notebook. The list can be searched by title, narrowed to one type of item and sorted: newest, oldest
    or A–Z. **Save several…** opens a dialog where you tick finished items and save them all into one folder; it
    says which ones the vault already has, and has the same lists of types and orders. While an item is being saved,
    its row shows a spinner and its buttons wait. Opening a file that is already open goes to its tab. A saved item
    can be saved once more into another folder.
  - An item you made in the browser has no folder yet, so saving it asks for one, starting at the folder of
    the note you have open. Switch on **Remember this folder** and the dialog starts with that folder from then
    on. This sets **Folder for Studio files**, the default for item types without their own folder choice.
- **Save a whole notebook into the vault.** The folder icon beside the notebook selector, or the command
  **Save notebook to vault**, writes the notebook as a folder of notes, laid out like the ExtendLM extension's
  export to Obsidian:
  - An index note with properties and links to everything below.
  - `Sources/` with the full text of each source, `Notes/`, `Studio/` (audio, video, slides and
    infographics go to `Studio/attachments/` and are embedded from a note) and `Chat/Chat.md` with the last
    chat, where citation numbers link to the sources.
  - You choose the folder and the parts. Sources and notes you sent from this vault are linked, not copied.
  - Saving again updates what changed in Gemini Notebook, never overwrites a file you edited in Obsidian,
    writes a deleted file again and deletes nothing.
- **Know what is going on.** The status line shows whether you are signed in and whether the extension in your
  browser is connected. When something fails, the message says what happened and what to do.

Sending a note from the file menu, with the Sources tab open in the sidebar:

![A file's menu with "Send to Gemini Notebook as a source" and "as a note", beside the Sources tab with its view and save icons](https://raw.githubusercontent.com/ExtendLM/obsidian-gemini-notebook/main/docs/screenshots/send-menu.png)

The Studio tab, and the dialog one of its buttons opens:

![The dialog for a new Studio item: what to make, its options, instructions, language and folder](https://raw.githubusercontent.com/ExtendLM/obsidian-gemini-notebook/main/docs/screenshots/generate.png)

A whole notebook saved into the vault, with its index note open:

![The file explorer with a saved notebook's folder (Chat, Notes, Sources, Studio) and the index note with its properties and links](https://raw.githubusercontent.com/ExtendLM/obsidian-gemini-notebook/main/docs/screenshots/save-notebook.png)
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
3. In Obsidian, open **Settings → Gemini Notebook (NotebookLM) - ExtendLM** and select **Sign in**. Your browser
   opens a page that asks you to approve access. If a different browser opens, select **Copy link** and open the
   link in the browser that has ExtendLM.
4. Select **Choose** next to **Notebook**, or run **Choose notebook** from the command palette.

## Syncing notes

1. Choose a notebook. Run **Import notebook notes** to select notes and a destination folder, or send a vault
   note **as a note**. The plugin remembers the link in this vault. Import skips linked notes and appends a
   number if a file with the same name already exists.
2. Run **Sync linked notes** to check linked Markdown files in this notebook. Review each proposed direction.
   **Vault → notebook** sends the text with links converted to readable names and comments left out.
   **Notebook → vault** replaces the file contents with the notebook's Markdown.
3. If both copies changed, expand **Compare versions**. The default is **Skip**. You can choose which copy to
   keep or cancel and merge your edits first. Older links with no recorded version also need review if the
   texts differ.
4. Choose **Apply changes**. The plugin rechecks both copies and stops if either changed during review.
   Before replacing a vault file it saves the original in the vault's `ExtendLM backups` folder. If you
   resolve a conflict by sending the local copy, the notebook version is backed up there too.

Sync runs on demand and covers note contents only. Renaming a file in Obsidian keeps its link. File names,
notebook titles, uploaded sources and deletions do not sync. A missing copy is never deleted on the other side.
An interrupted batch leaves completed changes in place. Run sync again to review what remains.

## Commands

| Command | What it does |
|---|---|
| Open notebook sidebar | Opens the sidebar with the status, sources, Studio items and chat. |
| Send current note to notebook as a source | Sends the open note or file as a source. |
| Send current note to notebook as a note | Sends the open note into the notebook's notes list. |
| Import notebook notes | Selects notebook notes to save as linked Markdown files in a vault folder. |
| Sync linked notes | Reviews and applies edits in either direction for the selected notebook. |
| Save mind map as Canvas | Opens a separate editable Canvas for a selected mind map. |
| Restore chat from Gemini Notebook | Loads the notebook's latest conversation into the sidebar, to continue it. |
| Save chat as a note | Writes the conversation in the sidebar into a new note. |
| Save sources as notes | Saves the sources you select into a vault folder, each as a note with its text. |
| Save notebook to vault | Writes the notebook's sources, notes, Studio items and last chat as a folder of notes. |
| Send selection to notebook as a source | Sends the selected text as its own source. |
| Send selection to notebook as a note | Sends the selected text as its own note. |
| Choose notebook | Picks a notebook of the Google account in use, or makes a new one. |
| Generate a Studio item | Opens the dialog for making an audio overview, a report, a mind map and so on. |
| Check Studio items that are being made | Looks now whether items you started are ready, and saves them. |
| Check connection | Tells you whether the extension in your browser is reachable. |
| Sign in / Sign out | Connects or disconnects this vault. |

Files and folders in the file explorer, and selected text in the editor, have the same actions in their menus.

## Network use and privacy

- **Which servers.** The plugin contacts ExtendLM's servers only: `mcp.extendlm.com` for the actions,
  `api.extendlm.com` for signing in, and `extendlm.com` for one small file (see "Studio options" below). It
  never contacts Google itself.
- **What is sent.** The notes and files you send, your questions, your instructions for Studio items, and the
  choices needed to carry them out (notebook and account number). They go through the ExtendLM server to the
  extension in your browser, which passes them to Gemini Notebook under your Google account. Studio files come
  back the same way, as do notes you import or compare during sync, mind maps you convert to Canvas, the
  conversation you restore from Gemini Notebook, and a notebook's sources, notes and chat when you save the
  whole notebook.
- **When.** Your notes, files and questions are sent when you use a command, a menu action or the sidebar. Two
  things run by themselves, and only after you turned them on: a folder you import with auto sync sends its new
  files to the notebook you imported it into, and auto sync reads the conversation of the chat every 15 minutes.
  Selecting a notebook reads its latest conversation. In the background the plugin asks the server three things,
  without sending any content: which Google accounts your browser has (when the sidebar opens), whether the
  extension is connected (once a minute while the sidebar is open), and whether Studio items you started are ready
  (every 30 seconds while one is being made).
- **Studio options.** Gemini Notebook changes what its Studio dialogs offer from time to time. So that the
  Generate dialog can follow without a plugin update, the plugin reads the list of options from
  `https://extendlm.com/ext/obsidian-studio.json` when Obsidian starts, twice a day at most. Nothing is sent
  with that request. The file is data, never code: a list of option names and values that the plugin checks
  before use, and without it the options built into the plugin are used. Its format is described in
  [docs/studio-config.md](docs/studio-config.md).
- **Server records.** The ExtendLM server keeps a record of the actions it runs for you. See ExtendLM's
  [privacy policy](https://extendlm.com/privacy).
- **No analytics.** The plugin collects no telemetry and shows no ads.
- **Signing in.** While you sign in, the plugin listens on `127.0.0.1` (this computer only, a random port) for
  the browser's answer, and stops as soon as it arrives or you cancel.
- **What is stored.** The sign-in tokens are kept in Obsidian's secret storage, not in your vault's files. The
  plugin's `data.json` holds the chosen notebook, your options, which file became which source or note (so a
  changed one can replace it), hashes of uploaded text and both versions of linked notes, the
  sources you switched off, and the Studio items you started. With "Keep the
  chat between sessions" on, it also holds your recent questions, answers, quotes and citation IDs as plain text. "New chat" clears
  them, and so does turning the option off.
- **Files outside the vault.** None are read or written.

## Development

See the [roadmap](ROADMAP.md) for upcoming work and proposed features.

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
