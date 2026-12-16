// An SSE frame can span network chunks, including inside a UTF-8 character.
/** @param {ReadableStream<Uint8Array>} body */
export async function* agentEvents(body) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffered = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffered += value;
      let separator;
      while ((separator = /\r?\n\r?\n/.exec(buffered))) {
        const frame = buffered.slice(0, separator.index);
        buffered = buffered.slice(separator.index + separator[0].length);
        const data = frame.split(/\r?\n/).filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).replace(/^ /, "")).join("\n");
        if (data && data !== "[DONE]") yield JSON.parse(data);
      }
      if (buffered.length > 1_000_000) throw new Error("Oversized Agents SSE frame");
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
