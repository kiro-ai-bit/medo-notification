import webpush from "web-push";
import { isPushEndpointHostAllowed } from "@kiro-ai-bit/contracts";
import type { DueDoseDto } from "@kiro-ai-bit/contracts";
import type { DueWindow } from "@infrastructure/Persistence/schema/index.js";
import type { PushSubscriptionRow } from "@infrastructure/Persistence/schema/index.js";
import type { MedicineDisplayDto } from "../MedicineClient/index.js";

export interface PushPayload {
  title: string;
  body: string;
  tag: string;
  data: { doseId?: string; url: string };
}

export interface PushSendOptions {
  ttl: number;
  urgency: "high" | "normal";
  topic: string;
}

export type PushSendResult =
  | { status: "ok" }
  | { status: "prune" }
  | { status: "retryExhausted" }
  | { status: "error" };

export type PushSubscriptionLike = Pick<
  PushSubscriptionRow,
  "userId" | "endpoint" | "p256dh" | "auth"
>;

export type SendNotificationFn = (
  sub: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
  options: {
    TTL: number;
    urgency?: "high" | "normal" | "low" | "very-low";
    topic?: string;
  },
) => Promise<unknown>;

const MAX_PAYLOAD_BYTES = 4096;
const MAX_ATTEMPTS = 3;
const RETRY_BUDGET_MS = 30_000;

const WINDOW_OPTS: Record<
  DueWindow,
  { ttl: number; urgency: "high" | "normal"; suffix: string }
> = {
  early: { ttl: 1800, urgency: "high", suffix: "early" },
  "on-time": { ttl: 3600, urgency: "high", suffix: "on-time" },
  late: { ttl: 3600, urgency: "high", suffix: "late" },
  hourly: { ttl: 1800, urgency: "normal", suffix: "hourly" },
  "missed-lock": { ttl: 86400, urgency: "high", suffix: "missed" },
};

export function sendOptionsFor(
  doseId: string,
  windowClass: DueWindow,
): PushSendOptions {
  const o = WINDOW_OPTS[windowClass];
  return {
    ttl: o.ttl,
    urgency: o.urgency,
    topic: `dose-${doseId}-${o.suffix}`,
  };
}

const WINDOW_LABEL: Record<DueWindow, string> = {
  early: "early reminder",
  "on-time": "time for your dose",
  late: "dose still pending",
  hourly: "hourly reminder",
  "missed-lock": "missed dose",
};

// LD-NOT-18 — data.url = '/today?dose={doseId}' SPA route for SW click nav.
export function buildReminderPayload(
  dose: DueDoseDto,
  medicine: MedicineDisplayDto,
  windowClass: DueWindow,
): PushPayload {
  return {
    title: `Take ${medicine.displayName} ${medicine.dosage}`,
    body: `Scheduled ${dose.doseTime} — ${WINDOW_LABEL[windowClass]}`,
    tag: `medo-dose-${dose.doseId}`,
    data: { doseId: dose.doseId, url: `/today?dose=${dose.doseId}` },
  };
}

function isPruneStatus(err: unknown): boolean {
  const e = err as { statusCode?: number; body?: string };
  if (e?.statusCode === 404 || e?.statusCode === 410) return true;
  return e?.statusCode === 403 && /VapidPkHashMismatch/.test(e?.body ?? "");
}

function isRetryable(err: unknown): boolean {
  const e = err as { statusCode?: number };
  return e?.statusCode === 429 || (e?.statusCode ?? 0) >= 500;
}

function retryAfterMs(err: unknown): number {
  const e = err as { headers?: Record<string, string> };
  const v = e?.headers?.["retry-after"] ?? e?.headers?.["Retry-After"];
  const sec = v ? Number(v) : NaN;
  return Number.isFinite(sec) ? Math.min(sec * 1000, RETRY_BUDGET_MS) : 1000;
}

export interface PushProviderConfig {
  vapid: { publicKey: string; privateKey: string; subject: string };
  allowlist: readonly string[];
  sendNotification?: SendNotificationFn;
  sleep?: (ms: number) => Promise<void>;
}

export function createPushProviderClient(cfg: PushProviderConfig) {
  const sleep =
    cfg.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  let sender: SendNotificationFn | null = null;
  const defaultSender: SendNotificationFn = async (sub, payload, options) => {
    webpush.setVapidDetails(
      cfg.vapid.subject,
      cfg.vapid.publicKey,
      cfg.vapid.privateKey,
    );
    return webpush.sendNotification(sub, payload, options);
  };

  return {
    async sendPush(
      sub: PushSubscriptionLike,
      payload: PushPayload,
      opts: PushSendOptions,
    ): Promise<PushSendResult> {
      // SSRF double guard (HD-NTF-05): re-validate endpoint host at send time.
      let host: string;
      try {
        const url = new URL(sub.endpoint);
        if (
          url.protocol !== "https:" ||
          (url.port !== "" && url.port !== "443") ||
          url.username !== "" ||
          url.password !== ""
        ) {
          return { status: "error" };
        }
        host = url.hostname;
      } catch {
        return { status: "error" };
      }
      if (!isPushEndpointHostAllowed(host, cfg.allowlist)) {
        return { status: "error" };
      }
      const body = JSON.stringify(payload);
      if (Buffer.byteLength(body, "utf8") > MAX_PAYLOAD_BYTES) {
        return { status: "error" };
      }
      sender ??= cfg.sendNotification ?? defaultSender;
      const start = Date.now();
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        try {
          await sender(
            {
              endpoint: sub.endpoint,
              keys: { p256dh: sub.p256dh, auth: sub.auth },
            },
            body,
            { TTL: opts.ttl, urgency: opts.urgency, topic: opts.topic },
          );
          return { status: "ok" };
        } catch (err) {
          if (isPruneStatus(err)) return { status: "prune" };
          if (!isRetryable(err) || attempt === MAX_ATTEMPTS) {
            return isRetryable(err)
              ? { status: "retryExhausted" }
              : { status: "error" };
          }
          const wait = retryAfterMs(err);
          if (Date.now() - start + wait > RETRY_BUDGET_MS) {
            return { status: "retryExhausted" };
          }
          await sleep(wait);
        }
      }
      return { status: "retryExhausted" };
    },
  };
}
