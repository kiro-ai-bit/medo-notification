import cron, { type ScheduledTask } from "node-cron";
import type { Metrics } from "@core/metrics.js";

// LLD §10 — four named node-cron jobs, verbatim cadences, LD-NOT-19
// isRunning reentrancy guard per job, stateless ticks.
export const JOB_NAMES = [
  "reminder-email-tick",
  "feed-retention",
  "push-orphan-purge",
  "broker-watchdog",
] as const;
export type JobName = (typeof JOB_NAMES)[number];

export type JobRunners = Record<JobName, (now: Date) => Promise<unknown>>;

export interface JobsHandle {
  tasks: ScheduledTask[];
  runOnce: (job: JobName, now?: Date) => Promise<unknown>;
  stop: () => void;
}

const SCHEDULES: Record<JobName, string> = {
  "reminder-email-tick": "* * * * *",
  "feed-retention": "0 4 * * *",
  "push-orphan-purge": "30 4 * * 0",
  "broker-watchdog": "0 5 * * *",
};

export function registerJobs(deps: {
  runners: JobRunners;
  metrics?: Metrics;
  logger?: { warn: (m: string, meta?: Record<string, unknown>) => void };
  onError?: (msg: string, meta: Record<string, unknown>) => void;
  start?: boolean;
}): JobsHandle {
  const running = new Set<JobName>();

  async function runOnce(job: JobName, now = new Date()): Promise<unknown> {
    if (running.has(job)) {
      deps.logger?.warn("job overlap skipped", { job });
      deps.metrics?.incr("medo_notification_job_runs_total", {
        job,
        result: "skipped",
      });
      return undefined;
    }
    running.add(job);
    try {
      const result = await deps.runners[job](now);
      deps.metrics?.incr("medo_notification_job_runs_total", {
        job,
        result: "ok",
      });
      return result;
    } catch (e) {
      deps.metrics?.incr("medo_notification_job_runs_total", {
        job,
        result: "error",
      });
      deps.onError?.("scheduled job failed", {
        job,
        error: e instanceof Error ? e.message : "unknown",
      });
      throw e;
    } finally {
      running.delete(job);
    }
  }

  const tasks =
    deps.start === false
      ? []
      : JOB_NAMES.map((job) =>
          cron.schedule(SCHEDULES[job], () => {
            runOnce(job).catch((e) =>
              deps.logger?.warn("job tick failed", {
                job,
                error: e instanceof Error ? e.message : "unknown",
              }),
            );
          }),
        );

  return {
    tasks,
    runOnce,
    stop: () => tasks.forEach((t) => t.stop()),
  };
}
