import { DUE_WINDOWS } from "@infrastructure/Persistence/schema/index.js";
import type { DueWindow } from "@infrastructure/Persistence/schema/index.js";
import type { DueDoseDto } from "@kiro-ai-bit/contracts";
import type { MedicineDisplayDto } from "@infrastructure/MedicineClient/index.js";
import type { DirectoryUser } from "@infrastructure/IdentityClient/index.js";
import type { CareLinkRef } from "@infrastructure/CareClient/index.js";
import type { PushSubscriptionDeps } from "@core/PushSubscription/pushSubscription.js";
import type { LedgerDeps } from "@core/DeliveryLedger/ledger.js";
import {
  hasReminderSend,
  recordReminderSend,
  nextEmailSeq,
  hasEmailSend,
  recordEmailSend,
} from "@core/DeliveryLedger/ledger.js";
import { deleteById } from "@core/PushSubscription/pushSubscription.js";
import { DependencyError } from "@core/errors.js";
import { PeerUnavailableError } from "@infrastructure/Clients/http.js";
import {
  resolveRecipientSet,
  RecipientResolutionError,
  type Recipient,
  type RecipientSet,
} from "@application/Shared/recipients.js";
import {
  doseFallbackT1Email,
  doseFallbackT2Email,
} from "@infrastructure/EmailProviderClient/templates.js";
import type { EmailSender } from "@infrastructure/EmailProviderClient/index.js";
import {
  buildReminderPayload,
  type PushPayload,
  type PushSendOptions,
  type PushSendResult,
  type PushSubscriptionLike,
} from "@infrastructure/PushProviderClient/index.js";
import type { Metrics } from "@core/metrics.js";

export interface ScheduleDoseClientLike {
  listDueDoses(window: DueWindow): Promise<DueDoseDto[]>;
}
export interface CareClientLike {
  listActiveLinks(patientId: string): Promise<CareLinkRef[]>;
}
export interface IdentityClientLike {
  getUser(userId: string): Promise<DirectoryUser>;
}
export interface MedicineClientLike {
  getMedicineDisplay(medicineId: string): Promise<MedicineDisplayDto>;
}
export interface PushProviderLike {
  buildReminderPayload: typeof buildReminderPayload;
  sendPush: (
    sub: PushSubscriptionLike,
    payload: PushPayload,
    opts: PushSendOptions,
  ) => Promise<PushSendResult>;
  optionsFor: (doseId: string, windowClass: DueWindow) => PushSendOptions;
}

export type EmailProviderLike = EmailSender;

export interface ReminderEngineDeps {
  scheduleDose: ScheduleDoseClientLike;
  care: CareClientLike;
  identity: IdentityClientLike;
  medicine: MedicineClientLike;
  pushSubs: PushSubscriptionDeps;
  ledger: LedgerDeps;
  push: PushProviderLike;
  email: EmailProviderLike;
  metrics?: Metrics;
  logger?: {
    warn: (msg: string, meta?: Record<string, unknown>) => void;
    error: (msg: string, meta?: Record<string, unknown>) => void;
    info?: (msg: string, meta?: Record<string, unknown>) => void;
  };
}

export interface TickReport {
  polled: number;
  doses: number;
  pushesSent: number;
  pushesPruned: number;
  emailsSent: number;
  skipped: number;
  errors: number;
}

export { RecipientResolutionError };

const CAREGIVER_PUSH_WINDOWS: ReadonlySet<DueWindow> = new Set([
  "late",
  "hourly",
  "missed-lock",
]);

async function fanOutPush(
  deps: ReminderEngineDeps,
  dose: DueDoseDto,
  recipients: RecipientSet,
  windowClass: DueWindow,
  medicine: MedicineDisplayDto,
  now: Date,
  report: TickReport,
): Promise<void> {
  const payload = deps.push.buildReminderPayload(dose, medicine, windowClass);
  const opts = deps.push.optionsFor(dose.doseId, windowClass);
  const targets: Recipient[] = [];
  if (recipients.patient) targets.push(recipients.patient);
  if (CAREGIVER_PUSH_WINDOWS.has(windowClass)) {
    targets.push(...recipients.caregivers);
  }
  for (const recipient of targets) {
    if (recipient.subscriptions.length === 0) continue;
    for (const sub of recipient.subscriptions) {
      const key = {
        doseId: dose.doseId,
        windowClass,
        recipientUserId: recipient.userId,
        channel: "push" as const,
      };
      if (await hasReminderSend(deps.ledger, key)) continue;
      const result = await deps.push.sendPush(sub, payload, opts);
      if (result.status === "ok") {
        await recordReminderSend(deps.ledger, key, now);
        report.pushesSent += 1;
        deps.metrics?.incr("medo_notification_push_sends_total", {
          result: "ok",
        });
      } else if (result.status === "prune") {
        await deleteById(deps.pushSubs, sub.id);
        report.pushesPruned += 1;
        deps.metrics?.incr("medo_notification_push_sends_total", {
          result: "pruned",
        });
      } else {
        report.errors += 1;
        deps.metrics?.incr("medo_notification_push_sends_total", {
          result: result.status === "retryExhausted" ? "dropped" : "error",
        });
        deps.logger?.warn("push send did not complete", {
          doseId: dose.doseId,
          userId: recipient.userId,
          result: result.status,
        });
      }
    }
  }
}

// §8.5 — email fallback: late→seq1, missed-lock→seq2; patient + ALL
// caregivers (non-mutable, no pref check); max 2/dose ledger-enforced.
async function evaluateEmailFallback(
  deps: ReminderEngineDeps,
  dose: DueDoseDto,
  recipients: RecipientSet,
  windowClass: DueWindow,
  medicine: MedicineDisplayDto,
  now: Date,
  report: TickReport,
): Promise<void> {
  const emailSeq =
    windowClass === "late" ? 1 : windowClass === "missed-lock" ? 2 : null;
  if (emailSeq === null) return;
  const targets: Recipient[] = [];
  if (recipients.patient) targets.push(recipients.patient);
  targets.push(...recipients.caregivers);
  const date = dose.localDate;
  for (const r of targets) {
    if (!r.email) continue;
    if ((await nextEmailSeq(deps.ledger, dose.doseId, r.userId)) >= emailSeq) {
      continue;
    }
    const key = {
      doseId: dose.doseId,
      emailSeq: emailSeq as 1 | 2,
      recipientUserId: r.userId,
      channel: "email" as const,
    };
    if (await hasEmailSend(deps.ledger, key)) continue;
    const rendered =
      emailSeq === 1
        ? doseFallbackT1Email({
            displayName: r.displayName,
            medicineName: medicine.displayName,
            doseTime: dose.doseTime,
            date,
          })
        : doseFallbackT2Email({
            displayName: r.displayName,
            medicineName: medicine.displayName,
            date,
          });
    const result = await deps.email.sendEmail({
      to: r.email,
      kind: emailSeq === 1 ? "fallback1" : "fallback2",
      ...rendered,
    });
    if (result.sent) {
      await recordEmailSend(deps.ledger, key, now);
      report.emailsSent += 1;
    } else {
      report.errors += 1;
      deps.logger?.warn("fallback email send failed — fail-open", {
        doseId: dose.doseId,
        userId: r.userId,
        error: result.error,
      });
    }
  }
}

// reminder-email-tick orchestration (§8.1) + email fallback (§8.5).
export function createReminderEngine(deps: ReminderEngineDeps) {
  return {
    async runReminderTick(now: Date): Promise<TickReport> {
      const report: TickReport = {
        polled: 0,
        doses: 0,
        pushesSent: 0,
        pushesPruned: 0,
        emailsSent: 0,
        skipped: 0,
        errors: 0,
      };
      for (const windowClass of DUE_WINDOWS) {
        const t0 = Date.now();
        let doses: DueDoseDto[];
        try {
          doses = await deps.scheduleDose.listDueDoses(windowClass);
        } catch (e) {
          report.errors += 1;
          deps.metrics?.incr("medo_notification_doses_due_polls_total", {
            window: windowClass,
            result: "error",
          });
          deps.logger?.error("doses/due poll failed — aborting tick", {
            window: windowClass,
            error: e instanceof Error ? e.message : "unknown",
          });
          return report;
        }
        report.polled += 1;
        deps.metrics?.incr("medo_notification_doses_due_polls_total", {
          window: windowClass,
          result: "ok",
        });
        deps.metrics?.incr(
          "medo_notification_poll_latency_ms",
          { window: windowClass },
          Date.now() - t0,
        );
        for (const d of doses) {
          report.doses += 1;
          // marked/skipped doses never remind (§15: marked-dose zero sends)
          if (d.outcome !== "unmarked" || d.skippedByUser) {
            report.skipped += 1;
            continue;
          }
          try {
            const recipients = await resolveRecipientSet(deps, d.patientId);
            const medicine = await deps.medicine.getMedicineDisplay(
              d.medicineId,
            );
            await fanOutPush(
              deps,
              d,
              recipients,
              windowClass,
              medicine,
              now,
              report,
            );
            await evaluateEmailFallback(
              deps,
              d,
              recipients,
              windowClass,
              medicine,
              now,
              report,
            );
          } catch (e) {
            if (
              e instanceof RecipientResolutionError ||
              e instanceof DependencyError ||
              e instanceof PeerUnavailableError
            ) {
              report.skipped += 1;
              deps.logger?.warn(
                "dose skipped — recipient/medicine resolution failed",
                {
                  doseId: d.doseId,
                  window: windowClass,
                  error: e instanceof Error ? e.message : "unknown",
                },
              );
            } else {
              throw e;
            }
          }
        }
      }
      return report;
    },
  };
}
