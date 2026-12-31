# Gemini Notebook (NotebookLM) · Obsidian roadmap

The order below is a proposal. Each item describes work in the Obsidian plugin. Some features already exist in the browser extension. Availability can depend on the installed extension and the selected Google account.

## Current work

- [x] Import selected notebook notes into a vault folder as linked Markdown files.
- [x] Review changes to linked note content in both directions. Skip conflicts by default, keep backups and leave deletions alone.
- [x] Preview cited passages and their vault paths when available. Link matching vault files in inserted and saved answers.
- [x] Convert current and older Gemini Notebook mind maps into editable Obsidian Canvas files.
- [x] Resume the latest Gemini Notebook conversation in the sidebar and save it as Markdown.
- [x] Save a whole notebook into the vault as a folder of notes, with the layout and re-save rules of the extension's Obsidian export.
- [x] Optionally send new files from watched folders once and append new turns to the last saved chat.
- [x] Remember the automatic save switch and destination folder for each of the eight Studio formats.
- [x] Auto-download existing and future Studio items to a chosen folder per notebook, checking every 15 minutes.
- [x] Offer immersive audio overviews and show usage limits and reset times when available.

## Next up

- [ ] **More export formats.** Offer format selection when starting a job and when saving an existing artifact. Remember the choice across restarts and allow additional copies without replacing the original.

  | Studio item | Additional choices |
  | --- | --- |
  | Flashcards and quizzes | Anki-compatible TSV, HTML, CSV, JSON and Word (.docx) |
  | Reports | Word (.docx) |
  | Slide decks | PowerPoint (.pptx) |
  | Mind maps | Raw JSON, HTML and CSV |
  | Comics | Markdown script alongside the existing PDF download |

- [ ] **Studio context.** Review new and edited attachments before generation. Use the same source replacement confirmation as chat.
- [ ] **Downloads.** Detect new artifacts immediately after a chat response, optionally embed downloaded files in the originating note and offer a configurable check interval.
- [ ] **Sources.** Rename and remove individual sources with deletion confirmation, check freshness and refresh eligible sources. Preview duplicate groups before cleanup, merge ordered sources and copy or move items between notebooks.
- [ ] **Links.** Extract web and YouTube links from a note. Review the selection, duplicates and available capacity before sending. Support Google Drive files with the required file details. PowerPoint source uploads depend on server support.

## Vault and chat

- [ ] Create a Markdown notebook dashboard with a summary and links to local notes, sources and saved artifacts.
- [ ] Optionally record notebook and source identifiers in YAML properties.
- [ ] Ask a question across selected notebooks and keep each answer's citations tied to its original notebook.
- [ ] Choose among a notebook's earlier conversations, not only the latest one.
- [ ] Offer notebook instructions, response length, learning guide mode and suggested questions.
- [ ] Explore scheduled sync for edits to existing files in watched folders, tagged files or linked notes. Preview the affected files and require confirmation for deletions.
- [ ] Offer a manual interface language setting and Traditional Chinese translations.

## Studio and study tools

- [ ] Generate data tables, comics and cinematic videos. Explore interactive sites when supported. Site downloads require additional export support.
- [ ] Offer delayed generation on supported items, retry failed jobs, rename artifacts, revise a slide into a new deck and suggest report topics.
- [ ] Add a Mermaid flowchart and optional JSON backup to mind map Markdown. Provide vault-friendly flashcard review and practice.
- [ ] Export a notebook's sources as ZIP or JSON.

## Research and organization

- [ ] Start fast or deep web research and fast Drive research from a question or selection. Review results before importing them and save a cited report.
- [ ] Search and import US and European company filings.
- [ ] Show source summaries and keywords, generate source labels, and organize notebooks with collections, folders and tags.
- [ ] Browse the ExtendLM library, bring selected files into notebooks and reuse saved prompts.
- [ ] Manage collaborators and sharing with explicit confirmation for access changes.
- [ ] Run and monitor approved automations and support recurring research workflows.

Research, labels, tags, folders, prompts, library access, collaborator management and automations require additional permissions. Request them when the corresponding features are enabled.

## Platform

- [ ] Explore mobile support. This requires a mobile-compatible sign-in flow and server changes.
