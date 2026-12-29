# Studio config: the Generate dialog's options as data

The options of the plugin's **Generate a Studio item** dialog are not code. They are a small JSON file, so that
they can follow Gemini Notebook's own Studio dialogs without a plugin release.

| Copy | Where | Used |
| --- | --- | --- |
| Built in | `src/studio.json`, bundled into `main.js` | Always there: a new install, offline, or when the website has no file |
| Published | `https://extendlm.com/ext/obsidian-studio.json` (source: `public/ext/obsidian-studio.json` in ExtendLM's website project) | Replaces the built-in options of the kinds it names |

**The two files are kept identical.** Change both in the same change. `tests/studioConfig.test.ts` compares
them when the website project is next to this one, and checks that every kind in the published file is accepted.

## How the plugin reads it

- When Obsidian starts and when the Generate dialog opens, the plugin asks for the published file if its copy is
  older than 12 hours (1 hour after a failed attempt). It is a plain `GET` with nothing sent along.
- Nothing waits for the answer. An open dialog keeps its options; the next one uses what was read.
- The file is kept in the plugin's data and checked again every time it is loaded.
- No file at the address, the website's own page instead of JSON, or another `schemaVersion`: the built-in
  options are used. No answer at all (offline, a server error): the last file that was read stays in use.
- With a test server set in `data.json` the file is asked from that server (`/ext/obsidian-studio.json`), so
  tests never ask the website.

## What it can and cannot change

It can change, per kind, **which options the dialog shows, their values, their order, their defaults and when they
apply**, and **the list of languages** an item can be made in. It cannot add a kind of Studio item, name the tool
that is called, or change how an item is saved: those are in `src/studioKinds.ts` and `STUDIO_SAVE_FORMATS`.

An option's `key` and its values are sent as they are to the ExtendLM MCP tool of that kind
(`generate_audio_overview`, `generate_video_overview`, …). So only options and values that tool accepts
belong here: the tool refuses anything else, and the user sees its error.

## Format

```json
{
  "schemaVersion": 1,
  "kinds": {
    "audio": {
      "options": [
        { "key": "format", "values": ["deep_dive", "brief", "immersive"] },
        { "key": "length", "values": ["default", "short", "long"],
          "sentWhen": { "format": ["deep_dive", "brief"] },
          "shownWhen": { "format": ["deep_dive"] },
          "valueWhen": { "long": { "format": ["deep_dive"], "language": ["en"] } } },
        { "key": "duration_minutes", "values": ["5", "10", "20", "30", "40"], "numeric": true,
          "sentWhen": { "format": ["immersive"] } }
      ]
    }
  },
  "labels": { "en": { "studio_value_roundtable": "Roundtable" } }
}
```

- `schemaVersion`: `1`. A plugin ignores a file with another number and uses its built-in options, so a format
  change that older plugins cannot read gets a new number (and, if older plugins should keep getting updates, a
  new file name).
- `kinds`: `audio`, `video`, `report`, `quiz`, `flashcards`, `mind_map`, `slide_deck`, `infographic`. A kind
  that is left out keeps its built-in options. Other names are ignored. `{ "options": [] }` means no options.

Each option:

| Field | Meaning |
| --- | --- |
| `key` | The tool's argument name. Lower case letters, digits and `_`. |
| `type` | `choice` (default): one of `values`. `toggle`: a switch. `several`: checkboxes, at least one stays ticked. `text`: a text field. |
| `values` | `choice`, `several`: the allowed values, **the first is the default**. `toggle`: `["true"]` or `["false"]`, what the switch starts at. `text`: `[]`. |
| `defaults` | `several` only: the values that start ticked (all of them when absent). |
| `numeric` | `choice` only: the values are whole numbers and are sent as numbers. A key that ends in `_minutes` is shown as "5 minutes". |
| `maxLength` | `text` only: the longest text, up to 10000. |
| `label`, `desc` | Text keys for the row's name and description, when `studio_option_<key>` is not the right text. |
| `sentWhen` | The option exists only with these choices: `{ "<other option's key>": ["value", …] }`, all entries must hold. Without it: always. |
| `shownWhen` | The dialog shows the option only with these choices. An option that is sent but not shown goes at its default. |
| `valueWhen` | Per value, the choices it needs. May also name `"language"` with language codes (the dialog's output language). |

What is sent: a `choice` always (when `sentWhen` holds). A `toggle` and a `several` **only when they differ from
their default**, and a `text` only when filled in, so that an older ExtendLM extension, which may not know a newer
option, still accepts a request that leaves it alone. A `text` that is shown must be filled in.

## Languages

The language of an item is chosen from a list in the dialog. The list is Gemini Notebook's own, in its order and
with its names:

```json
"languages": [
  { "code": "af", "name": "Afrikaans" },
  { "code": "en", "name": "English" },
  { "code": "pt-BR", "name": "português (Brasil)" }
],
"languageRules": [
  { "kind": "video", "when": { "format": ["vertical"] },
    "remove": ["ceb", "ht", "th"],
    "add": [{ "code": "en-GB", "name": "English (United Kingdom)" }] }
]
```

- `languages`: the list, in the order it is shown. `code` is what the tool gets as `language`; `name` is shown as
  it is (at most 60 characters). Left out, or not well formed: the built-in list.
- `languageRules`: what a kind changes in that list while its choices are as `when` says (same form as
  `sentWhen`; without `when`: always). `remove` takes languages away, `add` appends languages of its own. The
  built-in rule is the Short video, which lacks some languages and has three English variants. Left out: the
  built-in rules. `[]`: no rules.
- The dialog starts at the language that was used last, or at Obsidian's language. A code Gemini Notebook writes
  another way is matched (`zh` is `zh-CN`, `pt` is `pt-PT`, `no` is `nb`, `en-GB` is `en`). When a kind does not
  take the chosen language, the dialog goes back to the usual one, and failing that to English.
- An option's `valueWhen` can name `"language"` with codes from this list ("Long" audio is for `en`).

## Texts

The row's name is the text `studio_option_<key>` (or `label`), a value's name is `studio_value_<value>`, both
from `src/locales/*.ts`. For an option or value that an installed plugin has no text for, the plugin takes
`labels.<language>.<text key>` from the file (Obsidian's language, then its base language, then `en`), and
without one it shows the name itself made readable (`retro_print` → "Retro print"). So:

1. Add the texts to all five locale files for the next release.
2. Add `labels` for the same keys to the published file, so plugins that are already installed read well too.

## What is refused

The file is checked before any of it is used. One option that is not well formed makes the plugin keep the
built-in options **for that kind**; the other kinds are still taken.

- A `key` the plugin fills in itself: `notebook_id`, `source_ids`, `language`, `prompt`, `auth_user_id`,
  `extension_connection`, `idempotency_key`, `generate_later`.
- Names that are not lower case identifiers of at most 80 characters; values with spaces or other characters.
- The same key or value twice; more than 16 options or 60 values; a condition that names an option the kind
  does not have; `defaults` or `valueWhen` that name a value the option does not have.
- A language whose code is not a language code, whose name is empty, longer than 60 characters or the second
  for its code; more than 300 languages or 20 rules; a rule for a kind the plugin does not have.
- A file over 200,000 characters.

## Changing an option: checklist

1. Edit `src/studio.json` and the website's `public/ext/obsidian-studio.json` so that they are identical. A
   language Gemini Notebook added or dropped goes into `languages` (and `languageRules` when a kind differs).
2. New option or value: add its texts to `src/locales/{en,de,es,fr,zh}.ts`, and `labels` to the published file.
3. `npx vitest run` (the format, the two files, the dialog's rules) and the Docker flow.
4. Publish the website file. Installed plugins pick it up within 12 hours.
