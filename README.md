# Gemini Notebook (NotebookLM)

Use Gemini Notebook in Obsidian’s right sidebar. Select two papers, ask “Where do these studies disagree?”
and click a citation to read the passage behind the answer. Insert the answer into your note or save the
whole conversation as Markdown.

> [!IMPORTANT]
> **Requires the [ExtendLM browser extension](https://chromewebstore.google.com/detail/extendlm-notebooklm-exten/jefclkefiknlccjcjmkkhlcfkdgcmgcm) with MCP enabled.**
> Your notebook content passes through ExtendLM’s MCP server to complete requests you authorize.
> **ExtendLM keeps no permanent copy of your notebook content.** [How data is handled](#network-use-and-privacy)

## Key features

- **[Notebooks and sources](#sources-and-notes)** — Switch Google accounts, create notebooks and choose which
  sources Chat and Studio use. Send a selection, a note, multiple files or a folder from your vault.
- **[Chat with citations](#chat)** — Type `@` to attach files or include the open note. Continue your latest
  Gemini Notebook conversation and save answers with links back to matching vault files.
- **[Two-way note sync](#syncing-notes)** — Link notebook notes to Markdown files. Review edits in either
  direction, compare conflicting versions and keep backups.
- **Optional auto-sync** — Send new files from [watched folders](#sources-and-notes) once. Separately, append
  new questions and answers from the same conversation to your [last saved chat](#chat) every 15 minutes.
- **[Studio generation](#studio)** — Create audio and video overviews, reports, quizzes, flashcards, mind maps,
  slide decks and infographics. Each format remembers whether to save automatically and which folder to use.
- **[Studio auto-download](#studio)** — Pick a vault folder for a notebook’s existing and future Studio items,
  including ones you create in the browser.
- **[Editable mind maps](#studio)** — Turn a map into an Obsidian Canvas with one card per topic, or save it
  as a Markdown outline with a Mermaid diagram for maps of up to 400 topics.
- **[Notebook export](#save-a-notebook)** — Save sources, notes, Studio items, media and the latest chat in
  a vault folder with a linked index. Export again to pick up changes while keeping your local edits.

[Set up](#set-up) · [Screenshots](#screenshots) · [Settings](#settings) · [Commands](#commands)

## What you need

- **The [ExtendLM](https://extendlm.com) browser extension**, installed in your browser, with that browser running
  while you use the plugin.
- **A free ExtendLM account.** Sign in to the extension and enable **MCP** in its settings.
- **A Google account** signed in to Gemini Notebook in the same browser profile.
- **Obsidian 1.11.4 or later, on desktop.** The plugin does not work on mobile.

## What it does

Click the speech bubble in the ribbon to open the sidebar. Choose a Google account and notebook at the top,
then use **Sources**, **Chat** or **Studio**. In a narrow sidebar, hover over an icon to see what it does.

![The sidebar next to a note, on the Chat tab: a question, its answer with citations, and the buttons to copy, insert or save it](https://raw.githubusercontent.com/ExtendLM/obsidian-gemini-notebook/main/docs/screenshots/sidebar.png)

### Sources and notes

- **Send notes and files as sources.** Send the current note, selected text, several files, or a folder’s notes.
  **Add files** lets you search the vault by title, filter by file type or folder, and sort the results.
  Choosing a named folder includes its subfolders. Files already in the notebook are marked.
  - **Send open file as source** sends the file you have open. With no file open, you choose one.
  - Besides notes: PDF, EPUB, Word (`.docx`), text and CSV files, images, and audio or video recordings.
    PowerPoint files are not accepted.
  - Unchanged files are skipped. If a file has changed, the plugin lists the sources it will replace, including
    any parts Gemini Notebook split the upload into. It asks once before sending and removes the old sources
    only after the new upload succeeds. Canceling stops the whole send.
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
  plan. You can check source and notebook counts against your limits. When available, the gauge also shows
  the remaining five-hour and weekly allowances, reset times and which actions have reached a limit.
  Use **Refresh** to check again. The gear opens the plugin's settings.
- **Choose or create a notebook.** The box under it shows the notebook in use: select it to pick another notebook
  of that account, or make a new one with the **+** next to it. The list of notebooks is read at most every
  five minutes; the arrows next to the box read it now, for a notebook you made or renamed in the browser. A
  notebook you select shows its latest conversation from Gemini Notebook right away. Making a notebook keeps
  its dialog open, with a spinner, until Gemini Notebook has made it, and then tells you so.
- **See and switch sources.** Search by title, filter by type, or sort by title or by date when dates are
  available. The Sources and Studio tabs remember their sort orders separately. **Save several…** starts
  with the tab’s current type and sort order so you can save a group of items to one folder.
  - **Choose what the notebook uses.** The **Sources** link in Chat, Studio and the Generate dialog shows
    how many sources are active. The choice is shared across these views and remembered per notebook.
    To use only PDFs, for example, choose **Clear selection**, filter by PDF, click **Select visible**, then
    **Save**. You can combine several filters by repeating **Select visible** before saving.
  - A source sent from this vault opens its original file. For other sources, the disk saves the text as a
    note and the arrow downloads a Markdown file to your computer. **Remember this folder** lets you skip
    the folder prompt on later saves.
  - **Save several…** skips sources already saved in the destination folder. It checks the
    `notebooklm_id` property, so renaming a note in that folder won’t create a duplicate.
  - The eye opens a text preview with **Save to vault as a note**, **Download as Markdown** and, for a web page,
    **Open the original**. Save a long source to read its full text. The Markdown includes the source ID and
    the original URL when available.
  - Only ready sources can contribute to answers and Studio items. The list also labels sources that are
    **Processing** or **Failed**, and marks notebook notes with **Note**.
  - Hovering a title shows it in full. While a source is being saved, its save icon turns into a spinner, and
    while the list is read the tab shows one too.

### Chat

- **Ask a notebook.** The chat answers from the notebook's sources, with citations. Insert an answer into your note,
  with its question above it, or copy it. Inserting an answer the note already has asks first. Above the question
  field, **Insert entire chat into note** puts the whole conversation into the note and **Save entire chat** saves
  it as a note of its own. The sidebar keeps the newest 30 questions of a conversation; for a longer one the two
  buttons read the earlier ones from Gemini Notebook first, with a spinner on the button. Gemini Notebook answers in
  the language of your question.
  - **Ask about selected text.** Highlight a passage in the editor, right-click and choose **Ask notebook
    about selection**. Chat opens with the passage in a draft. Edit the question before sending it.
  - Press **Enter** to ask or **Shift+Enter** for a new line. **Cancel** puts the question back in the
    input box. If a request fails, **Try again** resends the question.
  - Click a citation number or its name to read the cited passage and see the vault path when available.
    **Copy** in the citation dialog copies just the passage. **Copy** under the answer includes the answer
    and its numbered source titles. Inserting an answer includes Obsidian links for matching citations.
  - The plugin converts inline and display math in answers to Obsidian’s math syntax and preserves code spans
    and fenced code blocks.
  - **Insert into note** writes at the cursor or replaces selected text in the editor. In reading view it
    appends to the end of the note. Hover over the buttons for a reminder.
  - **New chat** asks before clearing the conversation from the sidebar. Gemini Notebook keeps its own history.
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

### Studio

- **Auto-download a notebook’s Studio items.** In **Studio**, click **Auto-download**, choose an existing
  vault folder or type a new one, then click **Save and check now**. Leave the field blank for the vault root.
  - The plugin downloads all ready items it can export, regardless of your search or filters. It checks again
    on startup, at sign-in and every 15 minutes while Obsidian is running. Keep the browser extension connected.
    Each notebook has its own setting and keeps syncing when you switch notebooks. Chat auto-sync can stay off.
  - Open **Auto-download** again to see the folder, check now, change the destination or **Turn off**.
    Switching folders downloads the items to the new folder and leaves the original files in place.
    The plugin skips copies it already tracks in the destination and never overwrites an existing file.
  - If you also use **Save to folder** for an immediate copy in a different folder, you’ll have a copy in each.
- **Generate Studio items.** Choose the item type in the Studio tab or switch it inside the dialog.
  The options scroll while the **Generate** button stays visible.
  - **Choose sources** shows how many sources the item will use. **Instructions** are required for reports
    and optional for other items. **Language** starts with the last language you used. The available
    languages and options adapt to the format you choose.
  - If you request a review, open Studio in Gemini Notebook in your browser to review the video’s producer
    notes or the slide deck’s outline. The item shows **Waiting for review** until you complete that step.
  - The status line counts pending items. The plugin checks them every 30 seconds. To check immediately,
    run **Check Studio items that are being made** from the command palette.
  - **Save to folder** is on by default. Each item type remembers its own switch and folder. Turn it off to
    skip the immediate save and use **Save to vault** later if you want a local copy. Turning it back on
    restores your folder. With saving on, a blank folder means the vault root.
  - Each item keeps the choice you made when you clicked **Generate**, even if you change the switch or
    restart Obsidian before the item is ready.
  - A mind map is saved as a Markdown outline. Maps with up to 400 topics also include a Mermaid diagram.
    Choose **Save mind map as Canvas** beside a ready map to open a separate, editable board with one card
    per topic. The command palette also lists older maps stored as notebook notes. Saving again creates a
    new board and keeps your edits to previous copies.
  - Search Studio by title, filter by type, or sort by newest, oldest or A–Z. **Save several…** lets you
    save finished items to one folder and marks items already in the vault. A spinner appears while an item
    saves and its buttons are temporarily disabled. Failed generations show **Failed**.
  - **Open** switches to the file’s tab if it’s already open. **Save a copy to another folder** keeps the
    previous file and makes the new copy the one that **Open** shows. Deleting an item from the notebook
    asks for confirmation and leaves your vault copy intact.
  - An item you made in the browser has no folder yet, so saving it asks for one, starting at the folder of
    the note you have open. Switch on **Remember this folder** and the dialog starts with that folder from then
    on. This sets **Folder for Studio files**, the default for item types without their own folder choice.

| Generate in Obsidian | Options in the dialog | Saved format |
|---|---|---|
| Audio overview | Deep dive, Brief or Immersive, with duration in minutes for Immersive | M4A |
| Video overview | Explainer or Short, visual style for explainers, producer notes review | MP4 |
| Report | Briefing document, study guide, blog post or custom instructions | Markdown |
| Quiz | Question count, difficulty, images and question types | Markdown |
| Flashcards | Card count and difficulty | Markdown |
| Mind map | Topic instructions | Markdown outline, Mermaid diagram up to 400 topics, optional Canvas |
| Slide deck | Detailed deck or presenter slides, length and outline review | PDF |
| Infographic | Orientation, visual style and level of detail | PNG |

You can also use **Save to vault** on existing data tables and comics from Gemini Notebook.
The plugin saves tables as CSV and comics as PDF.

### Save a notebook

- **Save a whole notebook into the vault.** Use the folder icon beside the notebook selector or the
  **Save notebook to vault** command. Choose **Sources**, **Notes**, **Studio**, **Media files** and
  **Chat** independently. The plugin remembers your folder and which parts you selected.
  - An index note links to the selected content in `Sources/`, `Notes/`, `Studio/` and `Chat/`.
    The export includes full source text and embeds media from `Studio/attachments/` in Studio notes.
    In `Chat/Chat.md`, citation numbers link to the sources.
  - The index links to the original vault files for sources and notes you sent from this vault.
    Data tables in a whole-notebook export become Markdown tables.
  - The progress notice has a **Stop** button. Files already written stay in the vault. The summary counts
    new, updated and unchanged files and reports any failures or local edits it preserved.
  - Saving again updates changed items, preserves files you edited in Obsidian and recreates missing files.
    It never deletes vault files. Choosing a different destination starts a separate copy.

### Connection and language

- **Know what is going on.** The status line shows whether you are signed in and whether the extension in your
  browser is connected. When it is not, the line has **Check again** and a link to the **Setup guide**. When
  something fails, the message says what happened and what to do.
- **English, German, Spanish, French and Chinese (Simplified)**, following Obsidian's language.

## Screenshots

Sending a note from the file menu, with the Sources tab open in the sidebar:

![A file's menu with "Send to Gemini Notebook as a source" and "as a note", beside the Sources tab with its view and save icons](https://raw.githubusercontent.com/ExtendLM/obsidian-gemini-notebook/main/docs/screenshots/send-menu.png)

The Studio tab, and the dialog one of its buttons opens:

![The dialog for a new Studio item: what to make, its options, instructions, language and folder](https://raw.githubusercontent.com/ExtendLM/obsidian-gemini-notebook/main/docs/screenshots/generate.png)

A whole notebook saved into the vault, with its index note open:

![The file explorer with a saved notebook's folder (Chat, Notes, Sources, Studio) and the index note with its properties and links](https://raw.githubusercontent.com/ExtendLM/obsidian-gemini-notebook/main/docs/screenshots/save-notebook.png)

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
3. In Obsidian, open **Settings → Gemini Notebook** and select **Sign in**. Your browser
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

## Settings

Open **Settings → Gemini Notebook** or select the gear at the top right of the sidebar.

| Setting | What it does |
|---|---|
| Requires the ExtendLM browser extension | Says what the plugin needs: the extension in your browser, signed in, with MCP enabled. |
| ExtendLM account | Sign in or out. Shows whether this vault is signed in. |
| Browser connection | Checks that the ExtendLM extension in your browser is reachable. |
| Notebook | Chooses the notebook in use. |
| Include the active note when asking | Adds the open note as a source before each question. Off at first. |
| Keep the chat between sessions | Keeps questions and answers in the sidebar after a restart, as plain text in the plugin's data file. On at first. |
| Folder for Studio files | The folder Studio files start with until an item type has its own. Blank uses the open note's folder, or "Gemini Notebook" when no note is open. |
| Folder for saved chats | The folder that saving the entire chat starts with. A single question and answer is saved there without asking. |
| Folder for saved sources | Where **Save to vault as a note** puts a source. Blank asks each time. |
| Folder for saved notebooks | Where **Save notebook to vault** puts a notebook's folder. "Gemini Notebook" at first. |
| Skip notes exported by ExtendLM | Notes that ExtendLM's Export to Obsidian wrote into the vault are not sent back. On at first. |

Turn on **Auto sync** in **Import folder** or when saving an entire chat. The two switches work independently.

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
| Check Studio items that are being made | Checks pending items now and saves those started with **Save to folder** enabled. Studio auto-download runs separately. |
| Check connection | Tells you whether the extension in your browser is reachable. |
| Sign in / Sign out | Connects or disconnects this vault. |

### Right-click menus

- **File explorer.** Right-click a file or a selection of files to send them as sources. Markdown notes can
  also be sent as notebook notes. Selecting a folder includes its Markdown notes in all subfolders.
  Use **Import folder** in the sidebar to include supported attachments or enable auto sync.
- **Editor.** Right-click selected text to send just that passage as a source or notebook note, or choose
  **Ask notebook about selection** to use it in a draft question.

## Network use and privacy

Your notebook content passes through ExtendLM’s Model Context Protocol (MCP) server between Obsidian
and the browser extension. **ExtendLM keeps no permanent copy of your notebook content.** The service
can hold files and results temporarily while it completes a transfer or delivers a response.
Files you save in Obsidian stay in your vault, and items you add to Gemini Notebook remain in your Google account.

- **Which servers.** The plugin contacts ExtendLM's servers only: `mcp.extendlm.com` for the actions,
  `api.extendlm.com` for signing in, and `extendlm.com` for one small configuration file (see "Studio options" below).
  The plugin never contacts Google directly.
- **What is sent.** The notes and files you send, your questions, your instructions for Studio items, and the
  choices needed to carry them out (notebook and account number). They go through the ExtendLM server to the
  extension in your browser, which passes them to Gemini Notebook under your Google account. Studio files come
  back the same way, as do notes you import or compare during sync, mind maps you convert to Canvas, the
  conversation you restore from Gemini Notebook, and a notebook's sources, notes and chat when you save the
  whole notebook.
- **When.** Your notes, files and questions are sent when you use a command, a menu action or the sidebar.
  If enabled, watched folders send new files to the chosen notebook and chat auto-sync reads your conversation
  every 15 minutes. Studio auto-download checks the notebooks you enable and downloads ready items when you
  save the setting, on startup, at sign-in and every 15 minutes.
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
- **Connection records.** ExtendLM may retain limited account, authorization and security records to
  manage access. You can revoke the plugin’s access or disable MCP in the extension’s settings. Revoking
  access leaves files already saved in your vault intact. See
  [MCP connections in ExtendLM’s privacy policy](https://extendlm.com/privacy#mcp).
- **No analytics.** The plugin collects no telemetry and shows no ads.
- **Signing in.** While you sign in, the plugin listens on `127.0.0.1` (this computer only, a random port) for
  the browser's answer, and stops as soon as it arrives or you cancel.
- **Local storage.** Obsidian’s secret storage holds sign-in tokens. The plugin’s `data.json` in your vault
  records your settings, notebook choices, linked file paths and IDs, content hashes, source selections,
  sync and export progress, Studio jobs and auto-download destinations and file paths. With **Keep the chat between sessions** enabled, it also stores
  recent questions, answers, quotes and citation IDs as plain text. **New chat** clears the current conversation.
  Turning the setting off clears saved sidebar chats.
- **Files outside the vault.** **Download as Markdown** uses Obsidian’s download dialog to save a source
  wherever you choose. **Save to vault as a note** writes to the vault.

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

ExtendLM is not affiliated with Google or Obsidian. Gemini is a trademark of Google LLC.

Released under the [MIT license](LICENSE).
