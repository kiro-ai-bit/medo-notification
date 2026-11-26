import { describe, expect, it } from "vitest";
import { createEmailProviderClient } from "@infrastructure/EmailProviderClient/index.js";
import {
  careLinkInviteEmail,
  doseFallbackT1Email,
  doseFallbackT2Email,
  emailVerificationEmail,
  passwordResetEmail,
} from "@infrastructure/EmailProviderClient/templates.js";

const MSG = {
  to: "u@x.com",
  subject: "s",
  text: "t",
  html: "<p>h</p>",
};
const noSleep = () => Promise.resolve();

describe("email provider client", () => {
  it("sends via transport with configured From", async () => {
    const seen: { from?: string; to?: string }[] = [];
    const client = createEmailProviderClient({
      apiKey: "k",
      from: "Medo <notifications@notify.simmaps.com>",
      transport: async (m) => {
        seen.push(m);
        return { ok: true };
      },
      sleep: noSleep,
    });
    const res = await client.sendEmail(MSG);
    expect(res.sent).toBe(true);
    expect(seen[0].from).toBe("Medo <notifications@notify.simmaps.com>");
    expect(seen[0].to).toBe("u@x.com");
  });

  it("retries twice then fails open — never throws", async () => {
    let attempts = 0;
    const client = createEmailProviderClient({
      apiKey: "k",
      from: "f",
      transport: async () => {
        attempts += 1;
        return { ok: false, error: "boom" };
      },
      sleep: noSleep,
    });
    const res = await client.sendEmail(MSG);
    expect(res.sent).toBe(false);
    expect(attempts).toBe(3);
  });

  it("transport throw is also fail-open", async () => {
    const client = createEmailProviderClient({
      apiKey: "k",
      from: "f",
      transport: async () => {
        throw new Error("net down");
      },
      sleep: noSleep,
    });
    const res = await client.sendEmail(MSG);
    expect(res.sent).toBe(false);
    if (!res.sent) expect(res.error).toContain("net down");
  });
});

describe("email templates", () => {
  it("all five templates render subject/text/html", () => {
    const rendered = [
      careLinkInviteEmail({
        patientDisplayName: "Pat",
        inviteLink: "https://x/invite",
        expiresAt: "2026-12-01",
      }),
      emailVerificationEmail({ verifyLink: "https://x/v", expiryHint: "24h" }),
      passwordResetEmail({ resetLink: "https://x/r", expiryHint: "1h" }),
      doseFallbackT1Email({
        displayName: "Pat",
        medicineName: "Amox",
        doseTime: "08:00",
        date: "2026-11-26",
      }),
      doseFallbackT2Email({
        displayName: "Pat",
        medicineName: "Amox",
        date: "2026-11-26",
      }),
    ];
    for (const r of rendered) {
      expect(r.subject.length).toBeGreaterThan(0);
      expect(r.text).toContain("Medo");
      expect(r.html).toContain("<");
    }
  });
});
