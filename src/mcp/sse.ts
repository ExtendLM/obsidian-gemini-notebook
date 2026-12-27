/** The data payloads of a finished event stream, in order. Comment lines and other fields are skipped. */
export const sseDataPayloads = (text: string): string[] => {
  const payloads: string[] = [];
  let data: string[] = [];
  const flush = (): void => {
    if (data.length) payloads.push(data.join("\n"));
    data = [];
  };
  for (const line of text.split(/\r\n|\n|\r/)) {
    if (line === "") {
      flush();
      continue;
    }
    if (line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") data.push(value);
  }
  flush();
  return payloads;
};
