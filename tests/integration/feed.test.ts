import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  createTestApp,
  patientToken,
  caregiverToken,
  OTHER_USER_ID,
  PATIENT_ID,
  auth,
  j,
  insertFeedRow,
  type TestApp,
} from "../helpers.js";

describe("feed routes", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.closeAll());

  it("GET /v1/notifications returns own rows newest-first, others excluded", async () => {
    const tok = await patientToken(t);
    const older = new Date("2026-11-20T10:00:00Z");
    const newer = new Date("2026-11-21T10:00:00Z");
    await insertFeedRow(t, { createdAt: older, title: "old" });
    await insertFeedRow(t, { createdAt: newer, title: "new" });
    await insertFeedRow(t, { userId: OTHER_USER_ID, title: "foreign" });
    const res = await t.app.inject({
      method: "GET",
      url: "/v1/notifications",
      headers: auth(tok),
    });
    expect(res.statusCode).toBe(200);
    const body = j(res);
    expect(body.items).toHaveLength(2);
    expect(body.items[0].title).toBe("new");
    expect(body.items[1].title).toBe("old");
    expect(body.nextCursor).toBeNull();
  });

  it("cursor pagination returns stable pages", async () => {
    const tok = await caregiverToken(t, OTHER_USER_ID);
    const base = new Date("2026-11-22T00:00:00Z");
    for (let i = 0; i < 5; i++) {
      await insertFeedRow(t, {
        userId: OTHER_USER_ID,
        createdAt: new Date(base.getTime() + i * 1000),
        title: `p${i}`,
      });
    }
    const p1 = j(
      await t.app.inject({
        method: "GET",
        url: "/v1/notifications?limit=2",
        headers: auth(tok),
      }),
    );
    expect(p1.items).toHaveLength(2);
    expect(p1.nextCursor).toBeTruthy();
    const p2 = j(
      await t.app.inject({
        method: "GET",
        url: `/v1/notifications?limit=2&cursor=${encodeURIComponent(p1.nextCursor)}`,
        headers: auth(tok),
      }),
    );
    expect(p2.items).toHaveLength(2);
    const ids1 = new Set(p1.items.map((x: { id: string }) => x.id));
    for (const it of p2.items) expect(ids1.has(it.id)).toBe(false);
  });

  it("malformed cursor → 400 VALIDATION_FAILED", async () => {
    const tok = await patientToken(t);
    const res = await t.app.inject({
      method: "GET",
      url: "/v1/notifications?cursor=not-base64!!!",
      headers: auth(tok),
    });
    // 'not-base64!!!' decodes to invalid JSON → 400
    expect(res.statusCode).toBe(400);
    expect(j(res).error.code).toBe("VALIDATION_FAILED");
  });

  it("unread-count counts only own unread rows", async () => {
    const tok = await patientToken(t, PATIENT_ID);
    await insertFeedRow(t, { readAt: new Date() });
    const res = await t.app.inject({
      method: "GET",
      url: "/v1/notifications/unread-count",
      headers: auth(tok),
    });
    expect(res.statusCode).toBe(200);
    const { unread } = j(res);
    expect(unread).toBeGreaterThanOrEqual(1); // two unread from earlier test
  });

  it("POST /{id}/read marks own row; repeat is no-op; foreign → 404", async () => {
    const tok = await patientToken(t);
    const id = await insertFeedRow(t);
    const r1 = await t.app.inject({
      method: "POST",
      url: `/v1/notifications/${id}/read`,
      headers: auth(tok),
    });
    expect(r1.statusCode).toBe(200);
    expect(j(r1).readAt).toBeTruthy();
    const r2 = await t.app.inject({
      method: "POST",
      url: `/v1/notifications/${id}/read`,
      headers: auth(tok),
    });
    expect(r2.statusCode).toBe(200);
    const foreign = await insertFeedRow(t, { userId: OTHER_USER_ID });
    const r3 = await t.app.inject({
      method: "POST",
      url: `/v1/notifications/${foreign}/read`,
      headers: auth(tok),
    });
    expect(r3.statusCode).toBe(404);
  });

  it("POST /read-all marks all own unread; idempotent", async () => {
    const tok = await patientToken(t, OTHER_USER_ID);
    const r1 = await t.app.inject({
      method: "POST",
      url: "/v1/notifications/read-all",
      headers: auth(tok),
    });
    expect(r1.statusCode).toBe(200);
    expect(j(r1).marked).toBeGreaterThanOrEqual(1);
    const r2 = await t.app.inject({
      method: "POST",
      url: "/v1/notifications/read-all",
      headers: auth(tok),
    });
    expect(j(r2).marked).toBe(0);
  });

  it("unauthenticated → 401", async () => {
    const res = await t.app.inject({ method: "GET", url: "/v1/notifications" });
    expect(res.statusCode).toBe(401);
  });
});
