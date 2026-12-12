import { StringDecoder } from "node:string_decoder";

export async function* boundedLogLines(source: AsyncIterable<Buffer>, maxChars: number): AsyncGenerator<string> {
  const decoder = new StringDecoder("utf8");
  let pending = "";

  function* append(text: string): Generator<string> {
    let start = 0;
    for (let end = text.indexOf("\n"); end !== -1; end = text.indexOf("\n", start)) {
      pending += text.slice(start, Math.min(end, start + maxChars + 2 - pending.length));
      const line = pending.endsWith("\r") ? pending.slice(0, -1) : pending;
      yield line.length > maxChars ? `${line.slice(0, maxChars)}…` : line;
      pending = "";
      start = end + 1;
    }
    pending += text.slice(start, start + maxChars + 2 - pending.length);
  }

  for await (const chunk of source) yield* append(decoder.write(chunk));
  yield* append(decoder.end());
  if (pending) yield pending.length > maxChars ? `${pending.slice(0, maxChars)}…` : pending;
}
