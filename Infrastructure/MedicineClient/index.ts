import { PatientMedicineDetailDtoSchema } from "@kiro-ai-bit/contracts";
import { getJson, type JsonClientConfig } from "../Clients/http.js";

export interface MedicineDisplayDto {
  medicineId: string;
  displayName: string;
  dosage: string;
}

export interface MedicineClientConfig extends JsonClientConfig {
  baseUrl: string;
  mintToken: (aud: string) => Promise<string>;
  ttlMs?: number;
}

interface CacheEntry {
  dto: MedicineDisplayDto;
  expiresAt: number;
}

// GET /v1/medicines/{id} → {medicineId, displayName, dosage} projection.
// 15-min TTL cache (LD-NOT-21); upstream failure with expired entry →
// DependencyError → dose's sends skipped (never nameless payload).
export function createMedicineClient(cfg: MedicineClientConfig) {
  const ttlMs = cfg.ttlMs ?? 15 * 60_000;
  const cache = new Map<string, CacheEntry>();
  return {
    async getMedicineDisplay(medicineId: string): Promise<MedicineDisplayDto> {
      const hit = cache.get(medicineId);
      if (hit && hit.expiresAt > Date.now()) return hit.dto;
      const token = await cfg.mintToken("medo-medicine");
      const detail = await getJson(cfg, {
        url: `${cfg.baseUrl}/v1/medicines/${medicineId}`,
        token,
        parse: (d) => PatientMedicineDetailDtoSchema.parse(d),
        label: "medicine /v1/medicines",
      });
      const dto: MedicineDisplayDto = {
        medicineId: detail.id,
        displayName: detail.catalog.brandName,
        dosage: detail.dosage,
      };
      cache.set(medicineId, { dto, expiresAt: Date.now() + ttlMs });
      return dto;
    },
  };
}
