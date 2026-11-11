import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { sendTransactionalEmail } from "@/lib/server/email/mailer";

describe("transactional email delivery", () => {
  const originalPort = process.env.SMTP_PORT;

  beforeAll(() => {
    process.env.SMTP_HOST = "127.0.0.1";
  });

  afterAll(() => {
    if (originalPort === undefined) delete process.env.SMTP_PORT;
    else process.env.SMTP_PORT = originalPort;
  });

  it("returns a failure when SMTP delivery cannot connect", async () => {
    process.env.SMTP_PORT = "65535";

    const result = await sendTransactionalEmail({
      to: "nobody@example.com",
      subject: "Test",
      text: "Plain text",
      html: "<p>HTML</p>",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.length).toBeGreaterThan(0);
    }
  });
});
