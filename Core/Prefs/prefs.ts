import type { NotificationPrefsDto } from "@kiro-ai-bit/contracts";
import type { PrefsRepo } from "@infrastructure/Persistence/repositories.js";
import type { Db, DbTx } from "@infrastructure/Persistence/db.js";
import type { Metrics } from "../metrics.js";

export type PrefCategory = "refillAlerts" | "careLinkNotifications";

export interface PrefsDeps {
  db: Db | DbTx;
  prefs: PrefsRepo;
  metrics?: Metrics;
}

export interface PutPrefsCommand {
  refillAlerts?: boolean;
  careLinkNotifications?: boolean;
}

const DEFAULTS: NotificationPrefsDto = {
  refillAlerts: true,
  careLinkNotifications: true,
};

function toDto(row: {
  refillAlerts: boolean;
  careLinkNotifications: boolean;
}): NotificationPrefsDto {
  return {
    refillAlerts: row.refillAlerts,
    careLinkNotifications: row.careLinkNotifications,
  };
}

// LD-NOT-06 — absent row = both ON (lazy default, no write).
export async function getPrefs(
  deps: PrefsDeps,
  userId: string,
): Promise<NotificationPrefsDto> {
  const row = await deps.prefs.findByUserId(deps.db, userId);
  return row ? toDto(row) : { ...DEFAULTS };
}

export async function putPrefs(
  deps: PrefsDeps,
  userId: string,
  cmd: PutPrefsCommand,
): Promise<NotificationPrefsDto> {
  const row = await deps.prefs.upsert(deps.db, {
    userId,
    refillAlerts: cmd.refillAlerts,
    careLinkNotifications: cmd.careLinkNotifications,
  });
  deps.metrics?.incr("medo_notification_prefs_updates_total");
  return toDto(row);
}

// Send-time evaluation — latest committed value wins (FR-NTF-006b).
export async function evaluateAtSend(
  deps: PrefsDeps,
  userId: string,
  category: PrefCategory,
): Promise<boolean> {
  const row = await deps.prefs.findByUserId(deps.db, userId);
  if (!row) return DEFAULTS[category];
  return category === "refillAlerts"
    ? row.refillAlerts
    : row.careLinkNotifications;
}
