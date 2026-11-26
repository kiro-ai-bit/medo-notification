import { describe, expect, it, vi } from "vitest";
import {
  buildReminderPayload,
  createPushProviderClient,
  sendOptionsFor,
  type PushSubscriptionLike,
} from "@infrastructure/PushProviderClient/index.js";
import type { DueDoseDto } from "@kiro-ai-bit/contracts";

const SUB: PushSubscriptionLike = {
  userId: "11111111-1111-4111-8111-111111111111",
  endpoint: "https://fcm.googleapis.com/fcm/send/abc",
  p256dh: "p256dh-key",
  auth: "auth-key",
};

const ALLOWLIST = ["fcm.googleapis.com"];

function makeClient(sendNotification: ReturnType<typeof vi.fn>) {
  return createPushProviderClient({
    vapid: {
      publicKey: "pub",
      privateKey: "priv",
      subject: "mailto:test@example.com",
    },
    allowlist: ALLOWLIST,
    sendNotification: sendNotification as never,
  });
}

const DOSE = {
  doseId: "33333333-3333-4333-8333-333333333333",
  medicineId: "55555555-5555-4555-8555-555555555555",
  patientId: "11111111-1111-4111-8111-111111111111",
  scheduleId: "66666666-6666-4666-8666-666666666666",
  localDate: "2026-11-26",
  doseTime: "08:00",
  scheduledAt: "2026-11-26T03:00:00.000Z",
  outcome: "unmarked",
  skippedByUser: false,
  snoozedUntil: null,
} as DueDoseDto;

describe("buildReminderPayload", () => {
  it("composes themed payload with /today?dose= url (LD-NOT-18)", () => {
    const p = buildReminderPayload(
      DOSE,
      {
        medicineId: DOSE.medicineId,
        displayName: "Amoxicillin",
        dosage: "500mg",
      },
      "on-time",
    );
    expect(p.title).toBe("Take Amoxicillin 500mg");
    expect(p.body).toContain("08:00");
    expect(p.tag).toBe(`medo-dose-${DOSE.doseId}`);
    expect(p.data).toEqual({
      doseId: DOSE.doseId,
      url: `/today?dose=${DOSE.doseId}`,
    });
  });
});

describe("sendOptionsFor (LD-NOT-16)", () => {
  it("returns per-window TTL/Urgency/Topic", () => {
    expect(sendOptionsFor(DOSE.doseId, "early")).toEqual({
      ttl: 1800,
      urgency: "high",
      topic: `dose-${DOSE.doseId}-early`,
    });
    expect(sendOptionsFor(DOSE.doseId, "on-time")).toEqual({
      ttl: 3600,
      urgency: "high",
      topic: `dose-${DOSE.doseId}-on-time`,
    });
    expect(sendOptionsFor(DOSE.doseId, "late")).toEqual({
      ttl: 3600,
      urgency: "high",
      topic: `dose-${DOSE.doseId}-late`,
    });
    expect(sendOptionsFor(DOSE.doseId, "hourly")).toEqual({
      ttl: 1800,
      urgency: "normal",
      topic: `dose-${DOSE.doseId}-hourly`,
    });
    expect(sendOptionsFor(DOSE.doseId, "missed-lock")).toEqual({
      ttl: 86400,
      urgency: "high",
      topic: `dose-${DOSE.doseId}-missed`,
    });
  });
});

describe("sendPush", () => {
  it("returns ok on successful send", async () => {
    const send = vi.fn().mockResolvedValue({ statusCode: 201 });
    const client = makeClient(send);
    const r = await client.sendPush(
      SUB,
      buildReminderPayload(
        DOSE,
        {
          medicineId: DOSE.medicineId,
          displayName: "Amoxicillin",
          dosage: "500mg",
        },
        "on-time",
      ),
      sendOptionsFor(DOSE.doseId, "on-time"),
    );
    expect(r).toEqual({ status: "ok" });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("prunes on 404 and 410", async () => {
    for (const statusCode of [404, 410]) {
      const send = vi
        .fn()
        .mockRejectedValue(Object.assign(new Error("gone"), { statusCode }));
      const client = makeClient(send);
      const r = await client.sendPush(
        SUB,
        buildReminderPayload(
          DOSE,
          {
            medicineId: DOSE.medicineId,
            displayName: "X",
            dosage: "1",
          },
          "on-time",
        ),
        sendOptionsFor(DOSE.doseId, "on-time"),
      );
      expect(r).toEqual({ status: "prune" });
    }
  });

  it("prunes on 403 VapidPkHashMismatch only", async () => {
    const mismatch = vi.fn().mockRejectedValue(
      Object.assign(new Error("forbidden"), {
        statusCode: 403,
        body: "VapidPkHashMismatch",
      }),
    );
    expect(
      (
        await makeClient(mismatch).sendPush(
          SUB,
          buildReminderPayload(
            DOSE,
            {
              medicineId: DOSE.medicineId,
              displayName: "X",
              dosage: "1",
            },
            "on-time",
          ),
          sendOptionsFor(DOSE.doseId, "on-time"),
        )
      ).status,
    ).toBe("prune");

    const other403 = vi.fn().mockRejectedValue(
      Object.assign(new Error("forbidden"), {
        statusCode: 403,
        body: "nope",
      }),
    );
    expect(
      (
        await makeClient(other403).sendPush(
          SUB,
          buildReminderPayload(
            DOSE,
            {
              medicineId: DOSE.medicineId,
              displayName: "X",
              dosage: "1",
            },
            "on-time",
          ),
          sendOptionsFor(DOSE.doseId, "on-time"),
        )
      ).status,
    ).toBe("error");
  });

  it("drops via SSRF re-check when endpoint host leaves allowlist", async () => {
    const send = vi.fn();
    const client = makeClient(send);
    const r = await client.sendPush(
      { ...SUB, endpoint: "https://evil.example.com/push/1" },
      buildReminderPayload(
        DOSE,
        {
          medicineId: DOSE.medicineId,
          displayName: "X",
          dosage: "1",
        },
        "on-time",
      ),
      sendOptionsFor(DOSE.doseId, "on-time"),
    );
    expect(r).toEqual({ status: "error" });
    expect(send).not.toHaveBeenCalled();
  });

  it("retries 429/5xx bounded then retryExhausted", async () => {
    const send = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error("busy"), { statusCode: 429 }));
    const client = createPushProviderClient({
      vapid: { publicKey: "p", privateKey: "k", subject: "mailto:t@e.com" },
      allowlist: ALLOWLIST,
      sendNotification: send as never,
      sleep: async () => {},
    });
    const r = await client.sendPush(
      SUB,
      buildReminderPayload(
        DOSE,
        {
          medicineId: DOSE.medicineId,
          displayName: "X",
          dosage: "1",
        },
        "on-time",
      ),
      sendOptionsFor(DOSE.doseId, "on-time"),
    );
    expect(r).toEqual({ status: "retryExhausted" });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("succeeds on retry after transient 500", async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error("boom"), { statusCode: 500 }),
      )
      .mockResolvedValueOnce({ statusCode: 201 });
    const client = createPushProviderClient({
      vapid: { publicKey: "p", privateKey: "k", subject: "mailto:t@e.com" },
      allowlist: ALLOWLIST,
      sendNotification: send as never,
      sleep: async () => {},
    });
    const r = await client.sendPush(
      SUB,
      buildReminderPayload(
        DOSE,
        {
          medicineId: DOSE.medicineId,
          displayName: "X",
          dosage: "1",
        },
        "on-time",
      ),
      sendOptionsFor(DOSE.doseId, "on-time"),
    );
    expect(r).toEqual({ status: "ok" });
    expect(send).toHaveBeenCalledTimes(2);
  });
});
