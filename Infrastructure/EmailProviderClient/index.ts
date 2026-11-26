import { Resend } from "resend";

// LLD §4.15/§8.9 — Resend pipeline. sendEmail NEVER throws: 10s timeout,
// 2 retries exp backoff, then fail-open {sent:false} (FR-NTF-019).

export interface OutboundEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
  // metric label — invite|verify|reset|fallback1|fallback2 (LLD §12)
  kind?: string;
}

export type EmailSendResult = { sent: true } | { sent: false; error: string };

export interface EmailSender {
  sendEmail(msg: OutboundEmail): Promise<EmailSendResult>;
}

export type EmailTransport = (
  msg: OutboundEmail & { from: string },
) => Promise<{ ok: boolean; error?: string }>;

export interface EmailProviderConfig {
  apiKey: string;
  from: string;
  transport?: EmailTransport;
  sleep?: (ms: number) => Promise<void>;
  metrics?: { incr(name: string, labels?: Record<string, string>): void };
  onError?: (msg: string, meta: Record<string, unknown>) => void;
}

const MAX_ATTEMPTS = 3; // 1 try + 2 retries
const TIMEOUT_MS = 10_000;

function defaultTransport(apiKey: string): EmailTransport {
  const resend = new Resend(apiKey);
  return async (msg) => {
    try {
      const res = await resend.emails.send({
        from: msg.from,
        to: msg.to,
        subject: msg.subject,
        html: msg.html,
        text: msg.text,
      });
      if (res.error) return { ok: false, error: res.error.message };
      return { ok: true };
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error ? e.message : "send failed",
      };
    }
  };
}

export function createEmailProviderClient(cfg: EmailProviderConfig) {
  const transport = cfg.transport ?? defaultTransport(cfg.apiKey);
  const sleep =
    cfg.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  return {
    async sendEmail(msg: OutboundEmail): Promise<EmailSendResult> {
      let lastError = "unknown";
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        if (attempt > 0) await sleep(250 * 2 ** (attempt - 1));
        try {
          const res = await Promise.race([
            transport({ ...msg, from: cfg.from }),
            new Promise<{ ok: boolean; error?: string }>((_, rej) =>
              setTimeout(() => rej(new Error("timeout")), TIMEOUT_MS),
            ),
          ]);
          if (res.ok) {
            cfg.metrics?.incr("medo_notification_emails_total", {
              type: msg.kind ?? "unknown",
              result: "sent",
            });
            return { sent: true };
          }
          lastError = res.error ?? "send failed";
        } catch (e) {
          lastError = e instanceof Error ? e.message : "send failed";
        }
      }
      cfg.metrics?.incr("medo_notification_emails_total", {
        type: msg.kind ?? "unknown",
        result: "failed",
      });
      cfg.onError?.("resend send failed — fail-open", {
        to: msg.to,
        kind: msg.kind ?? "unknown",
        error: lastError,
      });
      return { sent: false, error: lastError };
    },
  };
}

export type EmailProvider = ReturnType<typeof createEmailProviderClient>;
