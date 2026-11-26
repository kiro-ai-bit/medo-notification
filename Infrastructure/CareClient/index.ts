import { z } from "zod";
import { uuidSchema } from "@kiro-ai-bit/contracts";
import { getJson, type JsonClientConfig } from "../Clients/http.js";

const linksResponseSchema = z.strictObject({
  links: z.array(
    z.strictObject({ linkId: uuidSchema, caregiverId: uuidSchema }),
  ),
});

export interface CareLinkRef {
  linkId: string;
  caregiverId: string;
}

export interface CareClientConfig extends JsonClientConfig {
  baseUrl: string;
  mintToken: (aud: string) => Promise<string>;
}

// GET /v1/care/patients/{id}/links — uncached, active links only.
export function createCareClient(cfg: CareClientConfig) {
  return {
    async listActiveLinks(patientId: string): Promise<CareLinkRef[]> {
      const token = await cfg.mintToken("medo-care");
      const res = await getJson(cfg, {
        url: `${cfg.baseUrl}/v1/care/patients/${patientId}/links`,
        token,
        parse: (d) => linksResponseSchema.parse(d),
        label: "care patients links",
      });
      return res.links;
    },
  };
}
