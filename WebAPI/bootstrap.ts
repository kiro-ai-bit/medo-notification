import Fastify, { type FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import * as Sentry from "@sentry/node";
import {
  rateLimitPlugin,
  type RateLimitOptions,
} from "@kiro-ai-bit/rate-limit";
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";
import type { JWK } from "jose";
import type { Db } from "@infrastructure/Persistence/db.js";
import type { Queryable } from "@kiro-ai-bit/eventing";
import type { ConsumerHandle } from "@kiro-ai-bit/eventing";
import {
  ensureNotificationEventing,
  startNotificationConsumer,
} from "@infrastructure/Eventing/index.js";
import {
  dispatchEvent,
  type ConsumerDeps,
} from "@application/EventConsumer/dispatchEvent.js";
import { createJwksCache } from "@infrastructure/AuthzClient/jwks.js";
import { createServiceTokenMinter } from "@infrastructure/AuthzClient/serviceToken.js";
import { createScheduleDoseClient } from "@infrastructure/ScheduleDoseClient/index.js";
import { createCareClient } from "@infrastructure/CareClient/index.js";
import { createIdentityClient } from "@infrastructure/IdentityClient/index.js";
import { createMedicineClient } from "@infrastructure/MedicineClient/index.js";
import { createPushProviderClient } from "@infrastructure/PushProviderClient/index.js";
import {
  buildReminderPayload,
  sendOptionsFor,
} from "@infrastructure/PushProviderClient/index.js";
import { createReminderEngine } from "@application/ReminderEngine/reminderEngine.js";
import { createEmailProviderClient } from "@infrastructure/EmailProviderClient/index.js";
import {
  registerJobs,
  type JobsHandle,
  type JobName,
} from "@application/Jobs/registerJobs.js";
import { runFeedRetention } from "@application/Jobs/feedRetention.js";
import { runPushOrphanPurge } from "@application/Jobs/pushOrphanPurge.js";
import { runBrokerWatchdog } from "@application/Jobs/brokerWatchdog.js";
import {
  createDedupRepo,
  createFeedRowsRepo,
  createLedgerRepo,
  createPrefsRepo,
  createPushSubsRepo,
} from "@infrastructure/Persistence/repositories.js";
import { registerErrorHandler } from "./Middleware/errors.js";
import { registerAuthn } from "./Middleware/authn.js";
import {
  createMetrics,
  registerRedHook,
  type MetricsImpl,
} from "./Middleware/metrics.js";
import { registerFeedRoutes } from "./Public/feed.js";
import { registerPrefsRoutes } from "./Public/prefs.js";
import { registerPushRoutes } from "./Public/push.js";
import { registerPlatformRoutes } from "./Platform/routes.js";

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  BROKER_DATABASE_URL: z.string().min(1),
  SERVICE_PUBLIC_KEYS: z.string().min(1),
  SERVICE_PRIVATE_KEY: z.string().min(1),
  IDENTITY_JWKS_URL: z.string().min(1),
  CARE_BASE_URL: z.string().url(),
  MEDICINE_BASE_URL: z.string().url(),
  SCHEDULE_DOSE_BASE_URL: z.string().url(),
  VAPID_PUBLIC_KEY: z.string().min(1),
  VAPID_PRIVATE_KEY: z.string().min(1),
  VAPID_SUBJECT: z.string().min(1),
  RESEND_API_KEY: z.string().min(1),
  EMAIL_FROM: z.string().default("Medo <notifications@notify.simmaps.com>"),
  PUSH_ENDPOINT_ALLOWLIST: z.string().default(""),
  DIRECTORY_CACHE_TTL_MS: z.coerce.number().int().positive().optional(),
  SENTRY_DSN: z.string().optional().default(""),
  PORT: z.coerce.number().int().positive().default(3005),
  LOG_LEVEL: z.string().default("info"),
  NODE_ENV: z
    .enum(["development", "production", "test"])
    .default("development"),
});

export interface AppConfig {
  port: number;
  nodeEnv: string;
  logLevel: string;
  databaseUrl: string;
  brokerDatabaseUrl: string;
  servicePublicKeys: Record<string, JWK[]>;
  servicePrivateKey: JWK;
  identityJwksUrl: string;
  careBaseUrl: string;
  medicineBaseUrl: string;
  scheduleDoseBaseUrl: string;
  vapidPublicKey: string;
  vapidPrivateKey: string;
  vapidSubject: string;
  resendApiKey: string;
  emailFrom: string;
  pushEndpointAllowlist: string[];
  directoryCacheTtlMs: number;
  sentryDsn: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const e = envSchema.parse(env);
  return {
    port: e.PORT,
    nodeEnv: e.NODE_ENV,
    logLevel: e.LOG_LEVEL,
    databaseUrl: e.DATABASE_URL,
    brokerDatabaseUrl: e.BROKER_DATABASE_URL,
    servicePublicKeys: JSON.parse(e.SERVICE_PUBLIC_KEYS) as Record<
      string,
      JWK[]
    >,
    servicePrivateKey: JSON.parse(e.SERVICE_PRIVATE_KEY) as JWK,
    identityJwksUrl: e.IDENTITY_JWKS_URL,
    careBaseUrl: e.CARE_BASE_URL,
    medicineBaseUrl: e.MEDICINE_BASE_URL,
    scheduleDoseBaseUrl: e.SCHEDULE_DOSE_BASE_URL,
    vapidPublicKey: e.VAPID_PUBLIC_KEY,
    vapidPrivateKey: e.VAPID_PRIVATE_KEY,
    vapidSubject: e.VAPID_SUBJECT,
    resendApiKey: e.RESEND_API_KEY,
    emailFrom: e.EMAIL_FROM,
    pushEndpointAllowlist: e.PUSH_ENDPOINT_ALLOWLIST.split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0),
    directoryCacheTtlMs: e.DIRECTORY_CACHE_TTL_MS ?? 60_000,
    sentryDsn: e.SENTRY_DSN,
  };
}

export interface AppDeps {
  config: AppConfig;
  db: Db;
  notificationQueryable: Queryable;
  brokerQueryable: Queryable;
  brokerDsn?: string;
  rateLimitOptions?: RateLimitOptions;
  startWorkers?: boolean;
  fetchImpl?: typeof fetch;
}

export interface BuiltApp {
  app: FastifyInstance;
  db: Db;
  metrics: MetricsImpl;
  consumer?: ConsumerHandle;
  reminderTickRunOnce: (now?: Date) => Promise<{
    polled: number;
    doses: number;
    pushesSent: number;
    pushesPruned: number;
    emailsSent: number;
    skipped: number;
    errors: number;
  }>;
  identityDirectory: ReturnType<typeof createIdentityClient>;
  jobs: JobsHandle;
  jobRunOnce: (job: JobName, now?: Date) => Promise<unknown>;
  close: () => Promise<void>;
}

export async function buildApp(deps: AppDeps): Promise<BuiltApp> {
  const { config } = deps;
  if (config.sentryDsn) {
    Sentry.init({ dsn: config.sentryDsn, environment: config.nodeEnv });
  }

  const app = Fastify({
    logger: { level: config.logLevel },
    trustProxy: true,
    genReqId: (req) => {
      const h = req.headers["x-request-id"];
      return typeof h === "string" && h.length > 0 ? h : randomUUID();
    },
  }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.addHook("onSend", async (request, reply) => {
    reply.header("x-request-id", String(request.id));
  });

  registerErrorHandler(app);

  const metrics = createMetrics();
  registerRedHook(app, metrics);

  const jwks = createJwksCache({
    jwksUrl: config.identityJwksUrl,
    fetchImpl: deps.fetchImpl,
  });

  // user-JWT authN only — no inbound service-JWT surface except platform routes
  registerAuthn(app, {
    jwks,
    userIssuer: "medo-identity",
    userAudience: "medo",
    servicePublicKeys: config.servicePublicKeys,
    serviceAudience: "medo-notification",
  });
  await app.register(rateLimitPlugin, deps.rateLimitOptions ?? {});

  const feedRows = createFeedRowsRepo();
  const prefs = createPrefsRepo();
  const pushSubs = createPushSubsRepo();

  registerFeedRoutes(app, { db: deps.db, feedRows, metrics });
  registerPrefsRoutes(app, { db: deps.db, prefs, metrics });
  registerPushRoutes(app, {
    db: deps.db,
    pushSubs,
    allowlist: config.pushEndpointAllowlist,
    metrics,
    vapidPublicKey: config.vapidPublicKey,
  });
  registerPlatformRoutes(app, {
    db: deps.db,
    broker: deps.brokerQueryable,
    metrics,
  });

  await ensureNotificationEventing({
    service: deps.notificationQueryable,
    broker: deps.brokerQueryable,
  });

  // Outbound service-JWT minter + reminder engine wiring (ticket 20).
  const mintToken = createServiceTokenMinter(config.servicePrivateKey);
  const identityBaseUrl = new URL(config.identityJwksUrl).origin;
  const scheduleDose = createScheduleDoseClient({
    baseUrl: config.scheduleDoseBaseUrl,
    mintToken,
    fetchImpl: deps.fetchImpl,
  });
  const care = createCareClient({
    baseUrl: config.careBaseUrl,
    mintToken,
    fetchImpl: deps.fetchImpl,
  });
  const identity = createIdentityClient({
    baseUrl: identityBaseUrl,
    mintToken,
    fetchImpl: deps.fetchImpl,
    ttlMs: config.directoryCacheTtlMs,
  });
  const medicine = createMedicineClient({
    baseUrl: config.medicineBaseUrl,
    mintToken,
    fetchImpl: deps.fetchImpl,
  });
  const pushProvider = createPushProviderClient({
    vapid: {
      publicKey: config.vapidPublicKey,
      privateKey: config.vapidPrivateKey,
      subject: config.vapidSubject,
    },
    allowlist: config.pushEndpointAllowlist,
  });
  const email = createEmailProviderClient({
    apiKey: config.resendApiKey,
    from: config.emailFrom,
    metrics,
    onError: (msg, meta) => {
      if (config.sentryDsn) {
        Sentry.captureMessage(msg, { level: "warning", extra: meta });
      }
    },
  });
  const pushSubsDeps = {
    db: deps.db,
    pushSubs,
    allowlist: config.pushEndpointAllowlist,
    metrics,
  };
  const ledgerDeps = {
    db: deps.db,
    ledger: createLedgerRepo(),
    dedup: createDedupRepo(),
  };
  const feedDeps = { db: deps.db, feedRows, metrics };
  const prefsDeps = { db: deps.db, prefs, metrics };
  const engine = createReminderEngine({
    scheduleDose,
    care,
    identity,
    medicine,
    pushSubs: pushSubsDeps,
    ledger: ledgerDeps,
    push: {
      buildReminderPayload,
      sendPush: (sub, payload, opts) =>
        pushProvider.sendPush(sub, payload, opts),
      optionsFor: sendOptionsFor,
    },
    email,
    metrics,
    logger: {
      warn: (m, meta) => app.log.warn({ meta }, m),
      error: (m, meta) => app.log.error({ meta }, m),
    },
  });
  let tickRunning = false;
  const reminderTickRunOnce = async (now = new Date()) => {
    if (tickRunning) {
      return {
        polled: 0,
        doses: 0,
        pushesSent: 0,
        pushesPruned: 0,
        emailsSent: 0,
        skipped: 0,
        errors: 0,
      };
    }
    tickRunning = true;
    try {
      return await engine.runReminderTick(now);
    } finally {
      tickRunning = false;
    }
  };

  const workerLogger = {
    error: (m: string, meta?: Record<string, unknown>) =>
      app.log.error({ meta }, m),
  };
  const consumerDeps: ConsumerDeps = {
    db: deps.db,
    metrics,
    logger: {
      warn: (m: string, meta?: Record<string, unknown>) =>
        app.log.warn({ meta }, m),
      error: (m: string, meta?: Record<string, unknown>) =>
        app.log.error({ meta }, m),
    },
    feed: feedDeps,
    prefs: prefsDeps,
    pushSubs: pushSubsDeps,
    ledger: ledgerDeps,
    care,
    identity,
    medicine,
    push: {
      sendPush: (sub, payload, opts) =>
        pushProvider.sendPush(sub, payload, opts),
    },
    email,
  };
  const consumer = deps.startWorkers
    ? await startNotificationConsumer({
        service: deps.notificationQueryable,
        broker: deps.brokerQueryable,
        brokerDsn: deps.brokerDsn,
        dispatch: (event) => dispatchEvent(consumerDeps, event),
        logger: workerLogger,
      })
    : undefined;

  const jobs = registerJobs({
    start: deps.startWorkers !== false,
    metrics,
    onError: (msg, meta) => {
      if (config.sentryDsn) {
        Sentry.captureMessage(msg, { level: "error", extra: meta });
      }
    },
    logger: {
      warn: (m, meta) => app.log.warn({ meta }, m),
    },
    runners: {
      "reminder-email-tick": (now) => reminderTickRunOnce(now),
      "feed-retention": (now) =>
        runFeedRetention({ feed: feedDeps, ledger: ledgerDeps }, now),
      "push-orphan-purge": () =>
        runPushOrphanPurge({
          pushSubs: pushSubsDeps,
          resolveUser: (userId) => identity.getUser(userId),
          metrics,
          logger: {
            warn: (m, meta) => app.log.warn({ meta }, m),
          },
        }),
      "broker-watchdog": (now) =>
        runBrokerWatchdog(
          {
            broker: deps.brokerQueryable,
            metrics,
            onAlert: (msg, meta) => {
              if (config.sentryDsn) {
                Sentry.captureMessage(msg, { level: "warning", extra: meta });
              }
            },
            logger: {
              warn: (m, meta) => app.log.warn({ meta }, m),
            },
          },
          now,
        ),
    },
  });

  return {
    app,
    db: deps.db,
    metrics,
    consumer,
    jobs,
    jobRunOnce: (job, now) => jobs.runOnce(job, now),
    reminderTickRunOnce,
    identityDirectory: identity,
    close: async () => {
      jobs.stop();
      if (consumer) await consumer.stop();
      await app.close();
    },
  };
}
