import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as schema from "@infrastructure/Persistence/schema/index.js";
import type { Db } from "@infrastructure/Persistence/db.js";
import {
  createLedgerRepo,
  createPushSubsRepo,
} from "@infrastructure/Persistence/repositories.js";
import { createReminderEngine } from "@application/ReminderEngine/reminderEngine.js";
import type { ReminderEngineDeps } from "@application/ReminderEngine/reminderEngine.js";
import type { DueDoseDto } from "@kiro-ai-bit/contracts";
import type { DueWindow } from "@infrastructure/Persistence/schema/index.js";
import type { Metrics } from "@core/metrics.js";
import { DependencyError } from "@core/errors.js";

const MIGRATIONS = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../drizzle",
);

const PATIENT = "11111111-1111-4111-8111-111111111111";
const CG1 = "22222222-2222-4222-8222-222222222222";
const MED = "55555555-5555-4555-8555-555555555555";
const SCHED = "66666666-6666-4666-8666-666666666666";
const D1 = "33333333-3333-4333-8333-333333333333";
const D2 = "88888888-8888-4888-8888-888888888888";
const NOW = new Date("2026-11-26T12:00:00.000Z");

const metrics: Metrics = { incr: () => {} };
const silentLog = { warn: () => {}, error: () => {}, info: () => {} };

function dose(id: string, patientId = PATIENT): DueDoseDto {
  return {
    doseId: id,
    medicineId: MED,
    patientId,
    scheduleId: SCHED,
    localDate: "2026-11-26",
    doseTime: "08:00",
    scheduledAt: "2026-11-26T03:00:00.000Z",
    outcome: "unmarked",
    skippedByUser: false,
    snoozedUntil: null,
  } as DueDoseDto;
}

interface Sent {
  userId: string;
  endpoint: string;
  url: string;
}

async function setup(overrides: Partial<ReminderEngineDeps> = {}) {
  const pg = new PGlite();
  const db = drizzlePglite(pg, { schema }) as unknown as Db;
  await migratePglite(db as never, { migrationsFolder: MIGRATIONS });
  const pushSubs = createPushSubsRepo();
  const sent: Sent[] = [];
  let sendResult: { status: "ok" | "prune" | "retryExhausted" | "error" } = {
    status: "ok",
  };
  const engine = createReminderEngine({
    scheduleDose: { listDueDoses: async () => [] },
    care: { listActiveLinks: async () => [] },
    identity: {
      getUser: async (id: string) => ({
        id,
        displayName: "U",
        role: "Patient",
        email: "u@x.com",
      }),
    },
    medicine: {
      getMedicineDisplay: async (id: string) => ({
        medicineId: id,
        displayName: "Amoxicillin",
        dosage: "500mg",
      }),
    },
    pushSubs: { db, pushSubs, allowlist: ["fcm.googleapis.com"], metrics },
    ledger: {
      db,
      ledger: createLedgerRepo(),
      dedup: {
        hasAction: async () => false,
        markAction: async () => {},
        purgeExpired: async () => 0,
      },
    },
    push: {
      buildReminderPayload: (d) => ({
        title: "Take Amoxicillin 500mg",
        body: "Scheduled 08:00",
        tag: `medo-dose-${d.doseId}`,
        data: { doseId: d.doseId, url: `/today?dose=${d.doseId}` },
      }),
      sendPush: async (sub, payload) => {
        sent.push({
          userId: sub.userId,
          endpoint: sub.endpoint,
          url: (payload as { data: { url: string } }).data.url,
        });
        return sendResult;
      },
      optionsFor: (doseId: string, w: DueWindow) => ({
        ttl: 3600,
        urgency: "high" as const,
        topic: `dose-${doseId}-${w}`,
      }),
    },
    metrics,
    logger: silentLog,
    ...overrides,
  });
  async function addSub(userId: string, tag: string) {
    await pushSubs.upsert(db, {
      userId,
      endpoint: `https://fcm.googleapis.com/fcm/send/${tag}`,
      p256dh: "k",
      auth: "a",
    });
  }
  async function subCount(userId: string): Promise<number> {
    return (await pushSubs.listForUser(db, userId)).length;
  }
  return {
    pg,
    db,
    engine,
    sent,
    addSub,
    subCount,
    setSendResult: (r: typeof sendResult) => {
      sendResult = r;
    },
  };
}

describe("runReminderTick window matrix", () => {
  it("early/on-time: patient push only, caregiver none", async () => {
    for (const w of ["early", "on-time"] as DueWindow[]) {
      const { engine, addSub, sent, pg } = await setup({
        scheduleDose: {
          listDueDoses: async (win: DueWindow) => (win === w ? [dose(D1)] : []),
        },
        care: {
          listActiveLinks: async () => [{ linkId: "l1", caregiverId: CG1 }],
        },
      });
      await addSub(PATIENT, "p");
      await addSub(CG1, "c");
      const report = await engine.runReminderTick(NOW);
      expect(report.pushesSent).toBe(1);
      expect(sent.map((s) => s.userId)).toEqual([PATIENT]);
      expect(sent[0].url).toBe(`/today?dose=${D1}`);
      await pg.close();
    }
  });

  it("late/hourly/missed-lock: patient + caregiver push", async () => {
    for (const w of ["late", "hourly", "missed-lock"] as DueWindow[]) {
      const { engine, addSub, sent, pg } = await setup({
        scheduleDose: {
          listDueDoses: async (win: DueWindow) => (win === w ? [dose(D1)] : []),
        },
        care: {
          listActiveLinks: async () => [{ linkId: "l1", caregiverId: CG1 }],
        },
      });
      await addSub(PATIENT, "p");
      await addSub(CG1, "c");
      const report = await engine.runReminderTick(NOW);
      expect(report.pushesSent).toBe(2);
      expect(sent.map((s) => s.userId).sort()).toEqual([CG1, PATIENT].sort());
      await pg.close();
    }
  });
});

describe("runReminderTick dedup + prune + failures", () => {
  it("re-tick sends nothing (ledger dedup_key)", async () => {
    const { engine, addSub, sent, pg } = await setup({
      scheduleDose: { listDueDoses: async () => [dose(D1)] },
    });
    await addSub(PATIENT, "p");
    const r1 = await engine.runReminderTick(NOW);
    const r2 = await engine.runReminderTick(NOW);
    expect(r1.pushesSent).toBe(5); // one per window
    expect(r2.pushesSent).toBe(0);
    expect(sent).toHaveLength(5);
    await pg.close();
  });

  it("prune result deletes subscription, no ledger send counted", async () => {
    const { engine, addSub, subCount, setSendResult, pg } = await setup({
      scheduleDose: {
        listDueDoses: async (w: DueWindow) => (w === "on-time" ? [dose(D1)] : []),
      },
    });
    await addSub(PATIENT, "p");
    setSendResult({ status: "prune" });
    const report = await engine.runReminderTick(NOW);
    expect(report.pushesPruned).toBe(1);
    expect(report.pushesSent).toBe(0);
    expect(await subCount(PATIENT)).toBe(0);
    await pg.close();
  });

  it("links failure skips whole patient; other patients unaffected", async () => {
    const P2 = "99999999-9999-4999-8999-999999999999";
    const { engine, addSub, sent, pg } = await setup({
      scheduleDose: {
        listDueDoses: async () => [dose(D1, PATIENT), dose(D2, P2)],
      },
      care: {
        listActiveLinks: async (pid: string) => {
          if (pid === PATIENT) throw new DependencyError("care down");
          return [];
        },
      },
    });
    await addSub(PATIENT, "p");
    await addSub(P2, "p2");
    const report = await engine.runReminderTick(NOW);
    expect(report.skipped).toBe(5); // patient dose skipped in all 5 windows
    expect(sent.every((s) => s.userId === P2)).toBe(true);
    await pg.close();
  });

  it("due-poll failure aborts whole tick", async () => {
    const { engine, pg } = await setup({
      scheduleDose: {
        listDueDoses: async (w: DueWindow) => {
          if (w === "late") throw new DependencyError("sd down");
          return [dose(D1)];
        },
      },
    });
    const report = await engine.runReminderTick(NOW);
    expect(report.polled).toBe(2); // early, on-time ok; late threw → abort
    expect(report.errors).toBe(1);
    await pg.close();
  });

  it("medicine display failure skips that dose's sends", async () => {
    const { engine, addSub, sent, pg } = await setup({
      scheduleDose: { listDueDoses: async () => [dose(D1)] },
      medicine: {
        getMedicineDisplay: async () => {
          throw new DependencyError("med down");
        },
      },
    });
    await addSub(PATIENT, "p");
    const report = await engine.runReminderTick(NOW);
    expect(report.skipped).toBe(5);
    expect(sent).toHaveLength(0);
    await pg.close();
  });

  it("marked or user-skipped doses produce zero sends", async () => {
    const marked = { ...dose(D1), outcome: "taken-on-time" } as DueDoseDto;
    const skipped = { ...dose(D2), skippedByUser: true } as DueDoseDto;
    const { engine, addSub, sent, pg } = await setup({
      scheduleDose: { listDueDoses: async () => [marked, skipped] },
    });
    await addSub(PATIENT, "p");
    const report = await engine.runReminderTick(NOW);
    expect(report.pushesSent).toBe(0);
    expect(sent).toHaveLength(0);
    await pg.close();
  });

  it("directory failure does not block push", async () => {
    const { engine, addSub, sent, pg } = await setup({
      scheduleDose: {
        listDueDoses: async (w: DueWindow) => (w === "on-time" ? [dose(D1)] : []),
      },
      identity: {
        getUser: async () => {
          throw new DependencyError("id down");
        },
      },
    });
    await addSub(PATIENT, "p");
    const report = await engine.runReminderTick(NOW);
    expect(report.pushesSent).toBe(1);
    expect(sent).toHaveLength(1);
    await pg.close();
  });
});
