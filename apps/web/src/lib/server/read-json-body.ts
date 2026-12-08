/**
 * Read a bounded UTF-8 JSON request body with a 5s stall deadline. An empty
 * body is reported as `undefined` only when `allowEmpty` is set.
 */
export async function readBoundedJsonBody(
  request: Request,
  maxBytes: number,
  options: { allowEmpty?: boolean } = {},
): Promise<{ ok: true; body: unknown } | { ok: false; status: 400 | 413 }> {
  const reader = request.body?.getReader();
  if (!reader) return options.allowEmpty ? { ok: true, body: undefined } : { ok: false, status: 400 };
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void reader.cancel().catch(() => undefined);
  }, 5000);
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > maxBytes) {
        void reader.cancel().catch(() => undefined);
        return { ok: false, status: 413 };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400 };
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }

  try {
    const bytes = new Uint8Array(byteLength);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    if (timedOut) return { ok: false, status: 400 };
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (options.allowEmpty && text.trim() === "") return { ok: true, body: undefined };
    return { ok: true, body: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, status: 400 };
  }
}
