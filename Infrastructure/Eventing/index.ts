import {
  createConsumerWorker,
  ensureConsumerOffsetsSchema,
  ensureEventingSchema,
  type BrokerEvent,
  type ConsumerHandle,
  type EventType,
  type Logger,
  type Queryable,
} from "@kiro-ai-bit/eventing";

// LLD §7.2 — all 9 consumed event types on a single consumer group.
export const NOTIFICATION_CONSUMED_EVENTS: readonly EventType[] = [
  "RefillThresholdCrossed",
  "CareLinkInviteCreated",
  "CareLinkInviteDeclined",
  "CareLinkInviteExpired",
  "CareLinkCreated",
  "CareLinkEnded",
  "AccountDeleted",
  "EmailVerificationRequested",
  "PasswordResetRequested",
];

export async function ensureNotificationEventing(deps: {
  service: Queryable;
  broker: Queryable;
}): Promise<void> {
  await ensureEventingSchema({ service: deps.service, broker: deps.broker });
  // consumer_offsets is package-owned DDL (also mirrored in drizzle schema)
  await ensureConsumerOffsetsSchema(deps.service);
}

export async function startNotificationConsumer(deps: {
  service: Queryable;
  broker: Queryable | string;
  brokerDsn?: string;
  dispatch: (event: BrokerEvent) => Promise<void>;
  logger?: Logger;
}): Promise<ConsumerHandle> {
  return createConsumerWorker({
    service: deps.service,
    broker: deps.brokerDsn ?? deps.broker,
    consumer: "notification-main",
    subscribe: NOTIFICATION_CONSUMED_EVENTS,
    dispatch: deps.dispatch,
    pollIntervalMs: 5000,
    logger: deps.logger,
  });
}
