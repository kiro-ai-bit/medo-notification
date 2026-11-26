import type { FastifyInstance } from "fastify";
import {
  DeletePushSubscriptionResponseSchema,
  PushSubscriptionDtoSchema,
  PushSubscriptionIdParamsSchema,
  RegisterPushSubscriptionRequestSchema,
  VapidKeyResponseSchema,
  type RegisterPushSubscriptionRequest,
} from "@kiro-ai-bit/contracts";
import {
  registerSubscription,
  unregisterSubscription,
  type PushSubscriptionDeps,
} from "@core/PushSubscription/pushSubscription.js";
import { requireUser } from "../Middleware/authz.js";

export interface PushRouteDeps extends PushSubscriptionDeps {
  vapidPublicKey: string;
}

export function registerPushRoutes(
  app: FastifyInstance,
  deps: PushRouteDeps,
): void {
  // Public route — no auth (LLD §6); rate-limit class "public" by-IP.
  app.get(
    "/v1/push/vapid-key",
    {
      config: { rateLimit: "public" },
      schema: { response: { 200: VapidKeyResponseSchema } },
    },
    async () => ({ publicKey: deps.vapidPublicKey }),
  );

  app.post(
    "/v1/push-subscriptions",
    {
      config: { auth: "user", rateLimit: "write" },
      schema: {
        body: RegisterPushSubscriptionRequestSchema,
        response: { 201: PushSubscriptionDtoSchema },
      },
    },
    async (request, reply) => {
      const user = requireUser(request);
      const body = request.body as RegisterPushSubscriptionRequest;
      const { dto } = await registerSubscription(deps, user.sub, body);
      return reply.code(201).send(dto);
    },
  );

  app.delete(
    "/v1/push-subscriptions/:id",
    {
      config: { auth: "user", rateLimit: "write" },
      schema: {
        params: PushSubscriptionIdParamsSchema,
        response: { 200: DeletePushSubscriptionResponseSchema },
      },
    },
    async (request) => {
      const user = requireUser(request);
      const { id } = request.params as { id: string };
      await unregisterSubscription(deps, user.sub, id);
      return { deleted: true as const };
    },
  );
}
