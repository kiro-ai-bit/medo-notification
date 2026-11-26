import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  createTestApp,
  patientToken,
  auth,
  j,
  type TestApp,
} from "../helpers.js";

describe("prefs routes", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.closeAll());

  it("GET absent row → both ON (lazy default)", async () => {
    const tok = await patientToken(t);
    const res = await t.app.inject({
      method: "GET",
      url: "/v1/notification-preferences",
      headers: auth(tok),
    });
    expect(res.statusCode).toBe(200);
    expect(j(res)).toEqual({
      refillAlerts: true,
      careLinkNotifications: true,
    });
  });

  it("PUT partial upsert + GET reflects; repeat converges", async () => {
    const tok = await patientToken(t);
    const r1 = await t.app.inject({
      method: "PUT",
      url: "/v1/notification-preferences",
      headers: auth(tok),
      payload: { refillAlerts: false },
    });
    expect(r1.statusCode).toBe(200);
    expect(j(r1)).toEqual({
      refillAlerts: false,
      careLinkNotifications: true,
    });
    const r2 = await t.app.inject({
      method: "PUT",
      url: "/v1/notification-preferences",
      headers: auth(tok),
      payload: { careLinkNotifications: false },
    });
    expect(j(r2)).toEqual({
      refillAlerts: false,
      careLinkNotifications: false,
    });
  });

  it("PUT empty body / non-toggle field / non-boolean → 400", async () => {
    const tok = await patientToken(t);
    for (const payload of [{}, { quietHours: true }, { refillAlerts: "yes" }]) {
      const res = await t.app.inject({
        method: "PUT",
        url: "/v1/notification-preferences",
        headers: auth(tok),
        payload,
      });
      expect(res.statusCode).toBe(400);
      expect(j(res).error.code).toBe("VALIDATION_FAILED");
    }
  });
});
