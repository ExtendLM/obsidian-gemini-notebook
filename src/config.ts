export const MCP_SERVER_URL = "https://mcp.extendlm.com/mcp";

/** How this install is named on ExtendLM's approval page and in its list of connected apps. */
export const CLIENT_NAME = "Obsidian (ExtendLM plugin)";

/** What the plugin asks for at sign-in: only what its features use. */
export const SCOPES = [
  "notebooks:read",
  "notebooks:write",
  "sources:read",
  "sources:write",
  "notes:read",
  "notes:write",
  "chat:read",
  "chat:write",
  "artifacts:read",
  "artifacts:create",
  "artifacts:write",
  "exports:create",
  "exports:download",
  "tasks:read",
  "tasks:write",
].join(" ");

export const EXTENSION_URL = "https://extendlm.com";
/** The Generate dialog's options as ExtendLM publishes them, so that they follow Gemini Notebook without a plugin release. */
export const STUDIO_CONFIG_URL = "https://extendlm.com/ext/obsidian-studio.json";
/** The plugin's own page: its "Set up" section walks through installing the extension, enabling MCP and signing in. */
export const SETUP_GUIDE_URL = "https://github.com/ExtendLM/obsidian-gemini-notebook#set-up";

export const CHAT_VIEW_TYPE = "extendlm-chat";
export const SESSION_SECRET_ID = "extendlm-session";
