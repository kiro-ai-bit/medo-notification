import type { FastifyInstance } from "fastify";
import {
  FeedItemDtoSchema,
  FeedListQuerySchema,
  FeedListResponseSchema,
  MarkAllReadResponseSchema,
  NotificationIdParamsSchema,
  UnreadCountResponseSchema,
} from "@kiro-ai-bit/contracts";
import {
  listFeed,
  markAllRead,
  markRead,
  unreadCount,
  FEED_DEFAULT_LIMIT,
  FEED_MAX_LIMIT,
  type FeedDeps,
} from "@core/Feed/feed.js";
import { requireUser } from "../Middleware/authz.js";

export function registerFeedRoutes(app: FastifyInstance, deps: FeedDeps): void {
  app.get(
    "/v1/notifications",
    {
      config: { auth: "user", rateLimit: "read" },
      schema: {
        querystring: FeedListQuerySchema,
        response: { 200: FeedListResponseSchema },
      },
    },
    async (request) => {
      const user = requireUser(request);
      const q = request.query as { cursor?: string; limit?: number };
      const limit = Math.min(q.limit ?? FEED_DEFAULT_LIMIT, FEED_MAX_LIMIT);
      return listFeed(deps, user.sub, q.cursor ?? null, limit);
    },
  );

  app.get(
    "/v1/notifications/unread-count",
    {
      config: { auth: "user", rateLimit: "read" },
      schema: {
        response: { 200: UnreadCountResponseSchema },
      },
    },
    async (request) => {
      const user = requireUser(request);
      return unreadCount(deps, user.sub);
    },
  );

  app.post(
    "/v1/notifications/:id/read",
    {
      config: { auth: "user", rateLimit: "write" },
      schema: {
        params: NotificationIdParamsSchema,
        response: { 200: FeedItemDtoSchema },
      },
    },
    async (request) => {
      const user = requireUser(request);
      const { id } = request.params as { id: string };
      return markRead(deps, user.sub, id);
    },
  );

  app.post(
    "/v1/notifications/read-all",
    {
      config: { auth: "user", rateLimit: "write" },
      schema: {
        response: { 200: MarkAllReadResponseSchema },
      },
    },
    async (request) => {
      const user = requireUser(request);
      return markAllRead(deps, user.sub);
    },
  );
}
