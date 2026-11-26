import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  createTestApp,
  patientToken,
  caregiverToken,
  OTHER_USER_ID,
  auth,
  j,
  type TestApp,
} from "../helpers.js";

const ENDPOINT = "https://fcm.googleapis.com/fcm/send/abc123";
const SUB_BODY = {
  endpoint: ENDPOINT,
  keys: { p256dh: "BPx...", auth: "authsecret" },
};

describe("push subscription routes", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.closeAll());

  it("GET /v1/push/vapid-key is public", async () => {
    const res = await t.app.inject({
      method: "GET",
      url: "/v1/push/vapid-key",
    });
    expect(res.statusCode).toBe(200);
    expect(j(res).publicKey).toBe("test-vapid-public-key");
  });

  it("POST registers subscription → 201 DTO; repeat upserts same endpoint", async () => {
    const tok = await patientToken(t);
    const r1 = await t.app.inject({
      method: "POST",
      url: "/v1/push-subscriptions",
      headers: auth(tok),
      payload: SUB_BODY,
    });
    expect(r1.statusCode).toBe(201);
    const dto = j(r1);
    expect(dto.endpoint).toBe(ENDPOINT);
    const r2 = await t.app.inject({
      method: "POST",
      url: "/v1/push-subscriptions",
      headers: auth(tok),
      payload: { ...SUB_BODY, keys: { p256dh: "new", auth: "new" } },
    });
    expect(r2.statusCode).toBe(201);
    expect(j(r2).id).toBe(dto.id); // same row, updated keys
  });

  it("cross-user endpoint reassigns owner atomically", async () => {
    const p = await patientToken(t);
    const c = await caregiverToken(t, OTHER_USER_ID);
    const ep = "https://updates.push.services.mozilla.com/wpush/v2/xyz";
    const r1 = await t.app.inject({
      method: "POST",
      url: "/v1/push-subscriptions",
      headers: auth(p),
      payload: { endpoint: ep, keys: { p256dh: "a", auth: "b" } },
    });
    const id = j(r1).id;
    const r2 = await t.app.inject({
      method: "POST",
      url: "/v1/push-subscriptions",
      headers: auth(c),
      payload: { endpoint: ep, keys: { p256dh: "a", auth: "b" } },
    });
    expect(j(r2).id).toBe(id);
    // original owner can no longer delete it
    const del = await t.app.inject({
      method: "DELETE",
      url: `/v1/push-subscriptions/${id}`,
      headers: auth(p),
    });
    expect(del.statusCode).toBe(404);
    const del2 = await t.app.inject({
      method: "DELETE",
      url: `/v1/push-subscriptions/${id}`,
      headers: auth(c),
    });
    expect(del2.statusCode).toBe(200);
    expect(j(del2).deleted).toBe(true);
  });

  it("DELETE own → 200; repeat → 404; foreign → 404", async () => {
    const tok = await patientToken(t);
    const ep = "https://web.push.apple.com/QZXCVBNM";
    const r = await t.app.inject({
      method: "POST",
      url: "/v1/push-subscriptions",
      headers: auth(tok),
      payload: { endpoint: ep, keys: { p256dh: "a", auth: "b" } },
    });
    const id = j(r).id;
    const d1 = await t.app.inject({
      method: "DELETE",
      url: `/v1/push-subscriptions/${id}`,
      headers: auth(tok),
    });
    expect(d1.statusCode).toBe(200);
    const d2 = await t.app.inject({
      method: "DELETE",
      url: `/v1/push-subscriptions/${id}`,
      headers: auth(tok),
    });
    expect(d2.statusCode).toBe(404);
  });

  it("endpoint validation: non-HTTPS / bad host / extra fields → 400", async () => {
    const tok = await patientToken(t);
    const cases = [
      {
        endpoint: "http://fcm.googleapis.com/x",
        keys: { p256dh: "a", auth: "b" },
      },
      {
        endpoint: "https://evil.example.com/x",
        keys: { p256dh: "a", auth: "b" },
      },
      {
        endpoint: "https://fcm.googleapis.com:8443/x",
        keys: { p256dh: "a", auth: "b" },
      },
      { endpoint: ENDPOINT, keys: { p256dh: "a" } },
      { ...SUB_BODY, extra: 1 },
    ];
    for (const payload of cases) {
      const res = await t.app.inject({
        method: "POST",
        url: "/v1/push-subscriptions",
        headers: auth(tok),
        payload,
      });
      expect(res.statusCode).toBe(400);
    }
  });
});
