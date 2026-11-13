import { describe, expect, it } from "vitest";
import { createResponseHeaderBudget, MAX_HTTP_RESPONSE_HEADER_BYTES } from "../src/http/response-header-budget.js";

const consume = (parts: string[]) => {
  const budget = createResponseHeaderBudget();
  for (const part of parts) budget.consume(Buffer.from(part, "latin1"));
  return budget.complete;
};
const interim = "HTTP/1.1 103 Early Hints\r\nLink: ignored\r\n\r\n";
const head = "HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\n";
describe("raw response header budget", () => {
  const wire = interim + head + "BODY";
  it.each(Array.from({length: wire.length + 1}, (_, i) => i))("handles every two-chunk split at %i", (split) => {
    expect(consume([wire.slice(0, split), wire.slice(split)])).toBe(true);
  });
  it("handles bytewise delimiters and ignores body bytes including HTTP-looking text", () => {
    expect(consume([...wire, "HTTP/1.1 103 FAKE\r\n" + " ".repeat(100000)])).toBe(true);
  });
  it("does not complete without the final CRLF", () => {
    expect(consume([interim, head.slice(0, -1)])).toBe(false);
  });
  it("counts status bytes, whitespace and all CRLF exactly once", () => {
    const prefix = "HTTP/1.1 200 OK\r\nX: ";
    const suffix = "\r\n\r\n";
    const exact = prefix + " ".repeat(MAX_HTTP_RESPONSE_HEADER_BYTES - Buffer.byteLength(interim + prefix + suffix)) + suffix;
    expect(consume([interim, exact, " ".repeat(100000)])).toBe(true);
    expect(() => consume([interim, exact.slice(0, -4), " ", "\r\n\r\n"]))
      .toThrow(expect.objectContaining({ code: "HTTP_HEADERS_TOO_LARGE" }));
  });
  it.each([
    "HTTP/1.1 200 OK\n\n", "HTTP/1.1 200 OK\rX", "NOT HTTP\r\n\r\n",
    "HTTP/1.1 2000 BAD\r\n\r\n", "HTTP/1.1 099 BAD\r\n\r\n",
    "HTTP/1.1 101 Upgrade\r\n\r\n", interim.repeat(5),
  ])("fails closed on ambiguous framing %#", (raw) => {
    expect(() => consume([...raw])).toThrow(expect.objectContaining({ code: "HTTP_RESPONSE_INVALID" }));
  });
});
