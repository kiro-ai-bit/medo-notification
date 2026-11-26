import { describe, it, expect } from "vitest";
import { encodeFeedCursor, decodeFeedCursor } from "@core/Feed/feed.js";
import { validatePushEndpoint } from "@core/PushSubscription/pushSubscription.js";
import {
  reminderDedupKey,
  emailDedupKey,
} from "@core/DeliveryLedger/ledger.js";
import { ValidationError } from "@core/errors.js";

describe("feed cursor codec", () => {
  it("round-trips {createdAt,id}", () => {
    const d = new Date("2026-11-26T12:00:00.000Z");
    const id = "11111111-1111-4111-8111-111111111111";
    const cur = encodeFeedCursor(d, id);
    expect(decodeFeedCursor(cur)).toEqual({ c: d.toISOString(), i: id });
  });
  it("rejects malformed cursors", () => {
    for (const bad of [
      "!!!",
      Buffer.from("{}").toString("base64url"),
      Buffer.from('{"c":5}').toString("base64url"),
    ]) {
      expect(() => decodeFeedCursor(bad)).toThrow(ValidationError);
    }
  });
});

describe("push endpoint validation", () => {
  const allow = ["push.example.com"];
  it("accepts allowlisted HTTPS 443 host", () => {
    expect(
      validatePushEndpoint("https://fcm.googleapis.com/fcm/send/x", allow),
    ).toBe("fcm.googleapis.com");
    expect(validatePushEndpoint("https://push.example.com/x", allow)).toBe(
      "push.example.com",
    );
    expect(validatePushEndpoint("https://web.push.apple.com/x", allow)).toBe(
      "web.push.apple.com",
    );
  });
  it("rejects http, non-443 port, userinfo, unknown host", () => {
    for (const ep of [
      "http://fcm.googleapis.com/x",
      "https://fcm.googleapis.com:8443/x",
      "https://user:pass@fcm.googleapis.com/x",
      "https://evil.com/x",
      "not-a-url",
    ]) {
      expect(() => validatePushEndpoint(ep, allow)).toThrow(ValidationError);
    }
  });
});

describe("ledger dedup keys (LD-NOT-03)", () => {
  it("encodes canonical strings", () => {
    expect(
      reminderDedupKey({
        doseId: "d",
        windowClass: "late",
        recipientUserId: "u",
        channel: "push",
      }),
    ).toBe("reminder-push:d:late:u");
    expect(
      emailDedupKey({
        doseId: "d",
        emailSeq: 2,
        recipientUserId: "u",
        channel: "email",
      }),
    ).toBe("fallback-email:d:2:u");
  });
});
