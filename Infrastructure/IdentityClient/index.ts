import { z } from "zod";
import { roleSchema, uuidSchema } from "@kiro-ai-bit/contracts";
import { getJson, type JsonClientConfig } from "../Clients/http.js";

const directoryUserSchema = z.strictObject({
  id: uuidSchema,
  displayName: z.string(),
  role: roleSchema,
  email: z.string().optional(),
});

export type DirectoryUser = z.infer<typeof directoryUserSchema>;

export interface IdentityClientConfig extends JsonClientConfig {
  baseUrl: string;
  mintToken: (aud: string) => Promise<string>;
  ttlMs?: number;
}

interface CacheEntry {
  user: DirectoryUser;
  expiresAt: number;
}

// GET /v1/users/{id} — ≤60s TTL in-memory cache (LD-NOT-15); upstream failure
// with expired entry → DependencyError (no stale-serve).
export function createIdentityClient(cfg: IdentityClientConfig) {
  const ttlMs = cfg.ttlMs ?? 60_000;
  const cache = new Map<string, CacheEntry>();
  return {
    async getUser(userId: string): Promise<DirectoryUser> {
      const hit = cache.get(userId);
      if (hit && hit.expiresAt > Date.now()) return hit.user;
      const token = await cfg.mintToken("medo-identity");
      const user = await getJson(cfg, {
        url: `${cfg.baseUrl}/v1/users/${userId}`,
        token,
        parse: (d) => directoryUserSchema.parse(d),
        label: "identity /v1/users",
      });
      cache.set(userId, { user, expiresAt: Date.now() + ttlMs });
      return user;
    },
    invalidateDirectoryCache(userId: string | null): void {
      if (userId === null) cache.clear();
      else cache.delete(userId);
    },
  };
}
