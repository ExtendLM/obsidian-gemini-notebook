// The HTTP seam: Obsidian's requestUrl in the app, a plain fetch in tests.

export interface HttpRequest {
  url: string;
  method: "GET" | "POST" | "PUT";
  headers?: Record<string, string>;
  contentType?: string;
  body?: string | ArrayBuffer;
  /** The answer is a file: return its bytes instead of text. */
  binary?: boolean;
}

export interface HttpResponse {
  status: number;
  /** Header names in lower case. */
  headers: Record<string, string>;
  text: string;
  /** Set for a binary request. */
  bytes?: ArrayBuffer;
}

export type HttpSend = (request: HttpRequest) => Promise<HttpResponse>;

export const mediaType = (response: HttpResponse): string => (response.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();

export const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** HTTPS, or plain HTTP on this computer only (local test servers). */
export const isAllowedServerUrl = (raw: unknown): raw is string => {
  if (typeof raw !== "string") return false;
  try {
    const url = new URL(raw);
    if (url.username || url.password) return false;
    if (url.protocol === "https:") return true;
    return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
  } catch {
    return false;
  }
};
