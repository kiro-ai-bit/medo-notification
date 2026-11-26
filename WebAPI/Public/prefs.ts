import type { FastifyInstance } from "fastify";
import {
  NotificationPrefsDtoSchema,
  PutNotificationPrefsRequestSchema,
  type PutNotificationPrefsRequest,
} from "@kiro-ai-bit/contracts";
import { getPrefs, putPrefs, type PrefsDeps } from "@core/Prefs/prefs.js";
import { requireUser } from "../Middleware/authz.js";

export function registerPrefsRoutes(
  app: FastifyInstance,
  deps: PrefsDeps,
): void {
  app.get(
    "/v1/notification-preferences",
    {
      config: { auth: "user", rateLimit: "read" },
      schema: { response: { 200: NotificationPrefsDtoSchema } },
    },
    async (request) => {
      const user = requireUser(request);
      return getPrefs(deps, user.sub);
    },
  );

  app.put(
    "/v1/notification-preferences",
    {
      config: { auth: "user", rateLimit: "write" },
      schema: {
        body: PutNotificationPrefsRequestSchema,
        response: { 200: NotificationPrefsDtoSchema },
      },
    },
    async (request) => {
      const user = requireUser(request);
      const body = request.body as PutNotificationPrefsRequest;
      return putPrefs(deps, user.sub, body);
    },
  );
}
