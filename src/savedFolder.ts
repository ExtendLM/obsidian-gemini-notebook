// A folder setting that is remembered from a save dialog: empty asks (or follows the open note), "/" is the
// vault's top folder, anything else is the folder's path.

const TOP_FOLDER = "/";

export const validFolder = (folder: string): boolean =>
  !folder || folder.split("/").every((part) => !!part.trim() && !part.trim().startsWith(".") && !/[\\:*?"<>|]/.test(part));

const trimFolder = (value: string): string => value.trim().replace(/^\/+|\/+$/g, "");

/** The folder a setting names: null when it names none, "" for the vault's top folder. */
export const rememberedFolder = (setting: string): string | null => (setting.trim() ? trimFolder(setting) : null);

/** What the setting holds for a folder as it was typed or chosen; `unset` is what an empty one means. */
export const folderSetting = (folder: string, unset: boolean): string => {
  if (!folder.trim()) return unset ? "" : TOP_FOLDER;
  return trimFolder(folder) || TOP_FOLDER;
};

/**
 * What the setting holds after a save dialog whose "Remember this folder" switch showed whether a folder was
 * remembered: on, the folder as the dialog has it now; off, none is remembered any more.
 */
export const rememberedAfter = (folder: string, remember: boolean): string => (remember ? folderSetting(folder, false) : "");
