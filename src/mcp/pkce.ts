const base64Url = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

/** URL-safe random text; 32 bytes give the 43 characters a PKCE verifier needs. */
export const randomToken = (byteLength: number): string => base64Url(crypto.getRandomValues(new Uint8Array(byteLength)));

export const codeChallenge = async (verifier: string): Promise<string> =>
  base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
