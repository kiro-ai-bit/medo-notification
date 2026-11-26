import { DUE_WINDOWS } from "@infrastructure/Persistence/schema/index.js";
import type { DueWindow } from "@infrastructure/Persistence/schema/index.js";
import type { DueDoseDto } from "@kiro-ai-bit/contracts";
import type { MedicineDisplayDto } from "@infrastructure/MedicineClient/index.js";
import type { DirectoryUser } from "@infrastructure/IdentityClient/index.js";
import type { CareLinkRef } from "@infrastructure/CareClient/index.js";
import type { PushSubscriptionRow } from "@infrastructure/Persistence/schema/index.js";
import type { PushSubscriptionDeps } from "@core/PushSubscription/pushSubscription.js";
import type { LedgerDeps } from "@core/DeliveryLedger/ledger.js";
import {
  hasReminderSend,
  recordReminderSend,
} from "@core/DeliveryLedger/ledger.js";
import { deleteById, listActiveForUser } from "@core/PushSubscription/pushSubscription.js";
import { DependencyError } from "@core/errors.js";
import { PeerUnavailableError } from "@infrastructure/Clients/http.js";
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

export interface ReminderEngineDeps {
  scheduleDose: ScheduleDoseClientLike;
  care: CareClientLike;
  identity: IdentityClientLike;
  medicine: MedicineClientLike;
  pushSubs: PushSubscriptionDeps;
  ledger: LedgerDeps;
  push: PushProviderLike;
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

export class RecipientResolutionError extends Error {}

interface Recipient {
  userId: string;
  role: "patient" | "caregiver";
  email: string | null;
  subscriptions: PushSubscriptionRow[];
}

interface RecipientSet {
  patient: Recipient | null;
  caregivers: Recipient[];
}

const CAREGIVER_PUSH_WINDOWS: ReadonlySet<DueWindow> = new Set([
  "late",
  "hourly",
  "missed-lock",
]);

async function resolveMember(
  deps: ReminderEngineDeps,
  userId: string,
  role: "patient" | "caregiver",
): Promise<Recipient> {
  let email: string | null = null;
  try {
    const u = await deps.identity.getUser(userId);
    email = u.email ?? null;
  } catch (e) {
    // directory failure → email-unresolvable; push still proceeds (§8.2)
    if (!(e instanceof DependencyError) && !(e instanceof PeerUnavailableError)) {
      throw e;
    }
  }
  let subscriptions: PushSubscriptionRow[];
  try {
    subscriptions = await listActiveForUser(deps.pushSubs, userId);
  } catch (e) {
    throw new RecipientResolutionError(
      e instanceof Error ? e.message : "subscriptions unavailable",
    );
  }
  return { userId, role, email, subscriptions };
}

async function resolveRecipients(
  deps: ReminderEngineDeps,
  patientId: string,
): Promise<RecipientSet> {
  let links: CareLinkRef[];
  try {
    links = await deps.care.listActiveLinks(patientId);
  } catch (e) {
    throw new RecipientResolutionError(
      e instanceof Error ? e.message : "care links unavailable",
    );
  }
  const patient = await resolveMember(deps, patientId, "patient");
  const caregivers: Recipient[] = [];
  for (const l of links) {
    caregivers.push(await resolveMember(deps, l.caregiverId, "caregiver"));
  }
  return { patient, caregivers };
}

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

// reminder-email-tick orchestration (§8.1). Email fallback eval is added by
// ticket 21 (email provider client does not exist yet).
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
            const recipients = await resolveRecipients(
              deps,
              d.patientId,
            );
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
          } catch (e) {
            if (
              e instanceof RecipientResolutionError ||
              e instanceof DependencyError ||
              e instanceof PeerUnavailableError
            ) {
              report.skipped += 1;
              deps.logger?.warn("dose skipped — recipient/medicine resolution failed", {
                doseId: d.doseId,
                window: windowClass,
                error: e instanceof Error ? e.message : "unknown",
              });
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
