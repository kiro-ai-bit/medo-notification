import {
  DueDosesResponseSchema,
  type DueDoseDto,
} from "@kiro-ai-bit/contracts";
import type { DueWindow } from "@infrastructure/Persistence/schema/index.js";
import { getJson, type JsonClientConfig } from "../Clients/http.js";

export interface ScheduleDoseClientConfig extends JsonClientConfig {
  baseUrl: string;
  mintToken: (aud: string) => Promise<string>;
}

// GET /v1/doses/due?window= — uncached by design; failure → DependencyError → tick abort.
export function createScheduleDoseClient(cfg: ScheduleDoseClientConfig) {
  return {
    async listDueDoses(window: DueWindow): Promise<DueDoseDto[]> {
      const token = await cfg.mintToken("medo-schedule-dose");
      const res = await getJson(cfg, {
        url: `${cfg.baseUrl}/v1/doses/due?window=${encodeURIComponent(window)}`,
        token,
        parse: (d) => DueDosesResponseSchema.parse(d),
        label: "schedule-dose /v1/doses/due",
      });
      return res.doses;
    },
  };
}
