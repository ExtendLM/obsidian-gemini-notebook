import { requestUrl } from "obsidian";

import { McpError } from "../mcp/errors";
import type { HttpSend } from "../mcp/http";

/** Obsidian's own request function: it is not bound by the page's cross-origin rules and sends no Origin. */
export const obsidianHttp: HttpSend = async (request) => {
  try {
    const response = await requestUrl({
      url: request.url,
      method: request.method,
      headers: request.headers,
      contentType: request.contentType,
      body: request.body,
      throw: false,
    });
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(response.headers)) headers[name.toLowerCase()] = value;
    if (request.binary) return { status: response.status, headers, text: "", bytes: response.arrayBuffer };
    return { status: response.status, headers, text: response.text };
  } catch (error) {
    throw new McpError("network", error instanceof Error ? error.message : String(error));
  }
};
