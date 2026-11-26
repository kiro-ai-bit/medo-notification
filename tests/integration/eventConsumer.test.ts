import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as schema from "@infrastructure/Persistence/schema/index.js";
import type { Db } from "@infrastructure/Persistence/db.js";
import {
  createDedupRepo,
  createFeedRowsRepo,
  createLedgerRepo,
  createPrefsRepo,
  createPushSubsRepo,
} from "@infrastructure/Persistence/repositories.js";
import {
  dispatchEvent,
  type ConsumerDeps,
} from "@application/EventConsumer/dispatchEvent.js";
import type { BrokerEvent } from "@kiro-ai-bit/eventing";
import type { Metrics } from "@core/metrics.js";

const MIGRATIONS = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../drizzle",
);

const PATIENT = "11111111-1111-4111-8111-111111111111";
const CG = "22222222-2222-4222-8222-222222222222";
const MED = "55555555-5555-4555-8555-555555555555";
const INVITE = "77777777-7777-4777-8777-777777777777";
const LINK = "99999999-9999-4999-8999-999999999999";
const EVENT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OCCURRED = "2026-11-26T10:00:00.000Z";

const metrics: Metrics = { incr: () => {} };
const silentLog = { warn: () => {}, error: () => {} };

interface SentEmail {
  to: string;
  subject: string;
}
interface SentPush {
  userId: string;
  endpoint: string;
}

async function setup(overrides: Partial<ConsumerDeps> = {}) {
  const pg = new PGlite();
  const db = drizzlePglite(pg, { schema }) as unknown as Db;
  await migratePglite(db as never, { migrationsFolder: MIGRATIONS });
  const feedRows = createFeedRowsRepo();
  const prefs = createPrefsRepo();
  const pushSubs = createPushSubsRepo();
  const ledger = createLedgerRepo();
  const dedup = createDedupRepo();
  const emails: SentEmail[] = [];
  const pushes: SentPush[] = [];
  let emailOk = true;
  const deps: ConsumerDeps = {
    db,
    metrics,
    logger: silentLog,
    feed: { db, feedRows, metrics },
    prefs: { db, prefs, metrics },
    pushSubs: { db, pushSubs, allowlist: ["fcm.googleapis.com"], metrics },
    ledger: { db, ledger, dedup },
    care: { listActiveLinks: async () => [{ linkId: LINK, caregiverId: CG }] },
    identity: {
      getUser: async (id: string) => ({
        id,
        displayName: id === PATIENT ? "Pat" : "CG",
        role: id === PATIENT ? "Patient" : "Caregiver",
        email: `${id.slice(0, 4)}@x.com`,
      }),
    },
    medicine: {
      getMedicineDisplay: async (id: string) => ({
        medicineId: id,
        displayName: "Amoxicillin",
        dosage: "500mg",
      }),
    },
    push: {
      sendPush: async (sub) => {
        pushes.push({ userId: sub.userId, endpoint: sub.endpoint });
        return { status: "ok" as const };
      },
    },
    email: {
      sendEmail: async (msg) => {
        if (!emailOk) return { sent: false as const, error: "resend down" };
        emails.push({ to: msg.to, subject: msg.subject });
        return { sent: true as const };
      },
    },
    ...overrides,
  };
  async function addSub(userId: string, tag: string) {
    await pushSubs.upsert(db, {
      userId,
      endpoint: `https://fcm.googleapis.com/fcm/send/${tag}`,
      p256dh: "k",
      auth: "a",
    });
  }
  async function feedFor(userId: string) {
    const res = await pg.query<{ type: string; title: string; body: string }>(
      `SELECT type,title,body FROM feed_rows WHERE user_id=$1 ORDER BY created_at`,
      [userId],
    );
    return res.rows;
  }
  async function setPref(
    userId: string,
    patch: { refillAlerts?: boolean; careLinkNotifications?: boolean },
  ) {
    await prefs.upsert(db, { userId, ...patch });
  }
  return {
    pg,
    db,
    deps,
    emails,
    pushes,
    addSub,
    feedFor,
    setPref,
    setEmailOk: (v: boolean) => {
      emailOk = v;
    },
  };
}

function ev(type: string, fields: Record<string, unknown>): BrokerEvent {
  return {
    id: "1",
    eventId: EVENT_ID,
    occurredAt: OCCURRED,
    type,
    ...fields,
  } as BrokerEvent;
}

describe("RefillThresholdCrossed", () => {
  const payload = {
    medicineId: MED,
    patientId: PATIENT,
    dosesRemaining: 4,
    threshold: 6,
  };

  it("writes feed rows for patient + caregiver and pref-gated push", async () => {
    const { deps, addSub, feedFor, pushes, pg } = await setup();
    await addSub(PATIENT, "p");
    await addSub(CG, "c");
    await dispatchEvent(deps, ev("RefillThresholdCrossed", payload));
    const pFeed = await feedFor(PATIENT);
    const cFeed = await feedFor(CG);
    expect(pFeed).toHaveLength(1);
    expect(cFeed).toHaveLength(1);
    expect(pFeed[0].type).toBe("refill");
    expect(pushes.map((p) => p.userId).sort()).toEqual([CG, PATIENT].sort());
    await pg.close();
  });

  it("muted refillAlerts → feed row still written, push skipped", async () => {
    const { deps, addSub, feedFor, pushes, setPref, pg } = await setup();
    await addSub(PATIENT, "p");
    await addSub(CG, "c");
    await setPref(CG, { refillAlerts: false });
    await dispatchEvent(deps, ev("RefillThresholdCrossed", payload));
    expect(await feedFor(CG)).toHaveLength(1);
    expect(pushes.map((p) => p.userId)).toEqual([PATIENT]);
    await pg.close();
  });

  it("redelivery is a no-op (markers + ledger dedup)", async () => {
    const { deps, addSub, feedFor, pushes, pg } = await setup();
    await addSub(PATIENT, "p");
    await addSub(CG, "c");
    await dispatchEvent(deps, ev("RefillThresholdCrossed", payload));
    await dispatchEvent(deps, ev("RefillThresholdCrossed", payload));
    expect(await feedFor(PATIENT)).toHaveLength(1);
    expect(await feedFor(CG)).toHaveLength(1);
    expect(pushes).toHaveLength(2);
    await pg.close();
  });
});

describe("CareLinkInviteCreated", () => {
  const payload = {
    inviteId: INVITE,
    patientId: PATIENT,
    caregiverEmail: "cg@x.com",
    inviteLink: "https://app.simmaps.com/invite/abc",
    expiresAt: "2026-12-03T00:00:00.000Z",
  };

  it("sends invite email only — zero feed rows, non-mutable", async () => {
    const { deps, emails, feedFor, pg } = await setup();
    await dispatchEvent(deps, ev("CareLinkInviteCreated", payload));
    expect(emails).toHaveLength(1);
    expect(emails[0].to).toBe("cg@x.com");
    expect(await feedFor(PATIENT)).toHaveLength(0);
    expect(await feedFor(CG)).toHaveLength(0);
    await pg.close();
  });

  it("redelivery does not resend email", async () => {
    const { deps, emails, pg } = await setup();
    await dispatchEvent(deps, ev("CareLinkInviteCreated", payload));
    await dispatchEvent(deps, ev("CareLinkInviteCreated", payload));
    expect(emails).toHaveLength(1);
    await pg.close();
  });

  it("Resend failure completes reaction without marker (fail-open)", async () => {
    const { deps, emails, setEmailOk, pg } = await setup();
    setEmailOk(false);
    await dispatchEvent(deps, ev("CareLinkInviteCreated", payload));
    expect(emails).toHaveLength(0);
    await pg.close();
  });
});

describe("Auth email events", () => {
  it("EmailVerificationRequested sends verify email", async () => {
    const { deps, emails, pg } = await setup();
    await dispatchEvent(
      deps,
      ev("EmailVerificationRequested", {
        userId: PATIENT,
        email: "p@x.com",
        verifyLink: "https://app.simmaps.com/verify/abc",
      }),
    );
    expect(emails).toHaveLength(1);
    expect(emails[0].to).toBe("p@x.com");
    expect(emails[0].subject.toLowerCase()).toContain("verify");
    await pg.close();
  });

  it("PasswordResetRequested sends reset email; dedup on replay", async () => {
    const { deps, emails, pg } = await setup();
    const e = ev("PasswordResetRequested", {
      userId: PATIENT,
      email: "p@x.com",
      resetLink: "https://app.simmaps.com/reset/abc",
    });
    await dispatchEvent(deps, e);
    await dispatchEvent(deps, e);
    expect(emails).toHaveLength(1);
    expect(emails[0].subject.toLowerCase()).toContain("reset");
    await pg.close();
  });
});

describe("CareLinkCreated / Ended / Declined / Expired", () => {
  it("Created → feed rows both parties + pref-gated push", async () => {
    const { deps, addSub, feedFor, pushes, pg } = await setup();
    await addSub(PATIENT, "p");
    await addSub(CG, "c");
    await dispatchEvent(
      deps,
      ev("CareLinkCreated", {
        linkId: LINK,
        patientId: PATIENT,
        caregiverId: CG,
      }),
    );
    expect(await feedFor(PATIENT)).toHaveLength(1);
    expect(await feedFor(CG)).toHaveLength(1);
    expect(pushes.length).toBeGreaterThan(0);
    await pg.close();
  });

  it("Ended → feed rows; muted pref suppresses push only", async () => {
    const { deps, addSub, feedFor, pushes, setPref, pg } = await setup();
    await addSub(PATIENT, "p");
    await addSub(CG, "c");
    await setPref(PATIENT, { careLinkNotifications: false });
    await dispatchEvent(
      deps,
      ev("CareLinkEnded", {
        linkId: LINK,
        patientId: PATIENT,
        caregiverId: CG,
        endedBy: PATIENT,
      }),
    );
    expect(await feedFor(PATIENT)).toHaveLength(1);
    expect(await feedFor(CG)).toHaveLength(1);
    expect(pushes.map((p) => p.userId)).toEqual([CG]);
    await pg.close();
  });

  it("InviteDeclined → feed rows, no push", async () => {
    const { deps, addSub, feedFor, pushes, pg } = await setup();
    await addSub(PATIENT, "p");
    await dispatchEvent(
      deps,
      ev("CareLinkInviteDeclined", {
        inviteId: INVITE,
        patientId: PATIENT,
        caregiverId: CG,
      }),
    );
    expect(await feedFor(PATIENT)).toHaveLength(1);
    expect(await feedFor(CG)).toHaveLength(1);
    expect(pushes).toHaveLength(0);
    await pg.close();
  });

  it("InviteExpired (no caregiverId) → patient feed row only", async () => {
    const { deps, feedFor, pg } = await setup();
    await dispatchEvent(
      deps,
      ev("CareLinkInviteExpired", { inviteId: INVITE, patientId: PATIENT }),
    );
    expect(await feedFor(PATIENT)).toHaveLength(1);
    expect(await feedFor(CG)).toHaveLength(0);
    await pg.close();
  });
});

describe("AccountDeleted purge", () => {
  it("purges all 4 user tables; redelivery no-op", async () => {
    const { deps, addSub, pg } = await setup();
    await addSub(PATIENT, "p");
    await pg.query(
      `INSERT INTO feed_rows (user_id,type,title,body) VALUES ($1,'system','t','b')`,
      [PATIENT],
    );
    await pg.query(
      `INSERT INTO notification_preferences (user_id) VALUES ($1)`,
      [PATIENT],
    );
    await pg.query(
      `INSERT INTO delivery_ledger (dedup_key,kind,recipient_user_id,channel) VALUES ('k1','reminder-push',$1,'push')`,
      [PATIENT],
    );
    const e = ev("AccountDeleted", { userId: PATIENT });
    await dispatchEvent(deps, e);
    await dispatchEvent(deps, e);
    for (const table of [
      "push_subscriptions",
      "feed_rows",
      "notification_preferences",
      "delivery_ledger",
    ]) {
      const col = table === "delivery_ledger" ? "recipient_user_id" : "user_id";
      const r = await pg.query<{ c: number }>(
        `SELECT count(*)::int c FROM ${table} WHERE ${col}=$1`,
        [PATIENT],
      );
      expect(Number(r.rows[0].c)).toBe(0);
    }
    await pg.close();
  });
});

describe("dispatchEvent boundary", () => {
  it("malformed payload throws (counts as failed attempt → DLQ)", async () => {
    const { deps, pg } = await setup();
    await expect(
      dispatchEvent(deps, ev("RefillThresholdCrossed", { bogus: true })),
    ).rejects.toThrow();
    await pg.close();
  });
});
