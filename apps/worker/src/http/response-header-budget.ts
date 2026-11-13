import { HttpTargetPolicyError } from "./target-policy.js";

export const MAX_HTTP_RESPONSE_HEADER_BYTES = 16 * 1024;

/** Count plaintext wire bytes, not Node's normalized header values. Node's
 * maxHeaderSize omits some whitespace. Keep one bounded block buffer and one
 * aggregate counter across informational/final heads; never buffer body bytes.
 * This recognizes only head boundaries/status lines. Node still validates all
 * HTTP syntax, header fields, message framing and body lengths independently.
 */
export function createResponseHeaderBudget() {
  const block = Buffer.alloc(MAX_HTTP_RESPONSE_HEADER_BYTES);
  let total = 0;
  let length = 0;
  let informational = 0;
  let complete = false;
  const invalid = (): never => { throw new HttpTargetPolicyError("HTTP_RESPONSE_INVALID"); };
  return Object.freeze({
    get complete() { return complete; },
    consume(chunk: Buffer): void {
      if (complete) return;
      for (const byte of chunk) {
        total += 1;
        if (total > MAX_HTTP_RESPONSE_HEADER_BYTES) throw new HttpTargetPolicyError("HTTP_HEADERS_TOO_LARGE");
        // Reject alternate delimiters instead of disagreeing with the HTTP parser.
        const previous = block[length - 1];
        if ((previous === 13 && byte !== 10) || (byte === 10 && previous !== 13)) invalid();
        block[length++] = byte;
        if (length < 4 || block[length - 4] !== 13 || block[length - 3] !== 10 ||
          block[length - 2] !== 13 || byte !== 10) continue;
        const head = block.subarray(0, length);
        const statusLine = head.subarray(0, head.indexOf("\r\n")).toString("latin1");
        const match = /^HTTP\/1\.[01] ([0-9]{3})(?: [^\r\n]*)?$/.exec(statusLine);
        if (!match) return invalid();
        const status = Number(match[1]);
        if (status < 100 || status > 599 || status === 101) return invalid();
        if (status < 200) {
          informational += 1;
          if (informational > 4) return invalid();
          length = 0;
          continue;
        }
        complete = true;
        return; // Remainder of this chunk is body, not header budget.
      }
    },
  });
}
