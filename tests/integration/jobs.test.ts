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
  createPushSubsRepo,
} from "@infrastructure/Persistence/repositories.js";
import { runFeedRetention } from "@application/Jobs/feedRetention.js";
import { runPushOrphanPurge } from "@application/Jobs/pushOrphanPurge.js";
import { runBrokerWatchdog } from "@application/Jobs/brokerWatchdog.js";
import { registerJobs } from "@application/Jobs/registerJobs.js";
import {
  PeerUnavailableError,
  PeerNotFoundError,
} from "@infrastructure/Clients/http.js";
import { wrap } from "../helpers.js";
import type { Queryable } from "@kiro-ai-bit/eventing";

const MIGRATIONS = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../drizzle",
);

const NOW = new Date("2026-12-01T05:00:00.000Z");
const OLD = new Date("2026-09-01T00:00:00.000Z"); // >60d ago
const USER = "11111111-1111-4111-8111-111111111111";

async function setup() {
  const pg = new PGlite();
  const db = drizzlePglite(pg, { schema }) as unknown as Db;
  await migratePglite(db as never, { migrationsFolder: MIGRATIONS });
  const brokerPg = new PGlite();
  // broker_db eventing schema (dead_letters etc.)
  await brokerPg.query(`CREATE TABLE IF NOT EXISTS dead_letters (
    id BIGSERIAL PRIMARY KEY,
    event_row_id BIGINT,
    event_id UUID NOT NULL,
    consumer_name TEXT NOT NULL,
    event_type TEXT NOT NULL,
    payload JSONB NOT NULL DEFAULT '{}',
    last_error TEXT NOT NULL DEFAULT '',
    attempts INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    replayed_at TIMESTAMPTZ
  )`);
  return {
    pg,
    db,
    brokerPg,
    broker: wrap(brokerPg) as Queryable,
    feed: { db, feedRows: createFeedRowsRepo() },
    ledger: {
      db,
      ledger: createLedgerRepo(),
      dedup: createDedupRepo(),
    },
    pushSubs: {
      db,
      pushSubs: createPushSubsRepo(),
      allowlist: ["fcm.googleapis.com"],
    },
  };
}

describe("feed-retention job", () => {
  it("purges old feed rows, ledger rows, and markers; keeps fresh", async () => {
    const { pg, feed, ledger } = await setup();
    await pg.query(
      `INSERT INTO feed_rows (user_id,type,title,body,created_at,read_at) VALUES
       ($1,'system','old-unread','b',$2,NULL),
       ($1,'system','old-read','b',$2,$2),
       ($1,'system','fresh','b',$3,NULL)`,
      [USER, OLD, NOW],
    );
    await pg.query(
      `INSERT INTO delivery_ledger (dedup_key,kind,recipient_user_id,channel,sent_at) VALUES
       ('k-old','reminder-push',$1,'push',$2),
       ('k-new','reminder-push',$1,'push',$3)`,
      [USER, OLD, NOW],
    );
    await pg.query(
      `INSERT INTO processed_event_markers (event_id,action,processed_at) VALUES
       ($1::uuid,'feed:x',$2),
       (gen_random_uuid(),'feed:y',$3)`,
      ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", OLD, NOW],
    );
    const report = await runFeedRetention({ feed, ledger }, NOW);
    expect(report.feedRows).toBe(2);
    expect(report.ledgerRows).toBe(1);
    expect(report.markers).toBe(1);
    const feedCount = await pg.query<{ c: number }>(
      `SELECT count(*)::int c FROM feed_rows`,
    );
    expect(feedCount.rows[0].c).toBe(1);
    await pg.close();
  });
});

describe("push-orphan-purge job", () => {
  it("deletes subs for missing users, keeps resolvable, skips on failure", async () => {
    const { pg, pushSubs } = await setup();
    const repo = pushSubs.pushSubs;
    for (const [uid, tag] of [
      [USER, "keep"],
      ["22222222-2222-4222-8222-222222222222", "gone"],
      ["33333333-3333-4333-8333-333333333333", "err"],
    ] as const) {
      await repo.upsert(pushSubs.db, {
        userId: uid,
        endpoint: `https://fcm.googleapis.com/fcm/send/${tag}`,
        p256dh: "k",
        auth: "a",
      });
    }
    const resolveUser = async (userId: string) => {
      if (userId === USER) return { id: userId };
      if (userId.startsWith("2222")) throw new PeerNotFoundError("404");
      throw new PeerUnavailableError("down");
    };
    const report = await runPushOrphanPurge({
      pushSubs,
      resolveUser,
      metrics: { incr: () => {} },
    });
    expect(report.deleted).toBe(1);
    expect(report.skipped).toBe(1); // failing sub + batch remainder skipped
    const remaining = await repo.listAll(pushSubs.db);
    expect(remaining.map((r) => r.userId).sort()).toEqual(
      [USER, "33333333-3333-4333-8333-333333333333"].sort(),
    );
    await pg.close();
  });
});

describe("broker-watchdog job", () => {
  it("counts unreplayed dead letters, alerts, purges >30d", async () => {
    const { brokerPg, broker } = await setup();
    const old = new Date(NOW.getTime() - 40 * 24 * 3600 * 1000);
    await brokerPg.query(
      `INSERT INTO dead_letters (event_id,consumer_name,event_type,payload,last_error,attempts,created_at) VALUES
       (gen_random_uuid(),'notification-main','AccountDeleted','{}','x',5,$1),
       (gen_random_uuid(),'notification-main','AccountDeleted','{}','x',5,$2)`,
      [old.toISOString(), NOW.toISOString()],
    );
    let alerted = 0;
    const report = await runBrokerWatchdog(
      {
        broker,
        metrics: { incr: () => {} },
        onAlert: () => {
          alerted += 1;
        },
      },
      NOW,
    );
    expect(report.deadLetters).toBe(2);
    expect(alerted).toBe(1);
    expect(report.purged).toBe(1);
    const left = await brokerPg.query<{ c: number }>(
      `SELECT count(*)::int c FROM dead_letters`,
    );
    expect(left.rows[0].c).toBe(1);
    await brokerPg.close();
  });
});

describe("registerJobs", () => {
  it("runs a job once with metrics + isRunning guard", async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const jobs = registerJobs({
      start: false,
      metrics: { incr: () => {} },
      runners: {
        "reminder-email-tick": async () => {
          calls += 1;
          await gate;
        },
        "feed-retention": async () => {},
        "push-orphan-purge": async () => {},
        "broker-watchdog": async () => {},
      },
    });
    const p1 = jobs.runOnce("reminder-email-tick", NOW);
    const p2 = jobs.runOnce("reminder-email-tick", NOW); // overlap → skipped
    release();
    await Promise.all([p1, p2]);
    expect(calls).toBe(1);
    jobs.stop();
  });
});
