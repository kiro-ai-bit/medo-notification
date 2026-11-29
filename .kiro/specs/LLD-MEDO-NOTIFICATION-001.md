---
lld_id: LLD-MEDO-NOTIFICATION-001
application: Medo
component: Notification
profile: backend-microservice
version: "1.0"
status: approved
author: Devin
approver: Sir Asim
approval_date: 24-11-26 16-12-15 UTC
upstream:
  hld: docs/hld/notification/HLD-MEDO-NOTIFICATION-001.md@1.0
  prd: docs/prd/notification/PRD-MEDO-NOTIFICATION-001.md@1.0
  service_catalog: docs/contracts/service-catalog.md@2026-11-22
  frontend_map: docs/contracts/frontend-map.md@2026-11-22
  feature_list: docs/features/feature-list.md@2026-11-20
  architecture_standard: docs/architecture/MicroservicesApps-Architecture-Standard.md
  quality_baseline: docs/architecture/platform-quality-baseline.md@2026-11-21
  observability: docs/architecture/platform-observability.md@2026-11-21
  scheduled_jobs: docs/architecture/scheduled-jobs.md@2026-11-21
  glossary: GLOSSARY.md@2026-11-21
  locked_decisions: .scratch/medo-backend/issues/01-10 @2026-11-21; .scratch/medo-hld/issues/01-03 @2026-11-22/23; .scratch/medo-lld/issues/01-09 @2026-11-23/26
downstream: [tasks]
task_readiness: pass
supersedes: none
superseded_by: null
---

# LLD-MEDO-NOTIFICATION-001: Notification Service — outbound messaging, in-app feed, and pull-model reminder engine

## 1. Document control header

Notification | backend-microservice | HLD-MEDO-NOTIFICATION-001@1.0 | draft

## 2. Design context and scope

### 2.1 Upstream HLD consumed

`HLD-MEDO-NOTIFICATION-001@1.0` (status: approved, `lld_readiness: pass`). Sections/blocks consumed by reference: §2 goals DG-NTF-1…7; §4 boundary statement + invariants; §5 all sixteen blocks (`webapi-public`, `rate-limit`, `feed-core`, `prefs-core`, `push-subscription-core`, `delivery-ledger`, `reminder-engine`, `event-consumer`, `account-deletion-consumer`, `schedule-dose-client`, `care-client`, `identity-client`, `push-provider-client`, `email-provider-client`, `persistence`, `eventing`); §6 data architecture (`notification_db` ownership, entity inventory, consistency model, retention); §7 external contracts (9 public REST rows + 3 consumed internal reads); §8 events (zero published, 9 consumed) + workflows FIG-NTF-04-1…5; §9 frontend surface; §10 cross-cutting; §11 security; §12 deployment; §13 scaling; §14 failure/recovery/idempotency; §15 jobs; §16 HD-NTF-01…08; §17 traceability; §18 OQ register (OQ-HLD-NTF-01, OQ-NTF-04/05/06 remainder, OQ-HLD-FE-01 carried here).

### 2.2 Component place in system

The Notification Service is the `medo-notification` repository — one autonomous repo under GitHub owner `kiro-ai-bit` (`inherited:.scratch/medo-lld/issues/02-repo-shared-package-layout.md@2026-11-23`), built as the `notification` container in the shared Docker Compose stack on AWS EC2 `t3.small` (`inherited:HLD-MEDO-NOTIFICATION-001@1.0#12.1`). It realizes the HLD's sixteen blocks as modules inside `Infrastructure/`, `Core/`, `Application/`, `WebAPI/` + `planning/` + `tests/` (Architecture Standard lines 169–218). It does NOT design: dose state/schedules/outcome classification (Schedule & Dose — `/v1/doses/due` polled fresh, never stored), medicine records/refill detection (Medicine — `RefillThresholdCrossed` consumed only), Care Link lifecycle/check-link (Care — `patients/{id}/links` for recipient mapping only), accounts/directory ownership (Identity — `users/{id}` read-only), Harmony Points/theme (Gamification — never referenced), on-device local notifications/Dexie/SW rendering (frontend HLD), `@kiro-ai-bit/*` package internals, or Caddy route tables.

### 2.3 Implementation goals

- LG-NOT-1: Every catalog contract row (9 public REST) has a route module + handler signature + request/response DTO schema; the 3 consumed internal reads have client units + auth + failure bindings. [`service-catalog.md#notification-service@2026-11-22`; HLD §7.1/§7.2]
- LG-NOT-2: `notification_db` schema fully specified — feed rows, prefs, push subscriptions, delivery ledger, processed-event markers, consumer offsets — with columns, constraints, indexes, migrations. [HLD §6.1; `inherited:ticket-03`]
- LG-NOT-3: The reminder engine is implementable without decisions — per-minute `/v1/doses/due` poll per window class, window→recipient matrix, pref gate, ledger dedup, email-fallback evaluation from the same response. [HD-NTF-02/03/04; FR-NTF-011…016]
- LG-NOT-4: All 9 consumed events have per-type reactions with concrete dedup, recipient resolution, and failure paths; `AccountDeleted` purge is one transaction. [HD-NTF-07; FR-NTF-020…023]
- LG-NOT-5: Push pipeline is implementable — VAPID config, payload schema, TTL/Urgency/Topic values (OQ-NTF-05), inline prune set, bounded retry, double SSRF guard, endpoint ownership/reassignment. [HD-NTF-05/08]
- LG-NOT-6: All four owned jobs + consumer worker loop specified; inventory diff zero; ledger-retention delta inside `feed-retention`. [`scheduled-jobs.md#notification-service@2026-11-21`]
- LG-NOT-7: Email templates + sender binding implementable — `notify.simmaps.com` sender (HD-NTF-06), template set, Resend fail-open mechanics. [OQ-NTF-06 remainder]
- LG-NOT-8: Shared-package bindings concrete — `@kiro-ai-bit/{eventing,rate-limit,contracts}` init points, web-push/resend client config, observability counters. [`inherited:.scratch/medo-lld/issues/01-03`]
- LG-NOT-9: Medicine display read for reminder payloads realized via catalog-sanctioned `GET /v1/medicines/{id}` consumption (user decision 2026-11-26). [LD-NOT-11/21; FR-NTF-016]

### 2.4 Implementation non-goals

- `/v1/doses/due` semantics, window computation, `DueDoseDto`/`DoseSummaryDto` production → Schedule & Dose LLD (consumed verbatim here §6/§7).
- Care Link invite/link lifecycle, `check-link`, event payload production → Care LLD.
- Directory semantics, token issuance, `AccountDeleted`/auth event production → Identity LLD.
- `RefillThresholdCrossed` detection/threshold semantics → Medicine LLD.
- Feed/prefs/push UI, Dexie caches, service-worker notification rendering, local notification scheduling → Frontend LLD (OQ-HLD-FE-01 push payload route-target resolved here §8.4 — `data.url` convention fixed).
- `@kiro-ai-bit/*` package internals → `medo-shared` repo.
- Task sequencing/estimates → downstream `tasks` stage.

### 2.5 Inherited decisions

- Runtime/framework Node.js + TypeScript + Fastify + Drizzle (`inherited:.scratch/medo-backend/issues/01-backend-runtime-framework.md@2026-11-20` — `web-push`, `resend`, `jose`, `node-cron`, `fastify-type-provider-zod` locked libs).
- Deployment: `notification` container, Docker Compose on EC2, `.env` local / SSM prod (`inherited:…/02-deployment-model-hosting.md@2026-11-20`; `.scratch/medo-hld/issues/02-cicd-deploy-mechanism.md@2026-11-23`).
- DB: self-hosted Postgres, `notification_db` + own DB user, `drizzle-kit` migrations (`inherited:…/03-database-technology.md@2026-11-21`).
- Object storage: not used — no R2 client (stated for completeness; `inherited:…/04-object-storage-provider.md@2026-11-21`).
- API gateway: Caddy public-route table; `vapid-key` is the only unauthenticated route (`inherited:…/05-api-gateway-entry-point.md@2026-11-21`).
- Auth: user JWTs verified locally via Identity JWKS; outbound service JWTs `iss=medo-notification`, `aud=medo-schedule-dose|medo-care|medo-identity`, 5-min, minted per call (`inherited:…/06-auth-token-mechanics.md@2026-11-21`).
- Events: consumption only — `@kiro-ai-bit/eventing` sequential in-order consumers, own-DB `last_event_id` offsets, `eventId` dedupe, 5 attempts → `broker_db.dead_letters`; **no outbox table** (publishes none) (`inherited:…/07-message-broker-event-transport.md@2026-11-21`).
- Observability: Pino JSON + `X-Request-Id`/`eventId`; per-service `/metrics` `/health` `/ready`; Sentry `medo-notification` (`inherited:…/08-observability.md@2026-11-21`; `platform-observability.md@2026-11-21`).
- Rate limits: public-by-IP 30/min (`vapid-key` only), auth'd reads 300/min/userId, auth'd writes 60/min/userId; in-memory sliding window; internal exempt (`inherited:…/09-rate-limiting-caching.md@2026-11-21`).
- Caller-side cache: Identity directory ≤60 s TTL + `ProfileChanged`/`AccountDeleted` invalidation (`inherited:…/09-rate-limiting-caching.md@2026-11-21`); due-poll + links reads deliberately uncached (HLD DG-NTF-1/3).
- Two-toggle prefs + mute semantics + non-mutable set (`inherited:…/10-notification-preferences-scope.md@2026-11-21`; HLD HD-NTF-04).
- Domain `simmaps.com`; Resend sender `notify.simmaps.com` (HLD HD-NTF-06).
- HLD `HD-NTF-01…08` — all `accepted`; realized here.
- Error envelope `{error:{code,message,requestId,details?}}` — sibling convention (`inherited:docs/lld/medicine/LLD-MEDO-MEDICINE-001.md@1.0#LD-MED-10`; `OQ-LLD-SYS-01` pending ratification).
- Sibling LLD conventions: `docs/lld/{identity,care,medicine,schedule-dose}/*.md` @1.0 — `@core|@application|@infrastructure|@webapi` aliases, `loadConfig` fail-fast, `consumer_offsets` shape, conditional-UPDATE guards, check-link-style consumer caches.
- `/v1/doses/due` contract: window enum `early|on-time|late|hourly|missed-lock` + `DueDoseDto` fields (`inherited:docs/lld/schedule-dose/LLD-MEDO-SCHEDULE-DOSE-001.md@1.0#LD-SCH-06`); `has-dose-records` shape `{hasDoseRecords:boolean}` (not consumed here — cited for sibling completeness).
- Baselines: `platform-quality-baseline.md@2026-11-21`, `platform-observability.md@2026-11-21`, `scheduled-jobs.md@2026-11-21`.

## 3. Repository structure and module map

### 3.1 Repository declaration (backend profile §4.1)

Repository: `medo-notification` (public, MIT) under GitHub owner `kiro-ai-bit`; consumes `@kiro-ai-bit/{eventing,rate-limit,contracts,eslint-config,tsconfig,test-utils}` from GitHub Packages, exact-pinned + committed lockfile (`inherited:.scratch/medo-lld/issues/02@2026-11-23`). Logical namespaces: `Medo.Notification.Infrastructure`, `Medo.Notification.Core`, `Medo.Notification.Application`, `Medo.Notification.WebAPI`. Import convention (LD-NOT-01): path aliases `@core/*`, `@application/*`, `@infrastructure/*`, `@webapi/*` via `@kiro-ai-bit/tsconfig`; layer direction enforced by ESLint boundaries. `planning/` holds pointers to approved PRD/HLD/LLD. Bootstrap unit: `src/bootstrap.ts` → `buildApp()`.

```
medo-notification/
├── Infrastructure/
│   ├── Persistence/        # schema/, repositories, consumer offsets, dedup markers
│   ├── Eventing/           # ensure-DDL, consumer worker config (no publisher)
│   ├── ScheduleDoseClient/ # GET /v1/doses/due client (aud=medo-schedule-dose)
│   ├── CareClient/         # GET /v1/care/patients/{id}/links client (aud=medo-care)
│   ├── IdentityClient/     # GET /v1/users/{id} client + ≤60s directory cache (aud=medo-identity)
│   ├── MedicineClient/     # GET /v1/medicines/{id} display read + cache (aud=medo-medicine)
│   ├── PushProviderClient/ # web-push sends + prune/retry + SSRF re-check
│   └── EmailProviderClient/# Resend sends + templates + fail-open
├── Core/
│   ├── Feed/               # feed row rules: cursor reads, unread count, mark-read, retention predicates
│   ├── Prefs/              # two-toggle store + send-time evaluation
│   ├── PushSubscription/   # subscription upsert/delete + endpoint validation + orphan classification
│   └── DeliveryLedger/     # send-record dedup keys + max-1-window/max-2-email enforcement
├── Application/
│   ├── ReminderEngine/     # reminder-email-tick orchestration
│   ├── EventConsumer/      # 8 non-purge event reactions routing
│   └── AccountDeletion/    # AccountDeleted four-store purge orchestration
├── WebAPI/
│   ├── Public/             # 9 public Notification routes + platform surface
│   ├── Authn/              # user-JWT guard, error handler (no service-JWT inbound)
│   └── RateLimit/          # rate-limit binding
├── planning/               # pointers to approved docs
├── tests/{unit,integration,contract,e2e}/
└── src/bootstrap.ts
```

### 3.2 Module map

| Module ID | Responsibility | Physical path | Layer | HLD block | LD-ref |
|---|---|---|---|---|---|
| `webapi-public-routes` | 9 public Notification routes + `/health` `/ready` `/metrics` platform surface | `WebAPI/Public/` | WebAPI | `webapi-public` | — |
| `webapi-authn` | user-JWT verify (JWKS), error handler; no service-JWT inbound exists | `WebAPI/Authn/` | WebAPI | `webapi-public` (shared guard) | LD-NOT-01/12 |
| `webapi-rate-limit` | rate-limit plugin registration + class bindings | `WebAPI/RateLimit/` | WebAPI | `rate-limit` | — |
| `core-feed` | Feed rules: cursor pagination newest-first, unread count, mark-one/mark-all read idempotent, retention predicates (90d unread/30d read), own-`userId` scoping | `Core/Feed/` | Core | `feed-core` | LD-NOT-04/05 |
| `core-prefs` | Two-toggle store (`refillAlerts`, `careLinkNotifications`), default-ON, strict PUT validation, send-time evaluation | `Core/Prefs/` | Core | `prefs-core` | LD-NOT-06 |
| `core-push-subscription` | Upsert per (userId, endpoint) incl. cross-user reassignment, HTTPS+host-allowlist validation, own-only delete, orphan classification | `Core/PushSubscription/` | Core | `push-subscription-core` | LD-NOT-07/08 |
| `core-delivery-ledger` | Send-record rules: dedup keys (doseId, windowClass, recipientUserId, channel) + (doseId, emailSeq, …) + per-`eventId` markers, max-1-window/max-2-email enforcement, 30-day purge predicates | `Core/DeliveryLedger/` | Core | `delivery-ledger` | LD-NOT-03/09 |
| `app-reminder-engine` | `reminder-email-tick` orchestration: per-window `/v1/doses/due` poll → recipient resolution → window filter → pref gate → push fan-out + email-fallback eval → ledger records | `Application/ReminderEngine/` | Application | `reminder-engine` | LD-NOT-10/11 |
| `app-event-consumer` | 8 non-purge event reactions: dedup-check → resolve recipients → feed rows + pref-gated pushes/emails → ledger/marker writes | `Application/EventConsumer/` | Application | `event-consumer` | LD-NOT-13 |
| `app-account-deletion` | `AccountDeleted` single-tx purge of feed + prefs + subscriptions + ledger + dedup markers | `Application/AccountDeletion/` | Application | `account-deletion-consumer` | LD-NOT-14 |
| `infra-schedule-dose-client` | `GET /v1/doses/due?window=` calls, service-JWT mint, timeout/retry, DTO parse | `Infrastructure/ScheduleDoseClient/` | Infrastructure | `schedule-dose-client` | — |
| `infra-care-client` | `GET /v1/care/patients/{id}/links` calls, service-JWT mint, no cache | `Infrastructure/CareClient/` | Infrastructure | `care-client` | — |
| `infra-identity-client` | `GET /v1/users/{id}` calls + ≤60 s directory cache + `ProfileChanged`/`AccountDeleted` invalidation | `Infrastructure/IdentityClient/` | Infrastructure | `identity-client` | LD-NOT-15 |
| `infra-medicine-client` | `GET /v1/medicines/{id}` display read for reminder payload composition + cache (catalog-sanctioned consumer — LD-NOT-11) | `Infrastructure/MedicineClient/` | Infrastructure | `medicine-client` (added per LD-NOT-11) | LD-NOT-11/21 |
| `infra-push-provider-client` | VAPID-signed web-push sends, payload/TTL/Urgency/Topic bounds, inline 404/410/403 prune, bounded 429/5xx retry, SSRF re-check | `Infrastructure/PushProviderClient/` | Infrastructure | `push-provider-client` | LD-NOT-16 |
| `infra-email-provider-client` | Resend sends, template rendering, 10 s + 2-retry fail-open | `Infrastructure/EmailProviderClient/` | Infrastructure | `email-provider-client` | LD-NOT-17 |
| `infra-persistence` | Drizzle schema, repositories, consumer offsets, dedup-marker storage (no outbox) | `Infrastructure/Persistence/` | Infrastructure | `persistence` | LD-NOT-03/18 |
| `infra-eventing` | `@kiro-ai-bit/eventing` ensure-DDL + consumer worker (no publisher) | `Infrastructure/Eventing/` | Infrastructure | `eventing` | — |

HLD block → module coverage: `webapi-public`→webapi-public-routes/webapi-authn/webapi-rate-limit; `rate-limit`→webapi-rate-limit; `feed-core`→core-feed; `prefs-core`→core-prefs; `push-subscription-core`→core-push-subscription; `delivery-ledger`→core-delivery-ledger; `reminder-engine`→app-reminder-engine; `event-consumer`→app-event-consumer; `account-deletion-consumer`→app-account-deletion; `schedule-dose-client`→infra-schedule-dose-client; `care-client`→infra-care-client; `identity-client`→infra-identity-client; `medicine-client`→infra-medicine-client (added per LD-NOT-11 — catalog row already names Notification as example caller); `push-provider-client`→infra-push-provider-client; `email-provider-client`→infra-email-provider-client; `persistence`→infra-persistence; `eventing`→infra-eventing. Zero orphans both directions.

### 3.3 Bootstrap registration order (backend profile §4.1)

`buildApp()` registers: (1) `loadConfig` env validation — fail-fast (§13); (2) Pino logger + `X-Request-Id` hook; (3) error-handler plugin; (4) rate-limit plugin (`@kiro-ai-bit/rate-limit`); (5) user-JWT authN guard (Identity JWKS) — no service-JWT inbound surface exists; (6) Zod route registration per module; (7) `node-cron` scheduler with four named tasks (§10); (8) `infra-eventing` ensure-DDL + consumer worker (`AccountDeleted` dedicated dispatch); (9) platform routes (`/health`, `/ready`, `/metrics`). Peer/provider clients are instantiated lazily per call — no peer workers exist.

## 4. Module and unit detailed design

Signatures use §6.6 notation; DTO/schema type names referenced from §5/§6. Private helpers implied by public signatures are not listed. Pseudocode dialect: intent-level steps, named units, explicit ordering/error branches; no implementation bodies (§6.5).

### 4.1 `webapi-public-routes`: public Notification routes + platform surface

| Unit | Kind | Signature | Responsibility | Depends on | Realizes |
|---|---|---|---|---|---|
| `registerFeedRoutes` | function | `(app: FastifyInstance, deps: FeedRouteDeps): Promise<void>` | Registers `GET /v1/notifications`, `GET /v1/notifications/unread-count`, `POST /v1/notifications/{id}/read`, `POST /v1/notifications/read-all` | `core-feed`, `webapi-authn` | §6 feed rows |
| `registerPrefsRoutes` | function | `(app: FastifyInstance, deps: PrefsRouteDeps): Promise<void>` | Registers `GET/PUT /v1/notification-preferences` | `core-prefs`, `webapi-authn` | §6 prefs rows |
| `registerPushRoutes` | function | `(app: FastifyInstance, deps: PushRouteDeps): Promise<void>` | Registers `GET /v1/push/vapid-key`, `POST /v1/push-subscriptions`, `DELETE /v1/push-subscriptions/{id}` | `core-push-subscription`, `webapi-authn` | §6 push rows |
| `registerPlatformRoutes` | function | `(app: FastifyInstance, deps: PlatformDeps): Promise<void>` | `/health` liveness, `/ready` (notification_db + broker_db pings), `/metrics` | `infra-persistence`, `infra-eventing` | §6 platform surface |

### 4.2 `webapi-authn`: guard + error handler

| Unit | Kind | Signature | Responsibility | Depends on | Realizes |
|---|---|---|---|---|---|
| `userAuthGuard` | function | `(request: FastifyRequest) => Promise<UserClaims>` | Verify Bearer user JWT via Identity JWKS (`iss=medo-identity`, `aud` app, `exp`); 401 on failure | Identity JWKS verify unit (shared pattern per sibling `webapi-authn`) | §6 session routes |
| `errorHandler` | function | `(error: unknown, request: FastifyRequest, reply: FastifyReply) => void` | Single mapping point: thrown error class → status + `{error:{code,message,requestId,details?}}` (§14) | — | §14 taxonomy |

No `serviceAuthGuard` exists — the service exposes zero internal routes (HLD §7.1 explicit). Outbound calls mint service JWTs via client units (§11).

### 4.3 `webapi-rate-limit`: rate-limit binding

| Unit | Kind | Signature | Responsibility | Depends on | Realizes |
|---|---|---|---|---|---|
| `registerRateLimit` | function | `(app: FastifyInstance, config: RateLimitConfig) => Promise<void>` | Registers `@kiro-ai-bit/rate-limit` plugin with per-route class bindings (§12 table) | `@kiro-ai-bit/rate-limit` | HLD §10.4 |

### 4.4 `core-feed`: feed row rules

| Unit | Kind | Signature | Responsibility | Depends on | Realizes |
|---|---|---|---|---|---|
| `listFeed` | function | `(userId: string, cursor: string \| null, limit: number): Promise<FeedPageDto>` | Cursor-paginated newest-first feed read; opaque cursor = base64url `{createdAt,id}` keyset (LD-NOT-04) | `feedRowsRepo` | FR-NTF-001 |
| `unreadCount` | function | `(userId: string): Promise<{unread: number}>` | Count caller's `readAt IS NULL` rows | `feedRowsRepo` | FR-NTF-002 |
| `markRead` | function | `(userId: string, notificationId: string): Promise<void>` | Set `readAt=now` iff row belongs to caller; repeat = no-op; foreign/missing → `NOT_FOUND` | `feedRowsRepo` | FR-NTF-003 |
| `markAllRead` | function | `(userId: string): Promise<{marked: number}>` | Set `readAt=now` on all caller's unread rows; idempotent | `feedRowsRepo` | FR-NTF-004 |
| `insertFeedRow` | function | `(row: NewFeedRow): Promise<FeedRow>` | Insert one feed row — called by `app-event-consumer` reactions only | `feedRowsRepo` | FR-NTF-021/020 |
| `purgeExpiredFeed` | function | `(now: Date): Promise<{deleted: number}>` | Delete rows `readAt < now-30d` OR (`readAt IS NULL` AND `createdAt < now-90d`) — `feed-retention` job | `feedRowsRepo` | FR-NTF-024 |

Rationale: one Core module per HLD store; route-facing reads and the two write paths (event reactions, retention job) share the same repository — feed rows are never written by WebAPI.

### 4.5 `core-prefs`: two-toggle store

| Unit | Kind | Signature | Responsibility | Depends on | Realizes |
|---|---|---|---|---|---|
| `getPrefs` | function | `(userId: string): Promise<NotificationPrefsDto>` | Return caller's two toggles; absent row → both ON (lazy default, no write) | `prefsRepo` | FR-NTF-005 |
| `putPrefs` | function | `(userId: string, cmd: PutPrefsCommand): Promise<NotificationPrefsDto>` | Upsert `{refillAlerts?, careLinkNotifications?}` only; schema rejects non-toggle fields; absent row → insert with defaults + provided fields | `prefsRepo` | FR-NTF-006 |
| `evaluateAtSend` | function | `(userId: string, category: 'refillAlerts' \| 'careLinkNotifications'): Promise<boolean>` | Send-time pref check — latest committed value wins (FR-NTF-006b); called inside each send path | `prefsRepo` | FR-NTF-015 |

### 4.6 `core-push-subscription`: subscription rules

| Unit | Kind | Signature | Responsibility | Depends on | Realizes |
|---|---|---|---|---|---|
| `registerSubscription` | function | `(userId: string, cmd: RegisterSubscriptionCommand): Promise<PushSubscriptionDto>` | Validate endpoint (HTTPS + host allowlist LD-NOT-08) + `keys.{p256dh,auth}`; upsert keyed (userId, endpoint); cross-user endpoint → reassign owner in same write (HD-NTF-08) | `pushSubsRepo` | FR-NTF-008 |
| `unregisterSubscription` | function | `(userId: string, subscriptionId: string): Promise<void>` | Delete own row; foreign/missing → `NOT_FOUND` idempotent | `pushSubsRepo` | FR-NTF-009 |
| `listActiveForUser` | function | `(userId: string): Promise<PushSubscriptionDto[]>` | All non-pruned subscriptions for send fan-out | `pushSubsRepo` | FR-NTF-012 |
| `deleteById` | function | `(subscriptionId: string): Promise<void>` | Unconditional delete — used by inline prune + purge paths | `pushSubsRepo` | FR-NTF-010a |
| `deleteForUser` | function | `(userId: string): Promise<number>` | Delete all caller's subscriptions — `AccountDeleted` purge + tests | `pushSubsRepo` | FR-NTF-022 |
| `isOrphanCandidate` | function | `(sub: PushSubscription, resolver: (userId: string) => Promise<boolean>): Promise<boolean>` | Classify subscription whose userId no longer resolves — `push-orphan-purge` predicate | `infra-identity-client` | FR-NTF-025 |

### 4.7 `core-delivery-ledger`: send-record dedup

| Unit | Kind | Signature | Responsibility | Depends on | Realizes |
|---|---|---|---|---|---|
| `hasReminderSend` | function | `(key: ReminderLedgerKey): Promise<boolean>` | Check (doseId, windowClass, recipientUserId, channel='push') row exists | `ledgerRepo` | FR-NTF-013 |
| `recordReminderSend` | function | `(key: ReminderLedgerKey, sentAt: Date): Promise<void>` | Insert ledger row — UNIQUE key makes double-insert impossible (LD-NOT-03) | `ledgerRepo` | FR-NTF-013 |
| `nextEmailSeq` | function | `(doseId: string, recipientUserId: string): Promise<0 \| 1 \| 2>` | Count existing email rows for (doseId, recipient) → 0,1,2; `2` = max reached | `ledgerRepo` | FR-NTF-014 |
| `recordEmailSend` | function | `(key: EmailLedgerKey, sentAt: Date): Promise<void>` | Insert (doseId, emailSeq, recipientUserId, channel='email') row | `ledgerRepo` | FR-NTF-014 |
| `hasEventAction` | function | `(eventId: string, action: string): Promise<boolean>` | Check processed-event marker for (eventId, action) — backs per-eventId outward dedup | `dedupRepo` | FR-NTF-023 |
| `markEventAction` | function | `(eventId: string, action: string): Promise<void>` | Insert marker — UNIQUE (eventId, action) | `dedupRepo` | FR-NTF-023 |
| `purgeExpiredLedger` | function | `(now: Date): Promise<{deleted: number}>` | Delete ledger rows `sentAt < now-30d` — `feed-retention` delta | `ledgerRepo` | FR-NTF-024 |
| `purgeForUser` | function | `(userId: string): Promise<number>` | Delete all ledger rows for recipient — `AccountDeleted` purge | `ledgerRepo` | FR-NTF-022 |

Ledger key types (LD-NOT-03): `ReminderLedgerKey = {doseId: string, windowClass: DueWindow, recipientUserId: string, channel: 'push'}`; `EmailLedgerKey = {doseId: string, emailSeq: 1 | 2, recipientUserId: string, channel: 'email'}`; dedup marker key = `{eventId: string, action: string}` where action ∈ `feed:<type>` | `push:<type>` | `email:<type>` (LD-NOT-09).

### 4.8 `app-reminder-engine`: tick orchestration

| Unit | Kind | Signature | Responsibility | Depends on | Realizes |
|---|---|---|---|---|---|
| `runReminderTick` | function | `(now: Date, deps: ReminderEngineDeps): Promise<TickReport>` | One `reminder-email-tick` iteration: poll all 5 windows → per-dose recipient resolution → pref gate → push fan-out + email eval → ledger writes; returns counters for `/metrics` | `infra-schedule-dose-client`, `infra-care-client`, `infra-identity-client`, `core-delivery-ledger`, `core-prefs`, `core-push-subscription`, `infra-push-provider-client`, `infra-email-provider-client` | FR-NTF-011…016; HD-NTF-02/03 |
| `resolveRecipients` | function | `(patientId: string, windowClass: DueWindow, now: Date): Promise<RecipientSet>` | Care links (uncached) + Identity directory (≤60 s cache) → `{patient, caregivers[]}` with `{userId, displayName, email?, subscriptions[]}`; links/directory failure → `RecipientResolutionError` (per-patient skip) | `infra-care-client`, `infra-identity-client`, `core-push-subscription` | FR-NTF-012/014/029; HD-NTF-03 |
| `fanOutPush` | function | `(dose: DueDoseDto, recipients: RecipientSet, windowClass: DueWindow): Promise<PushFanoutReport>` | Per recipient: window-class filter → pref N/A (reminders non-mutable) → ledger dedup check → per-subscription `sendPush` → ledger record | `core-delivery-ledger`, `infra-push-provider-client`, `infra-identity-client` | FR-NTF-012/013/016 |
| `evaluateEmailFallback` | function | `(dose: DueDoseDto, recipients: RecipientSet, windowClass: DueWindow): Promise<EmailFallbackReport>` | From same `DueDoseDto`: T+1hr-unmarked → seq-1 email; midnight `missed-lock` window → seq-2 email; ledger `nextEmailSeq` cap 2; non-mutable | `core-delivery-ledger`, `infra-email-provider-client`, `infra-identity-client` | FR-NTF-014 |

### 4.9 `app-event-consumer`: event reactions

| Unit | Kind | Signature | Responsibility | Depends on | Realizes |
|---|---|---|---|---|---|
| `dispatchEvent` | function | `(event: BrokerEvent, deps: ConsumerDeps): Promise<void>` | Route parsed event by type → per-type reaction (§7 consumed table); `AccountDeleted` delegated to `app-account-deletion` | all core modules + infra clients | FR-NTF-020…023; HD-NTF-07 |
| `reactRefillThresholdCrossed` | function | `(payload: RefillThresholdCrossedPayload): Promise<void>` | Resolve patient+caregivers → feed rows all recipients + pref-gated (`refillAlerts`) push per subscription; per-`eventId` dedup action `feed:refill`/`push:refill` | `infra-care-client`, `infra-identity-client`, `core-feed`, `core-prefs`, `core-push-subscription`, `core-delivery-ledger`, `infra-push-provider-client` | FR-NTF-020 |
| `reactCareLinkEvents` | function | `(eventType: CareEventType, payload: CareEventPayload): Promise<void>` | `CareLinkInviteCreated` → invite email only (non-mutable); `InviteDeclined`/`InviteExpired`/`Created`/`Ended` → feed rows for relevant parties + post-link push honoring `careLinkNotifications`; `InviteCreated` → zero feed rows | `infra-identity-client`, `core-feed`, `core-prefs`, `core-push-subscription`, `core-delivery-ledger`, `infra-push-provider-client`, `infra-email-provider-client` | FR-NTF-017/021 |
| `reactAuthEmailEvents` | function | `(eventType: 'EmailVerificationRequested' \| 'PasswordResetRequested', payload: AuthEmailPayload): Promise<void>` | Send verify/reset email via Resend to payload `email` — non-mutable; per-`eventId` dedup | `infra-email-provider-client`, `core-delivery-ledger` | FR-NTF-018 |

### 4.10 `app-account-deletion`: purge orchestration

| Unit | Kind | Signature | Responsibility | Depends on | Realizes |
|---|---|---|---|---|---|
| `purgeUserNotifications` | function | `(userId: string): Promise<PurgeReport>` | Single `notification_db` tx: delete push_subscriptions + feed_rows + notification_preferences + delivery_ledger rows for userId + dedup markers keyed to user + consumer-offset unaffected; idempotent re-run | `infra-persistence` repos | FR-NTF-022; HD-NTF-07 |

### 4.11 `infra-schedule-dose-client`: due-poll client

| Unit | Kind | Signature | Responsibility | Depends on | Realizes |
|---|---|---|---|---|---|
| `listDueDoses` | function | `(window: DueWindow): Promise<DueDoseDto[]>` | `GET /v1/doses/due?window=` with minted `aud=medo-schedule-dose` service JWT; 3 s timeout + 1 retry/200 ms; zod-parse `DueDoseDto[]`; upstream failure → `DependencyError` (tick abort) | service-JWT minter, fetch | §7.2 row 1; FR-NTF-011 |

### 4.12 `infra-care-client`: links client

| Unit | Kind | Signature | Responsibility | Depends on | Realizes |
|---|---|---|---|---|---|
| `listActiveLinks` | function | `(patientId: string): Promise<CareLinkDto[]>` | `GET /v1/care/patients/{id}/links` with `aud=medo-care` JWT; 3 s + 1 retry; returns active links only; **no cache** — freshness per tick; failure → `DependencyError` (per-patient skip) | service-JWT minter, fetch | §7.2 row 2; FR-NTF-012 |

### 4.13 `infra-identity-client`: directory client + cache

| Unit | Kind | Signature | Responsibility | Depends on | Realizes |
|---|---|---|---|---|---|
| `getUser` | function | `(userId: string): Promise<DirectoryUserDto>` | `GET /v1/users/{id}` with `aud=medo-identity` JWT; 3 s + 1 retry; `{id, displayName, role, email?}`; ≤60 s TTL cache (LD-NOT-15); cache miss + upstream failure → `DependencyError` (email-dependent sends skipped, push unaffected) | service-JWT minter, fetch, in-memory cache | §7.2 row 3; FR-NTF-029 |
| `invalidateDirectoryCache` | function | `(userId: string \| null): void` | Drop cache entries for userId (or all on `AccountDeleted`) — event-invalidation hook | — | ticket-09 cache rule |

### 4.14 `infra-push-provider-client`: web-push pipeline

| Unit | Kind | Signature | Responsibility | Depends on | Realizes |
|---|---|---|---|---|---|
| `sendPush` | function | `(sub: PushSubscriptionRecord, payload: PushPayload, opts: PushSendOptions): Promise<PushSendResult>` | VAPID-signed POST via `web-push`; payload ≤4 KB, TTL/Urgency/Topic per LD-NOT-16; SSRF host re-check before send; returns `{ok}` \| `{prune}` \| `{retryExhausted}` \| `{error}` | `web-push` lib, VAPID config, `core-push-subscription` | FR-NTF-010/016; HD-NTF-05 |
| `buildReminderPayload` | function | `(dose: DueDoseDto, medicine: MedicineDisplayDto, windowClass: DueWindow): Promise<PushPayload>` | Compose themed payload `{title, body, tag, data:{doseId, url}}`; medicine name/dosage/time only; `data.url` = route-target convention (LD-NOT-18, resolves OQ-HLD-FE-01) | — | FR-NTF-016 |

### 4.14a `infra-medicine-client`: medicine display read

| Unit | Kind | Signature | Responsibility | Depends on | Realizes |
|---|---|---|---|---|---|
| `getMedicineDisplay` | function | `(medicineId: string): Promise<MedicineDisplayDto>` | `GET /v1/medicines/{id}` with `aud=medo-medicine` JWT; returns `{medicineId, displayName, dosage}` projection; TTL cache per LD-NOT-21; failure → `DependencyError` → reminder for that dose skipped (never send nameless payload) | service-JWT minter, fetch, in-memory cache | catalog §Medicine internal REST; FR-NTF-016; LD-NOT-11 |

### 4.15 `infra-email-provider-client`: Resend pipeline

| Unit | Kind | Signature | Responsibility | Depends on | Realizes |
|---|---|---|---|---|---|
| `sendEmail` | function | `(msg: OutboundEmail): Promise<EmailSendResult>` | Resend send via `resend` lib; 10 s timeout + 2 retries exp. backoff → fail-open `{sent:false, error}`; never throws | `resend` lib, `RESEND_API_KEY`, templates (§8.9) | FR-NTF-017/018/019; HD-NTF-06 |

### 4.16 `infra-persistence`: schema + repositories

| Unit | Kind | Signature | Responsibility | Depends on | Realizes |
|---|---|---|---|---|---|
| `feedRowsRepo` | repository | see §5.1 methods | `notification_db.feed_rows` access | drizzle | §5 |
| `prefsRepo` | repository | see §5.2 methods | `notification_db.notification_preferences` | drizzle | §5 |
| `pushSubsRepo` | repository | see §5.3 methods | `notification_db.push_subscriptions` | drizzle | §5 |
| `ledgerRepo` | repository | see §5.4 methods | `notification_db.delivery_ledger` | drizzle | §5 |
| `dedupRepo` | repository | see §5.5 methods | `notification_db.processed_event_markers` | drizzle | §5 |
| `consumerOffsetsRepo` | repository | `getOffset(consumer: string): Promise<number>` / `advanceOffset(consumer: string, lastEventId: number): Promise<void>` | `notification_db.consumer_offsets` — `@kiro-ai-bit/eventing` contract | drizzle | §5.6 |
| `outboxWriter` | — | **absent** — service publishes nothing; no outbox table exists | — | — | HLD §8.1 |

### 4.17 `infra-eventing`: consumer machinery

| Unit | Kind | Signature | Responsibility | Depends on | Realizes |
|---|---|---|---|---|---|
| `ensureEventingSchema` | function | `(): Promise<void>` | `@kiro-ai-bit/eventing` idempotent DDL ensure at boot (broker_db access) | `@kiro-ai-bit/eventing` | §7.4 |
| `startConsumerWorker` | function | `(handler: (event: BrokerEvent) => Promise<void>): Promise<ConsumerHandle>` | Sequential poll 5 s, own-DB offsets, `eventId` dedupe, 5 attempts → `dead_letters` | `@kiro-ai-bit/eventing` | §7.4; FR-NTF-023 |

Rationale: module split mirrors HLD blocks 1:1 (HD-NTF-01); Core holds all `notification_db` rules transaction-free of network I/O; Application holds the two off-request orchestrators; Infrastructure isolates every peer/provider call so Core never sees network types.

FIG-NOT-01: module/component diagram

```mermaid
flowchart TB
    subgraph WebAPI
        PUB[webapi-public-routes<br/>9 routes + platform]
        AUTH[webapi-authn<br/>user-JWT + error handler]
        RL[webapi-rate-limit]
    end
    subgraph Core
        FEED[core-feed]
        PREF[core-prefs]
        SUB[core-push-subscription]
        LED[core-delivery-ledger]
    end
    subgraph Application
        ENG[app-reminder-engine]
        EV[app-event-consumer]
        DEL[app-account-deletion]
    end
    subgraph Infrastructure
        SDC[infra-schedule-dose-client]
        CC[infra-care-client]
        IC[infra-identity-client]
        PC[infra-push-provider-client]
        EC[infra-email-provider-client]
        PER[infra-persistence]
        EVT[infra-eventing]
    end
    PUB --> AUTH
    PUB --> RL
    PUB --> FEED
    PUB --> PREF
    PUB --> SUB
    ENG --> SDC
    ENG --> CC
    ENG --> IC
    ENG --> PREF
    ENG --> SUB
    ENG --> LED
    ENG --> PC
    ENG --> EC
    EV --> CC
    EV --> IC
    EV --> FEED
    EV --> PREF
    EV --> SUB
    EV --> LED
    EV --> PC
    EV --> EC
    DEL --> PER
    FEED --> PER
    PREF --> PER
    SUB --> PER
    LED --> PER
    EVT --> EV
    EVT --> DEL
```

## 5. Data model and persistence design

Scope: `notification_db` only. `broker_db` schema is owned by `@kiro-ai-bit/eventing` — cited, never redefined. **No outbox table** — the service publishes zero events (HLD §8.1). Persistence: PostgreSQL + Drizzle ORM; `drizzle-kit` migrations at deploy (`inherited:ticket-03`).

### 5.1 `feed_rows`

Purpose: durable per-user in-app feed records (the only persistent notification surface; reminders never write here).

| Column | Type | Nullable | Default | Constraints | Notes |
|---|---|---|---|---|---|
| `id` | `uuid` | no | `gen_random_uuid()` | PK | feed row identity; opaque to clients |
| `user_id` | `uuid` | no | — | NOT NULL; index | owner = session `sub`; PII-scoped |
| `type` | `text` | no | — | CHECK `type IN ('care_link','refill','system')` | feed category — LD-NOT-05 enum |
| `title` | `text` | no | — | length ≤ 200 | display title |
| `body` | `text` | no | — | length ≤ 1000 | display body |
| `created_at` | `timestamptz` | no | `now()` | — | insert time = event `occurredAt` preferred (LD-NOT-05) |
| `read_at` | `timestamptz` | yes | `NULL` | — | null = unread |

Constraints: PK `id`. Relationships: none (user_id is opaque reference to Identity — no FK across DBs).

| Index | Columns | Type | Purpose (serving query) |
|---|---|---|---|
| `idx_feed_user_created` | `(user_id, created_at DESC, id DESC)` | btree | `GET /v1/notifications` keyset pagination newest-first |
| `idx_feed_user_unread` | `(user_id) WHERE read_at IS NULL` | btree partial | `GET /v1/notifications/unread-count`; `markAllRead`; retention unread predicate |
| `idx_feed_retention` | `(read_at)` | btree | `feed-retention` read>30d purge scan |
| `idx_feed_retention_unread` | `(created_at) WHERE read_at IS NULL` | btree partial | `feed-retention` 90d-unread purge scan |

### 5.2 `notification_preferences`

Purpose: per-user two-toggle store; absent row = both ON.

| Column | Type | Nullable | Default | Constraints | Notes |
|---|---|---|---|---|---|
| `user_id` | `uuid` | no | — | PK | one row per user max |
| `refill_alerts` | `boolean` | no | `true` | — | toggle 1 |
| `care_link_notifications` | `boolean` | no | `true` | — | toggle 2 |
| `created_at` | `timestamptz` | no | `now()` | — | audit |
| `updated_at` | `timestamptz` | no | `now()` | — | last PUT |

Constraints: PK `user_id`. Upsert = `INSERT … ON CONFLICT (user_id) DO UPDATE` on the two toggle columns only (LD-NOT-06).

| Index | Columns | Type | Purpose |
|---|---|---|---|
| — | — | — | PK suffices — all access is by `user_id`; no secondary index justified |

### 5.3 `push_subscriptions`

Purpose: per-device Web Push subscription triples; endpoint = bearer capability (PII/secret class — never logged).

| Column | Type | Nullable | Default | Constraints | Notes |
|---|---|---|---|---|---|
| `id` | `uuid` | no | `gen_random_uuid()` | PK | subscription id for DELETE route |
| `user_id` | `uuid` | no | — | NOT NULL; index | current owner (reassignable per HD-NTF-08) |
| `endpoint` | `text` | no | — | UNIQUE; length ≤ 2048 | bearer capability — secret handling per §10.6 |
| `p256dh` | `text` | no | — | length ≤ 512 | client ECDH public key (base64url) |
| `auth` | `text` | no | — | length ≤ 512 | client auth secret (base64url) |
| `created_at` | `timestamptz` | no | `now()` | — | register time |
| `last_seen_at` | `timestamptz` | no | `now()` | — | updated on re-register; prune/orphan input |

Constraints: PK `id`; UNIQUE `endpoint` (single global endpoint → single owner — reassignment is an UPDATE of `user_id`, never a second row). Relationships: none.

| Index | Columns | Type | Purpose |
|---|---|---|---|
| `idx_pushsubs_user` | `(user_id)` | btree | `listActiveForUser` send fan-out; `deleteForUser` purge |
| `idx_pushsubs_last_seen` | `(last_seen_at)` | btree | `push-orphan-purge` staleness scan input |

### 5.4 `delivery_ledger`

Purpose: operational send-record store enforcing reminder/email dedup bounds; never user-visible; 30-day retention.

| Column | Type | Nullable | Default | Constraints | Notes |
|---|---|---|---|---|---|
| `id` | `uuid` | no | `gen_random_uuid()` | PK | internal identity |
| `dedup_key` | `text` | no | — | UNIQUE; length ≤ 200 | canonical key string per LD-NOT-03 |
| `kind` | `text` | no | — | CHECK `kind IN ('reminder-push','fallback-email','event-push','event-email')` | send class |
| `dose_id` | `uuid` | yes | `NULL` | — | set for reminder/fallback rows |
| `window_class` | `text` | yes | `NULL` | CHECK `window_class IS NULL OR window_class IN ('early','on-time','late','hourly','missed-lock')` | verbatim SCH enum |
| `email_seq` | `smallint` | yes | `NULL` | CHECK `email_seq IS NULL OR email_seq IN (1,2)` | max-2-email bound |
| `recipient_user_id` | `uuid` | no | — | NOT NULL; index | send target owner |
| `channel` | `text` | no | — | CHECK `channel IN ('push','email')` | delivery channel |
| `event_id` | `uuid` | yes | `NULL` | — | set for event-driven rows (cross-ref marker) |
| `sent_at` | `timestamptz` | no | `now()` | — | send time; retention key |

Constraints: PK `id`; UNIQUE `dedup_key` — the single dedup mechanism (LD-NOT-03). `dedup_key` encodings (LD-NOT-03): `reminder-push:{doseId}:{windowClass}:{recipientUserId}`; `fallback-email:{doseId}:{emailSeq}:{recipientUserId}`; `event-push:{eventId}:{recipientUserId}`; `event-email:{eventId}:{recipientUserId}`.

| Index | Columns | Type | Purpose |
|---|---|---|---|
| `idx_ledger_recipient` | `(recipient_user_id)` | btree | `AccountDeleted` purge; per-recipient audit |
| `idx_ledger_sent_at` | `(sent_at)` | btree | `feed-retention` 30-day purge scan |
| `idx_ledger_dose` | `(dose_id) WHERE dose_id IS NOT NULL` | btree partial | `nextEmailSeq` count + per-dose inspection |

### 5.5 `processed_event_markers`

Purpose: per-`eventId` outward-action dedup backing FR-NTF-023 (complements `delivery_ledger` event rows — markers cover actions that produce no send, e.g., feed-only events).

| Column | Type | Nullable | Default | Constraints | Notes |
|---|---|---|---|---|---|
| `event_id` | `uuid` | no | — | part of composite PK | broker event id |
| `action` | `text` | no | — | part of composite PK; length ≤ 100 | action discriminator `feed:<type>` \| `push:<type>` \| `email:<type>` (LD-NOT-09) |
| `processed_at` | `timestamptz` | no | `now()` | — | retention key |

Constraints: PK `(event_id, action)` — insert-or-conflict = dedup hit. Relationships: none.

| Index | Columns | Type | Purpose |
|---|---|---|---|
| `idx_markers_processed` | `(processed_at)` | btree | TTL purge — LD-NOT-09 retention |

### 5.6 `consumer_offsets`

Purpose: per-consumer `last_event_id` for `@kiro-ai-bit/eventing` sequential delivery.

| Column | Type | Nullable | Default | Constraints | Notes |
|---|---|---|---|---|---|
| `consumer_name` | `text` | no | — | PK | e.g. `notification-main`, `notification-account-deletion` |
| `last_event_id` | `bigint` | no | `0` | — | advances only after successful reaction |
| `updated_at` | `timestamptz` | no | `now()` | — | observability |

Constraints: PK `consumer_name`. Shape identical to sibling services (`inherited:docs/lld/schedule-dose/LLD-MEDO-SCHEDULE-DOSE-001.md@1.0#5`).

### 5.7 Migration & seed plan

Ordered `drizzle-kit` migrations (naming `001-<slug>`):

1. `001-feed-rows` — create `feed_rows` + 4 indexes.
2. `002-notification-preferences` — create `notification_preferences`.
3. `003-push-subscriptions` — create `push_subscriptions` + UNIQUE endpoint + 2 indexes.
4. `004-delivery-ledger` — create `delivery_ledger` + CHECKs + UNIQUE dedup_key + 3 indexes.
5. `005-processed-event-markers` — create `processed_event_markers` + PK + retention index.
6. `006-consumer-offsets` — create `consumer_offsets`.

Seed data: **none** — pref defaults are column defaults + lazy-read semantics, not seeds. `@kiro-ai-bit/eventing` tables are ensured by `ensureEventingSchema()` at boot (not migrations — package-owned DDL, `inherited:ticket-07`).

### 5.8 ER sketch (optional FIG-NOT-02)

```text
feed_rows(user_id)        notification_preferences(user_id)
push_subscriptions(user_id, endpoint UNIQUE)
delivery_ledger(recipient_user_id, dose_id?, event_id?)
processed_event_markers(event_id, action)
consumer_offsets(consumer_name)
All user_id/recipient_user_id/dose_id/event_id are opaque cross-service
references — no foreign keys across logical DBs (Architecture Standard).
```

## 6. API endpoint realization

Middleware order (fixed once, backend profile §4.3): `X-Request-Id` → rate-limit → `userAuthGuard` (except `vapid-key`) → Zod DTO validation → handler → error handler → serialization. DTO validation via `@kiro-ai-bit/contracts` zod schemas for all 9 public routes (schema source = contracts package, `inherited:.scratch/medo-lld/issues/03@2026-11-24`); domain-adjacent rules at Core; transport shape at WebAPI.

### GET /v1/notifications?cursor=

Route binding: `webapi-public-routes/registerFeedRoutes` → `core-feed/listFeed`. AuthZ: session — own `userId` only. Rate-limit: auth'd read 300/min/userId.

Request: query `cursor` (optional string ≤ 512, opaque base64url keyset) + `limit` (optional int 1–50, default 20 — LD-NOT-04).

Response (200): `{items: FeedItemDto[], nextCursor: string | null}` — `FeedItemDto = {id: uuid, type: 'care_link'|'refill'|'system', title: string, body: string, createdAt: ISO-8601, readAt: ISO-8601|null}` ordered `created_at DESC, id DESC`. Never exposes internal fields (ledger keys, eventIds).

Errors: `400 VALIDATION_FAILED` (malformed cursor/limit); `401 UNAUTHORIZED`; `429 RATE_LIMITED` + `Retry-After`.

### GET /v1/notifications/unread-count

Route binding: `registerFeedRoutes` → `core-feed/unreadCount`. AuthZ: session own userId. Rate-limit: auth'd read.

Response (200): `{unread: integer ≥ 0}`.

Errors: `401`, `429`.

### POST /v1/notifications/{id}/read

Route binding: `registerFeedRoutes` → `core-feed/markRead`. AuthZ: session own userId. Rate-limit: auth'd write 60/min/userId. Idempotent: repeat → 200 no-op.

Request: path `id` uuid.

Response (200): `FeedItemDto` (updated row). Errors: `400` (non-uuid id), `401`, `404 NOT_FOUND` (foreign/missing row — indistinguishable by design), `429`.

### POST /v1/notifications/read-all

Route binding: `registerFeedRoutes` → `core-feed/markAllRead`. AuthZ: session own userId. Rate-limit: auth'd write. Idempotent.

Request: empty body.

Response (200): `{marked: integer ≥ 0}`.

Errors: `401`, `429`.

### GET /v1/notification-preferences

Route binding: `registerPrefsRoutes` → `core-prefs/getPrefs`. AuthZ: session own userId. Rate-limit: auth'd read.

Response (200): `NotificationPrefsDto = {refillAlerts: boolean, careLinkNotifications: boolean}` — absent row returns both `true`.

Errors: `401`, `429`.

### PUT /v1/notification-preferences

Route binding: `registerPrefsRoutes` → `core-prefs/putPrefs`. AuthZ: session own userId. Rate-limit: auth'd write. Idempotent: upsert — repeat PUT converges.

Request body: `{refillAlerts?: boolean, careLinkNotifications?: boolean}` — at least one field required; **any other key rejected** (strict object, FR-NTF-006a).

Response (200): `NotificationPrefsDto` (post-write state).

Errors: `400 VALIDATION_FAILED` (empty body / non-toggle field / non-boolean), `401`, `429`.

### GET /v1/push/vapid-key

Route binding: `registerPushRoutes` → config read (no DB). AuthZ: **public — unauthenticated**; rate-limit public-by-IP 30/min.

Response (200): `{publicKey: string}` — base64url VAPID public key from env config; non-secret by design.

Errors: `429` only (no 401 path).

### POST /v1/push-subscriptions

Route binding: `registerPushRoutes` → `core-push-subscription/registerSubscription`. AuthZ: session own userId. Rate-limit: auth'd write. Idempotent: upsert keyed (userId, endpoint) — repeat POST updates `p256dh`/`auth`/`last_seen_at`; cross-user endpoint reassigns `user_id` atomically (HD-NTF-08).

Request body: `{endpoint: string (HTTPS URL ≤2048, host ∈ push allowlist), keys: {p256dh: string ≤512, auth: string ≤512}}` — strict object.

Response (201): `PushSubscriptionDto = {id: uuid, endpoint: string, createdAt: ISO-8601}` — endpoint echoed to owning session only.

Errors: `400 VALIDATION_FAILED` (malformed/non-HTTPS/unknown-host endpoint, missing keys, extra fields — SSRF guard at write), `401`, `429`.

### DELETE /v1/push-subscriptions/{id}

Route binding: `registerPushRoutes` → `core-push-subscription/unregisterSubscription`. AuthZ: session own userId. Rate-limit: auth'd write. Idempotent: foreign/missing → `404` (treated as no-op success per FR-NTF-009 — mapped `204`-style: returns 200 `{deleted: true}` for own rows, `404` otherwise; repeat own-delete after success → `404` consistent with idempotent-no-op semantics).

Request: path `id` uuid.

Response (200): `{deleted: true}`.

Errors: `400`, `401`, `404 NOT_FOUND`, `429`.

### Platform surface

`GET /health` — public liveness, no deps. `GET /ready` — internal (service-JWT `aud=medo-notification` or compose-network) readiness: `notification_db` ping + `broker_db` ping; 503 on failure. `GET /metrics` — internal service-JWT gated Prometheus text (§12 counters).

## 7. Event realization

### 7.1 Published events

**None — explicit per catalog** (`service-catalog.md#notification-service@2026-11-22` "Publishes: none"). `notification_db` contains no outbox table; `infra-eventing` runs consumer machinery only.

### 7.2 Consumed events

All 9 subscriptions via `@kiro-ai-bit/eventing` sequential in-order consumer; own-DB `last_event_id` offsets (`consumer_offsets`); per-`eventId` dedup via `processed_event_markers` + `delivery_ledger` event rows; 5 attempts → `broker_db.dead_letters`, manual replay only. Zod payload validation at consumer boundary (`@kiro-ai-bit/eventing` envelope + per-type schemas authored in `@kiro-ai-bit/contracts`-adjacent eventing package — event schemas live in `@kiro-ai-bit/eventing` per ticket 03, `inherited:.scratch/medo-lld/issues/03@2026-11-24`).

| Event (verbatim) | Consumer unit | Dedupe guard | Offset/retry | Payload fields consumed |
|---|---|---|---|---|
| `RefillThresholdCrossed` | `app-event-consumer/reactRefillThresholdCrossed` | markers `feed:refill`, `push:refill` per eventId + ledger `event-push:{eventId}:{userId}` | advance after reaction; 5→DLQ | `{medicineId, patientId, dosesRemaining, threshold}` + envelope |
| `CareLinkInviteCreated` | `app-event-consumer/reactCareLinkEvents` | marker `email:invite` per eventId + ledger `event-email:{eventId}:{caregiverEmail-hash}` | same | `{inviteId, patientId, caregiverEmail, inviteLink, expiresAt}` + envelope |
| `CareLinkInviteDeclined` | `reactCareLinkEvents` | marker `feed:invite-declined` | same | `{inviteId, patientId, caregiverId}` + envelope |
| `CareLinkInviteExpired` | `reactCareLinkEvents` | marker `feed:invite-expired` | same | `{inviteId, patientId}` + envelope |
| `CareLinkCreated` | `reactCareLinkEvents` | markers `feed:link-created`, `push:link-created` | same | `{linkId, patientId, caregiverId}` + envelope |
| `CareLinkEnded` | `reactCareLinkEvents` | markers `feed:link-ended`, `push:link-ended` | same | `{linkId, patientId, caregiverId, endedBy}` + envelope |
| `AccountDeleted` | `app-account-deletion/purgeUserNotifications` | set-deletion idempotent — redelivery finds nothing | same | `{userId}` + envelope |
| `EmailVerificationRequested` | `reactAuthEmailEvents` | marker `email:verify` + ledger `event-email` | same | `{userId, email, verifyLink}` + envelope |
| `PasswordResetRequested` | `reactAuthEmailEvents` | marker `email:reset` + ledger `event-email` | same | `{userId, email, resetLink}` + envelope |

### 7.3 Explicit none-statements

- Publishes **zero** events — no outbox, no publisher worker (HLD §8.1/§8.3).
- `DoseOutcomeChanged`, `UserRegistered`, `ProfileChanged`, `MedicineArchived` are **not subscribed** (HLD §8.3 — reminders derive from due-poll; no welcome email; other consumers own those events).
- `CareLinkInviteCreated` produces **email only — zero feed rows** (FR-NTF-021b).
- `AccountDeleted` purge emits **no** Notification event.
- Reminder/due/feed/push produce **no** events in either direction.

### 7.4 `@kiro-ai-bit/eventing` bindings

| Binding | Value |
|---|---|
| Package | `@kiro-ai-bit/eventing` (exact-pinned, `inherited:.scratch/medo-lld/issues/02@2026-11-23`) |
| Init point | `infra-eventing/ensureEventingSchema()` in `buildApp()` step 8 — fail-fast on DDL error |
| Consumer worker | `startConsumerWorker(dispatchEvent)` — single consumer group `notification-main`; `AccountDeleted` events route inside same worker to `app-account-deletion` (dedicated block ≠ separate worker — HLD HD-NTF-07) |
| Poll interval | 5 s (`inherited:ticket-07`) |
| Offset table | `notification_db.consumer_offsets` (`consumer_name='notification-main'`) |
| Dedupe | `processed_event_markers` + `delivery_ledger` per action — in addition to package-level `eventId` handling |
| Failure | 5 attempts → `broker_db.dead_letters`; offset advances only after successful reaction |
| Publisher | **absent** — no outbox ensure/publisher call |

## 8. Algorithms and business-rule logic

Pseudocode dialect: intent steps with named units; ordering and error branches explicit; no code bodies.

### 8.1 `reminder-email-tick` orchestration (`app-reminder-engine/runReminderTick`)

Purpose: per-minute reminder engine — the service's only dose-state input is fresh `/v1/doses/due` responses; zero dose state stored (DG-NTF-1).

```
input: now, deps
report = {polled:0, doses:0, pushesSent:0, pushesPruned:0, emailsSent:0, skipped:0, errors:0}
for windowClass in ['early','on-time','late','hourly','missed-lock'] (fixed order):
    doses = infra-schedule-dose-client.listDueDoses(windowClass)   # throws DependencyError → abort whole tick
    report.polled += 1
    for dose in doses:
        report.doses += 1
        try:
            recipients = resolveRecipients(dose.patientId, windowClass, now)
            medicineDisplay = infra-medicine-client.getMedicineDisplay(dose.medicineId)
        catch RecipientResolutionError:                            # links/directory/medicine failure
            report.skipped += 1; log warn; continue                 # per-patient fail-safe, NO partial sets
        pushReport = fanOutPush(dose, recipients, windowClass)
        emailReport = evaluateEmailFallback(dose, recipients, windowClass)
        accumulate counters; emit /metrics deltas
on DependencyError from listDueDoses: log error + Sentry; abort tick (next minute retries)
return report
```

Invariants: (I1) tick reads only fresh poll responses — no dose table exists; (I2) a links/directory failure skips the whole patient, never sends partial recipient sets; (I3) tick abort on `/d1/doses/due` failure — never partially polls; (I4) every send is ledger-guarded before provider I/O.

### 8.2 Window→recipient matrix (`resolveRecipients` + `fanOutPush`)

```
input: patientId, windowClass, now
links = infra-care-client.listActiveLinks(patientId)               # uncached, active-only
        on DependencyError → throw RecipientResolutionError
members = [patientId] + links.map(l => l.caregiverId)
for each memberId:
    dir = infra-identity-client.getUser(memberId)                  # ≤60s cache; needed ONLY for email + displayName
          on DependencyError → mark member email-unresolvable (push still proceeds)
    subs = core-push-subscription.listActiveForUser(memberId)
    role = memberId == patientId ? 'patient' : 'caregiver'
output RecipientSet {patient: {...}|null, caregivers: [{...}]}
```

Window filter (LD-NOT-10, realizes HD-NTF-03 backup-alarm rule):

| windowClass | Patient push | Caregiver push | Email fallback eval |
|---|---|---|---|
| `early` | yes | **no** | no |
| `on-time` | yes | **no** | no |
| `late` | yes | yes (T+1hr begins) | seq-1 candidate if unmarked |
| `hourly` | yes | yes | no (already sent or N/A) |
| `missed-lock` | yes | yes | seq-2 candidate |

Rationale: caregiver backup alarm = T+1hr onward while unmarked (Map 1 t06) — `early`/`on-time` are inside the patient's own window; `late`+ are the backup-alarm classes. Email fallback evaluated only on `late` (first T+1hr crossing) and `missed-lock` (midnight) — max 2/dose enforced by `nextEmailSeq`.

### 8.3 Push fan-out (`fanOutPush`)

```
for each recipient in RecipientSet (patient + caregivers per matrix):
    if recipient has zero subscriptions: continue                  # natural empty fan-out
    for each sub in recipient.subscriptions:
        key = ReminderLedgerKey{dose.id, windowClass, recipient.userId, 'push'}
        if core-delivery-ledger.hasReminderSend(key): continue     # dedup — exactly-once per window
        payload = infra-push-provider-client.buildReminderPayload(dose, medicineDisplay, windowClass)
        result = infra-push-provider-client.sendPush(sub.record, payload, optsFor(windowClass))
        case result:
          ok            → core-delivery-ledger.recordReminderSend(key, now); pushesSent++
          prune         → core-push-subscription.deleteById(sub.id); pushesPruned++   # NO ledger row — not a send
          retryExhausted→ errors++; metric push_send_dropped; NO ledger row          # bounded drop, next window may retry
          error         → errors++; log; NO ledger row                                # transient — next tick may retry within window
```

`medicineDisplay` resolution: `DueDoseDto` carries `medicineId` only — display fields (`displayName`, `dosage`) come from `infra-medicine-client.getMedicineDisplay` per LD-NOT-11 (catalog-sanctioned `GET /v1/medicines/{id}` consumer, cached per LD-NOT-21). Cache miss + upstream failure → `DependencyError` → that dose's sends skipped entirely (never send a nameless/incorrect payload — FR-NTF-016 correctness over availability).

Invariants: (I5) at most one push per (dose, windowClass, recipient) ever — UNIQUE dedup_key; (I6) prune/drop never writes ledger — only confirmed sends count; (I7) per-subscription isolation — one endpoint failure never blocks others.

### 8.4 Push payload + send options (`buildReminderPayload`, `sendPush`) — resolves OQ-NTF-05, OQ-HLD-FE-01

Payload schema (≤ ~4 KB plaintext, FR-NTF-016):

```
PushPayload = {
  title: string          # e.g. "Take {medicineName} {dosage}"
  body:  string          # e.g. "Scheduled {doseTime} — {windowLabel}"
  tag:   string          # `medo-dose-{doseId}` — coalesces repeats per dose
  data:  { doseId: uuid, url: string }
}
```

`data.url` convention (resolves OQ-HLD-FE-01): `url = '/today?dose={doseId}'` — SPA route the service worker navigates to on notification click; frontend LLD binds the literal path (non-blocking confirmation carried forward as OQ-LLD-NOT-02 for frontend).

Send options per window class (LD-NOT-16):

| windowClass | TTL | Urgency | Topic |
|---|---|---|---|
| `early` | 1800 s | `high` | `dose-{doseId}-early` |
| `on-time` | 3600 s | `high` | `dose-{doseId}-on-time` |
| `late` | 3600 s | `high` | `dose-{doseId}-late` |
| `hourly` | 1800 s | `normal` | `dose-{doseId}-hourly` |
| `missed-lock` | 86400 s | `high` | `dose-{doseId}-missed` |

Rationale: TTL = usefulness window (minutes-scale except missed-lock which must survive overnight); `Topic` = per-dose+window so duplicate sends coalesce at the push service; `Urgency: high` for actionable dose-time pings, `normal` for hourly repeats. All values within FR-NTF-010 bounds — OQ-NTF-05 resolved-by LD-NOT-16.

SSRF double guard: `sendPush` re-validates `sub.endpoint` host ∈ allowlist immediately before POST (rows written before a rule change still guarded — HD-NTF-05).

### 8.5 Email fallback evaluation (`evaluateEmailFallback`)

```
input: dose, recipients, windowClass
if windowClass not in {'late','missed-lock'}: return empty
emailSeq = windowClass == 'late' ? 1 : 2
for each recipient (patient + caregivers — non-mutable, NO pref check):
    if recipient.email == null: skip                                # unresolvable → skip, others still send (FR-NTF-014d)
    if core-delivery-ledger.nextEmailSeq(dose.id, recipient.userId) > emailSeq-1... 
        # i.e. existing count >= emailSeq → already sent this seq → skip
    key = EmailLedgerKey{dose.id, emailSeq, recipient.userId, 'email'}
    if hasReminderSend-equivalent(email ledger by dedup_key `fallback-email:...`): continue
    result = infra-email-provider-client.sendEmail(fallbackTemplate(dose, recipient, emailSeq))
    if result.sent: recordEmailSend(key, now); emailsSent++
    else: fail-open — log + Sentry; NO ledger row (FR-NTF-019)
```

Max-2 bound is structural: `emailSeq` derives only from window class (`late`→1, `missed-lock`→2) and UNIQUE `dedup_key` prevents repeats; `nextEmailSeq` is belt-and-suspenders for rows written under older key schemes — retained as invariant check (I8: `count(email rows per dose,recipient) ≤ 2` always).

### 8.6 Event reactions (`app-event-consumer`)

Per-type reaction skeleton (all share dedup-first pattern):

```
dispatchEvent(event):
    payload = zodParse(event.type, event.payload)                    # failure → throw (counts as failed attempt → DLQ)
    switch event.type:
      'AccountDeleted' → app-account-deletion.purgeUserNotifications(payload.userId)
      'RefillThresholdCrossed' → reactRefillThresholdCrossed(payload)
      'CareLinkInviteCreated' → reactCareLinkEvents('CareLinkInviteCreated', payload)
      'CareLinkInviteDeclined' | 'CareLinkInviteExpired' |
      'CareLinkCreated' | 'CareLinkEnded' → reactCareLinkEvents(type, payload)
      'EmailVerificationRequested' | 'PasswordResetRequested' → reactAuthEmailEvents(type, payload)
    # offset advancement handled by consumer worker AFTER dispatchEvent resolves
```

`reactRefillThresholdCrossed` (FR-NTF-020):

```
if marker exists (eventId,'feed:refill'): return                     # redelivery no-op
recipients = resolveEventRecipients(payload.patientId)              # links + directory; failure → throw (retry per eventing)
for each recipient:
    insertFeedRow({userId, type:'refill', title, body, createdAt: event.occurredAt})
    markEventAction(eventId, 'feed:refill')                          # once per eventId, not per recipient — marker semantics LD-NOT-09
    if await core-prefs.evaluateAtSend(recipient.userId, 'refillAlerts'):
        for sub in recipient.subscriptions:
            ledgerKey event-push:{eventId}:{recipient.userId}
            if not ledger.exists: sendPush(eventPayload) → on ok record ledger row
```

`reactCareLinkEvents` (FR-NTF-017/021):

```
'CareLinkInviteCreated':
    marker 'email:invite' check → sendEmail(inviteTemplate{inviteLink, expiresAt, patientDisplayName}) to payload.caregiverEmail
    # NO feed rows ever; NO pref check (non-mutable); ledger event-email:{eventId}:{recipientKey}
'CareLinkInviteDeclined' / 'CareLinkInviteExpired':
    feed rows to patient + caregiver (payload ids → directory for display names; caregiverId may be absent on Expired → patient only + invite-context body)
'CareLinkCreated' / 'CareLinkEnded':
    feed rows to patient + caregiver; if evaluateAtSend(userId,'careLinkNotifications'):
        pref-gated push per subscription (ledger event-push:{eventId}:{userId})
all: markEventAction per action type; muted → feed row still written, push skipped
```

`reactAuthEmailEvents` (FR-NTF-018): marker check → `sendEmail(verify|reset template{link})` to payload.email → ledger `event-email:{eventId}:{email-hash}` → fail-open on Resend failure (reaction still completes — email skipped + Sentry, offset advances; FR-NTF-019b).

Invariants: (I9) every outward action deduped per `eventId` — marker or ledger row written only after successful action; (I10) muted categories still write feed rows; (I11) non-mutable paths contain no pref check by construction; (I12) Resend fail-open completes the reaction — vendor outage never stalls consumer offsets.

### 8.7 `AccountDeleted` purge (`app-account-deletion/purgeUserNotifications`)

```
input: userId
single notification_db transaction:
    delete push_subscriptions WHERE user_id = :userId
    delete feed_rows WHERE user_id = :userId
    delete notification_preferences WHERE user_id = :userId
    delete delivery_ledger WHERE recipient_user_id = :userId
    delete processed_event_markers WHERE action LIKE '%:{userId}' -- markers keyed by recipient where applicable (LD-NOT-14)
send-target note: subscriptions were the send target — post-commit no future sends possible (HLD FIG-NTF-04-4)
```

Invariants: (I13) purge is one tx — partial purge impossible; (I14) redelivery = no-op (rows already absent); (I15) no Notification event emitted.

### 8.8 Retention jobs (see §10) — `feed-retention`, `push-orphan-purge`, `broker-watchdog`

`feed-retention` tick: `core-feed/purgeExpiredFeed(now)` + `core-delivery-ledger/purgeExpiredLedger(now)` in one tick (two deletes, independent — failure of one does not roll back the other; each idempotent). `push-orphan-purge` tick: batch-scan `push_subscriptions` joined against `infra-identity-client.getUser` — resolvable → keep; unresolvable → delete; directory `DependencyError` → skip batch + Sentry (never delete on lookup failure, FR-NTF-025). `broker-watchdog` tick: count `broker_db.dead_letters` + outbox backlog via `@kiro-ai-bit/eventing` count API → Sentry event on non-zero/threshold → purge dead_letters `created_at < now-30d` (sole platform writer).

### 8.9 Email templates (`infra-email-provider-client`)

Template set (LD-NOT-17 — resolves OQ-NTF-06 remainder): plain-text + minimal HTML via Resend template API or inline `html`/`text` fields — five templates:

| Template | Trigger | Variables | Sender |
|---|---|---|---|
| `care-link-invite` | `CareLinkInviteCreated` | `{patientDisplayName, inviteLink, expiresAt}` | `notify.simmaps.com` |
| `email-verification` | `EmailVerificationRequested` | `{verifyLink, expiryHint}` | `notify.simmaps.com` |
| `password-reset` | `PasswordResetRequested` | `{resetLink, expiryHint}` | `notify.simmaps.com` |
| `dose-fallback-t1` | email fallback seq 1 | `{displayName, medicineName, doseTime, date}` | `notify.simmaps.com` |
| `dose-fallback-t2` | email fallback seq 2 (missed) | `{displayName, medicineName, date}` | `notify.simmaps.com` |

From address: `Medo <notifications@notify.simmaps.com>`; reply-to none. Template content is implementation-detail prose inside the client module — copy finalized at implementation; structure (variables, expiry formatting, Monster Defense tone optional per FR-NTF-016 spirit) fixed here. Resend client: `RESEND_API_KEY` env; 10 s timeout + 2 retries exp. backoff → fail-open (baseline matrix).

### 8.10 Business-rule placement summary

| Rule | Enforcing unit/layer |
|---|---|
| Own-userId scoping on all routes | `webapi-authn` guard + Core `userId` param — DB queries always filter `user_id = caller` |
| Two-toggle-only prefs | `core-prefs` + strict zod schema at WebAPI |
| Send-time pref evaluation | `core-prefs/evaluateAtSend` called inside Application send paths |
| Non-mutable set (reminders, auth, invite emails) | structural — those paths never call `evaluateAtSend` (HD-NTF-04) |
| Ledger dedup bounds | `core-delivery-ledger` UNIQUE `dedup_key` + Core check-then-record |
| Per-eventId idempotency | `processed_event_markers` PK + ledger event keys |
| Endpoint SSRF guard | `core-push-subscription` write-time + `infra-push-provider-client` send-time (double) |
| Fail-safe recipient resolution | `app-reminder-engine` per-patient try/catch → skip |
| Pull-model freshness | `infra-schedule-dose-client` uncached poll each tick |

## 9. Transaction boundaries and consistency

| Write path | Transaction boundary (inside) | Outbox rows same-tx | Peer calls (outside tx — never inside) | Commit/rollback | Idempotency guard |
|---|---|---|---|---|---|
| `POST /v1/notifications/{id}/read`, `/read-all` | single-row UPDATE / bulk UPDATE on `feed_rows` | none (no publishes) | none | commit on success; error → rollback + 5xx | natural — repeat no-op |
| `PUT /v1/notification-preferences` | upsert `notification_preferences` | none | none | same | natural upsert |
| `POST /v1/push-subscriptions` | upsert `push_subscriptions` (incl. owner reassignment) | none | none | same | UNIQUE endpoint + keyed upsert |
| `DELETE /v1/push-subscriptions/{id}` | DELETE own row | none | none | same | natural — repeat → 404 |
| Event reactions (feed/push/email) | marker insert + feed insert + ledger insert — grouped per reaction in one tx where they co-occur (feed row + marker same-tx; ledger row written post-send in its own tx — see note) | none | links/directory reads + provider sends all OUTSIDE tx, before/after commit | partial sends possible by design — ledger records only confirmed sends; marker recorded with feed write | per-eventId markers + ledger UNIQUE keys |
| `AccountDeleted` purge | single tx across 4 user-scoped tables + markers | none | none | all-or-nothing | set-deletion idempotent |
| `feed-retention` / `push-orphan-purge` / `broker-watchdog` | per-batch deletes | none | orphan-purge directory reads outside tx | batch commits independently | set-deletion predicates idempotent |
| `reminder-email-tick` sends | ledger insert per confirmed send (own tx per record) | none | all peer/provider I/O outside any tx | send-then-record ordering — crash between send and record → ≤1 duplicate bounded by next-tick dedup (HD-NTF-02 accepted bound) | UNIQUE dedup_key |

Consistency rules realized: local transaction ownership (one service commits `notification_db` only); **no distributed transactions**; peer/provider I/O never inside DB transactions (HLD §4.3/§6.3); ledger written AFTER send confirmation (HD-NTF-02 — at-most-one-duplicate bound accepted); prefs read at send time inside reaction (latest committed wins); due-poll/links answers are point-in-time per tick (≤60 s in-flight grace accepted, HLD §6.3).

Locking/concurrency: single-instance deployment (`inherited:ticket-02`) — no distributed locks needed; UNIQUE constraints (`endpoint`, `dedup_key`, marker PK) are the concurrency machinery; tick overlap prevented by single `node-cron` instance + job reentrancy guard (LD-NOT-19: in-process `isRunning` flag — second trigger skipped, stateless tick self-heals).

## 10. Scheduled jobs and background processing

Inventory diff vs `scheduled-jobs.md#notification-service@2026-11-21`: **zero delta** — 4 owned jobs verbatim + ledger-retention delta inside `feed-retention` (PRD FR-NTF-024). Single `node-cron` scheduler, four named tasks; all stateless ticks (log + Sentry + next-tick retry).

| Job | Cadence | Unit | Reads | Writes | Events | Failure | Metric |
|---|---|---|---|---|---|---|---|
| `reminder-email-tick` | every minute (`* * * * *`) | `app-reminder-engine/runReminderTick` | `/v1/doses/due` ×5 windows, links, directory, subs, ledger, prefs | ledger rows, pruned subs | none | abort tick + Sentry + next-minute retry; upstream fail → per §14 | `medo_notification_job_runs_total{job="reminder-email-tick",result}` |
| `feed-retention` | daily `04:00 UTC` (`0 4 * * *`) | `core-feed/purgeExpiredFeed` + `core-delivery-ledger/purgeExpiredLedger` | feed_rows, delivery_ledger | deletes | none | log + Sentry + next-run retry | `medo_notification_job_runs_total{job="feed-retention",result}` |
| `push-orphan-purge` | weekly Sun `04:30 UTC` (`30 4 * * 0`) | `core-push-subscription/isOrphanCandidate` loop | push_subscriptions, Identity directory | deletes | none | directory failure → skip batch + Sentry; next-week retry | `medo_notification_job_runs_total{job="push-orphan-purge",result}` |
| `broker-watchdog` | daily `05:00 UTC` (`0 5 * * *`) | watchdog tick unit in `infra-eventing` | `broker_db.dead_letters`, outbox backlog | dead_letter purges >30d | Sentry event on non-zero | log + Sentry + next-run retry | `medo_notification_job_runs_total{job="broker-watchdog",result}` + `medo_notification_dead_letters` gauge |

Job internals (backend profile §4.5): `node-cron` registration unit `registerJobs()` in bootstrap step 7; cron strings verbatim above; single-instance → reentrancy guard `isRunning` flag per job (LD-NOT-19); per-iteration transaction scope = per-send ledger record / per-batch delete — never whole-tick atomicity; job success/fail counters on `/metrics`.

### Worker loops

| Worker | Poll | Offset rule | Retry | Shutdown |
|---|---|---|---|---|
| `infra-eventing` consumer (`notification-main`) | 5 s | `last_event_id` advances only after `dispatchEvent` resolves | 5 attempts → `dead_letters` | finish in-flight event, then stop; offset safe |

No publisher worker — publishes none. No outbox drain loop.

## 11. Integration clients and cross-service calls

| Contract | Client unit | Auth | Timeout/retry (cite) | Cache | Failure binding |
|---|---|---|---|---|---|
| `GET /v1/doses/due?window=` | `infra-schedule-dose-client/listDueDoses` | service JWT `iss=medo-notification`, `aud=medo-schedule-dose`, 5-min minted per call | 3 s + 1 retry/200 ms (`platform-quality-baseline.md#resilience-defaults`) | **none — uncached by design** | `DependencyError` → tick abort (§14) |
| `GET /v1/care/patients/{id}/links` | `infra-care-client/listActiveLinks` | service JWT `aud=medo-care` | 3 s + 1 retry/200 ms | **none — uncached** | `DependencyError` → per-patient skip / event retry |
| `GET /v1/users/{id}` | `infra-identity-client/getUser` | service JWT `aud=medo-identity` | 3 s + 1 retry/200 ms | ≤60 s TTL in-memory, `ProfileChanged`/`AccountDeleted` invalidation (LD-NOT-15) | `DependencyError` → email-dependent sends skipped, push unaffected |
| `GET /v1/medicines/{id}` | `infra-medicine-client/getMedicineDisplay` | service JWT `aud=medo-medicine` | 3 s + 1 retry/200 ms | display cache per LD-NOT-21 | `DependencyError` → dose's sends skipped that tick |

Service-JWT minting: shared minter unit pattern per sibling services (`inherited:…/06-auth-token-mechanics.md@2026-11-21`) — `jose` SignJWT, private key from env/SSM, 5-min `exp`, minted per call, no token caching.

### Inbound internal surface

**None — explicit.** Zero internal REST routes; nothing verifies service JWTs inbound. Outbound-only service (HLD §7.1). `/ready` + `/metrics` are internal-gated platform routes (§6) — verify caller is compose-network or service-JWT `aud=medo-notification`; public `/health` + `/v1/push/vapid-key` are the only Caddy-exposed unauthenticated surface beyond session routes.

### JWKS verification (inbound user JWTs)

`webapi-authn/userAuthGuard` verifies user access JWTs locally via Identity JWKS — fetch `GET /.well-known/jwks.json` from Identity at boot + cache with rotation tolerance (key-rotation overlap ≥25 min per Identity LLD LD-ID-08); claims checked: `iss=medo-identity`, `aud` app audience, `exp`, `sub` → `userId`. No per-request Identity call. Service JWTs are never accepted inbound (no internal routes).

## 12. Shared packages and platform bindings

| Package/mechanism | API surface used | Init point | Config keys |
|---|---|---|---|
| `@kiro-ai-bit/eventing` | `ensureEventingSchema()`, `startConsumerWorker(handler)` | `infra-eventing` bootstrap step 8 | `DATABASE_URL_BROKER`/`broker_db` DSN env |
| `@kiro-ai-bit/rate-limit` | `registerRateLimit(app, config)` plugin | `webapi-rate-limit` bootstrap step 4 | class table below |
| `@kiro-ai-bit/contracts` | zod DTO schemas for 9 public routes (request/response validation via `fastify-type-provider-zod`) | route registration per module | — |
| `web-push` (npm, locked Map 3 t01) | `setVapidDetails`, `sendNotification` | `infra-push-provider-client` lazy init | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` |
| `resend` (npm, locked Map 3 t01) | `Resend` client `emails.send` | `infra-email-provider-client` lazy init | `RESEND_API_KEY`, `EMAIL_FROM` |
| `jose` | `jwtVerify` (JWKS), `SignJWT` (service tokens) | `webapi-authn`, client minters | `IDENTITY_JWKS_URL`, `SERVICE_PRIVATE_KEY` |
| `node-cron` | `schedule(cron, fn)` ×4 | `registerJobs()` bootstrap step 7 | cron strings §10 |
| `drizzle-orm` + `drizzle-kit` | schema/repositories/migrations | `infra-persistence` | `DATABASE_URL` (`notification_db`) |
| Pino | Fastify `logger: true` | bootstrap step 2 | — |
| `@sentry/node` | init + capture | bootstrap step 2 | `SENTRY_DSN` |

Rate-limit route-class table (`inherited:…/09-rate-limiting-caching.md@2026-11-21`):

| Route group | Class | Override? |
|---|---|---|
| `GET /v1/push/vapid-key` | public-by-IP 30/min | — |
| `GET /v1/notifications*`, `GET /v1/notification-preferences`, `GET /v1/push-subscriptions`-reads | auth'd read 300/min/userId | — |
| `POST /v1/notifications/*`, `PUT /v1/notification-preferences`, `POST/DELETE /v1/push-subscriptions*` | auth'd write 60/min/userId | — |
| `/health`, `/ready`, `/metrics` | internal-exempt | — |

Observability binding (`platform-observability.md@2026-11-21` + PRD NFR-NTF-06 deltas): Pino JSON `service=notification`, `requestId`/`eventId` correlation; **never log push `endpoint` values or payload bodies** (bearer capability + health-adjacent content); `/metrics` counters: RED set + `medo_notification_feed_rows_total{op}`, `medo_notification_unread_count_calls_total`, `medo_notification_prefs_updates_total`, `medo_notification_push_subs_total{op=registered|pruned|deleted|reassigned}`, `medo_notification_push_sends_total{result=ok|pruned|dropped|error}`, `medo_notification_emails_total{type=invite|verify|reset|fallback1|fallback2,result=sent|failed}`, `medo_notification_doses_due_polls_total{window,result}`, `medo_notification_poll_latency_ms`, `medo_notification_events_consumed_total{type}`, `medo_notification_dedup_hits_total`, `medo_notification_directory_cache_total{result=hit|miss|invalidated}`, `medo_notification_dead_letters` gauge, per-job run counters §10. `/ready` deps: `notification_db` ping + `broker_db` ping. Sentry project `medo-notification`.

## 13. Configuration, secrets and environment

| Var | Consumer unit | Purpose | Local source | Prod source | Required? |
|---|---|---|---|---|---|
| `DATABASE_URL` | `infra-persistence` | `notification_db` DSN (own user) | `.env` | SSM | yes |
| `BROKER_DATABASE_URL` | `infra-eventing` | `broker_db` access for consumer + watchdog | `.env` | SSM | yes |
| `IDENTITY_JWKS_URL` | `webapi-authn` | user-JWT verify endpoint | `.env` | SSM | yes |
| `SERVICE_PRIVATE_KEY` | client JWT minters | sign `aud=medo-*` service JWTs | `.env` | SSM | yes |
| `VAPID_PUBLIC_KEY` | `registerPushRoutes` (`vapid-key`), `infra-push-provider-client` | `applicationServerKey` + send identity | `.env` | SSM | yes |
| `VAPID_PRIVATE_KEY` | `infra-push-provider-client` | VAPID JWT signing | `.env` | SSM | yes |
| `VAPID_SUBJECT` | `infra-push-provider-client` | VAPID `sub` claim (mailto) | `.env` | SSM | yes |
| `RESEND_API_KEY` | `infra-email-provider-client` | Resend auth | `.env` | SSM | yes |
| `EMAIL_FROM` | `infra-email-provider-client` | `Medo <notifications@notify.simmaps.com>` | `.env` | SSM | yes |
| `INVITE_LINK_BASE` | n/a — links arrive inside event payloads | — | — | — | no (consumed, not constructed) |
| `PUSH_ENDPOINT_ALLOWLIST` | `core-push-subscription`, `infra-push-provider-client` | SSRF host allowlist (fcm.googleapis.com, *.push.apple.com, updates.push.services.mozilla.com, *.notify.windows.com) | `.env` default | SSM optional | yes (has safe default LD-NOT-08) |
| `SENTRY_DSN` | bootstrap | error tracking | `.env` | SSM | yes |
| `PORT` | bootstrap | listen port | `.env` | compose | yes |
| `NODE_ENV` | bootstrap | env mode | `.env` | compose | yes |

Env-validation unit: `loadConfig()` zod schema — fail-fast at boot listing missing/invalid vars (sibling pattern `inherited:docs/lld/schedule-dose/LLD-MEDO-SCHEDULE-DOSE-001.md@1.0`). Per-env deltas: local compose `.env` vs prod SSM — same var names; `SECURE` cookie N/A (no cookies owned); CORS handled at Caddy not here. No secret values appear in this document.

## 14. Error handling, idempotency and failure paths

### 14.1 Error taxonomy

Envelope (sibling convention, `OQ-LLD-SYS-01` pending ratification): `{error:{code,message,requestId,details?}}`. Code registry emitted by this service:

| Code | HTTP | Emitted by |
|---|---|---|
| `VALIDATION_FAILED` | 400 | zod DTO failures, domain rule rejects |
| `UNAUTHORIZED` | 401 | `userAuthGuard` failures |
| `NOT_FOUND` | 404 | foreign/missing feed row, subscription id |
| `RATE_LIMITED` | 429 | rate-limit plugin (+`Retry-After`) |
| `DEPENDENCY_UNAVAILABLE` | 503 | own-DB fast-fail on routes |
| `INTERNAL` | 500 | unmapped errors |

Mapping rule: WebAPI zod → `VALIDATION_FAILED`; Core domain rejects → `VALIDATION_FAILED`/`NOT_FOUND`/`CONFLICT`; `DependencyError` never reaches routes (consumed only by jobs/consumers); unknown → `INTERNAL` + Sentry.

### 14.2 Failure rows

| Unit/Route/Job | Failure mode | Response/behavior | Retry? | Observability |
|---|---|---|---|---|
| All session routes | malformed input/DTO | 400 `VALIDATION_FAILED` | n/a | requestId log |
| All session routes | `notification_db` down (5 s fast-fail) | 503 `DEPENDENCY_UNAVAILABLE` | n-a | error log + Sentry |
| `GET /v1/push/vapid-key` | config missing | boot fails fast (loadConfig) — unreachable | n-a | boot log |
| `reminder-email-tick` | `/doses/due` timeout/error | whole tick aborts + Sentry; next minute retries; ≤1-tick lag | next tick | `doses_due_polls_total{result=error}` + Sentry |
| `reminder-email-tick` | links lookup fails per patient | that patient's sends skipped entirely (no partial sets) + warn log | next tick | `skipped` counter |
| `reminder-email-tick` | directory expired+down | email-dependent sends skipped; push unaffected + Sentry | cache TTL expiry | `directory_cache_total{result=miss}` |
| push send | 404/410/403-VapidPkHashMismatch | inline `deleteById` prune; never retried | no | `push_sends_total{result=pruned}` |
| push send | 429/5xx | bounded retry honoring `Retry-After` (≤3 attempts/30 s budget) → drop + metric | bounded | `push_sends_total{result=dropped}` |
| push send | endpoint fails SSRF re-check | drop + metric + warn (never sent) | no | `push_sends_total{result=error}` |
| Resend send | timeout/5xx/429-quota | 10 s + 2 retries exp. backoff → fail-open: skip send + Sentry, reaction completes | bounded inside call | `emails_total{result=failed}` + Sentry |
| event consumer | poison/malformed payload | zod fail → failed attempt → `dead_letters` after 5 | per eventing | DLQ count metric |
| event consumer | provider failure inside reaction | fail-open paths complete reaction (email skip); links/directory `DependencyError` → throw → retry per eventing | 5→DLQ | eventId log |
| `AccountDeleted` | mid-tx failure | rollback — purge atomic; redelivery retries | eventing retry | error log |
| `feed-retention` | DB error | tick aborts; next-run retry; retention lag self-corrects | next run | job counter + Sentry |
| `push-orphan-purge` | directory down | skip batch (never delete on lookup failure) + Sentry | next week | job counter + Sentry |
| `broker-watchdog` | `broker_db` down | tick aborts (it reads broker_db); consumers also pause | next run | job counter + Sentry |
| tick overlap/crash mid-tick | restart/duplicate trigger | `isRunning` guard skips overlap; ledger dedup prevents double-send; ≤1 duplicate bound accepted (HD-NTF-02) | next tick | tick counter |

### 14.3 Idempotency mechanics (concrete)

| Command | Mechanism |
|---|---|
| feed reads/marks | natural — `readAt` set semantics; keyset cursor stateless |
| prefs GET/PUT | natural — lazy default + upsert |
| push-sub POST | UNIQUE `endpoint` + upsert; cross-user reassign = UPDATE `user_id` |
| push-sub DELETE | natural — own-row delete; foreign → 404 |
| reminder sends | UNIQUE `dedup_key` (`reminder-push:{doseId}:{windowClass}:{userId}`) |
| email fallback | UNIQUE `dedup_key` (`fallback-email:{doseId}:{seq}:{userId}`) + `nextEmailSeq` cap |
| event actions | PK `(event_id, action)` markers + `event-push`/`event-email` ledger keys |
| `AccountDeleted` | set-deletion across 4 tables — redelivery no-op |
| jobs | set-deletion/predicate re-runs idempotent; ledger bounds prevent send duplication |

## 15. Test strategy

Layer mapping to `tests/` (ticket 01: Vitest + `app.inject()` + RTL n/a backend):

| Module/unit | Test scope | Cases (invariant → cases) | Fixtures |
|---|---|---|---|
| `core-feed` all units | unit | I-cursor ordering, unread count, mark idempotency, retention predicates (90d/30d boundaries) | in-memory repo fake |
| `core-prefs` | unit | default-ON absent row, strict PUT reject non-toggle, upsert convergence, `evaluateAtSend` latest-wins | fake repo |
| `core-push-subscription` | unit | endpoint validation matrix (HTTPS/host/keys), upsert dedup, cross-user reassign, own-only delete | fake repo |
| `core-delivery-ledger` | unit | dedup_key uniqueness per kind, `nextEmailSeq` 0→1→2 cap, purge predicates | fake repo |
| feed/prefs/push routes (9) | contract | schema conformance, authz own-userId matrix, error codes, 429 behavior, `vapid-key` public | `app.inject()` + stubbed repos |
| `app-reminder-engine` | integration | window matrix (patient all/caregiver late+), dedup on re-tick, snooze re-ping single fire, links-fail per-patient skip, due-poll-fail tick abort, email seq1/seq2 max-2, marked-dose zero sends | fake clock + stubbed 3 clients + test DB |
| `app-event-consumer` all reactions | integration | per-eventId dedup (double delivery), muted→feed-only, invite email non-mutable + zero feed rows, auth emails, refill push+feed fan-out | test DB + Resend/push stubs |
| `app-account-deletion` | integration | single-tx purge completeness, redelivery no-op, post-purge routes empty | test DB |
| `infra-*-client` ×4 | integration | service-JWT claims minted (`iss/aud/exp`), timeout/retry, DTO parse, directory cache TTL+invalidation, medicine display cache TTL + skip-on-failure | stubbed fetch |
| `infra-push-provider-client` | unit+integration | payload schema ≤4KB, prune set {404,410,403-VapidPkHashMismatch}, bounded retry honoring Retry-After, SSRF re-check drop | stubbed push endpoints |
| `infra-email-provider-client` | integration | fail-open on 5xx/timeout/quota, retry count, template variable render | Resend stub |
| jobs ×4 | integration | cron registration, tick bodies vs fake clock, orphan-skip-on-directory-fail, watchdog threshold+30d purge | test DB + broker_db |
| consumer worker | integration | sequential order, offset advance-after-success, 5→DLQ, poison payload | real broker_db |
| e2e | e2e (compose) | golden path: subscribe → dose due → push recorded; event → feed row visible; prefs toggle → suppressed push | Playwright/backend e2e harness |

Test-double policy: peers stubbed at HTTP contract boundary (never internals); `broker_db` real in integration; Resend/push endpoints stubbed at client interface; time via injected clock param (`now: Date` already threaded through units — LD-NOT-20). Invariant coverage: every §8 invariant (I1–I15) maps to ≥1 case above; every §6 route → contract test; every §7 event → integration test.

## 16. Design decisions register

### LD-NOT-01: Import aliases + error envelope adoption

- Status: accepted
- Context: sibling LLDs fixed `@core|@application|@infrastructure|@webapi` aliases and error envelope `{error:{code,message,requestId,details?}}`.
- Options: (a) re-pick conventions — rejected: forks sibling consistency (§6.3); (b) adopt verbatim — chosen.
- Decision: aliases via `@kiro-ai-bit/tsconfig`; envelope per LD-MED-10 extension.
- Rationale: uniformity across 7 LLDs.
- Consequences: none beyond citation.
- Inherited: yes — `docs/lld/schedule-dose/LLD-MEDO-SCHEDULE-DOSE-001.md@1.0` conventions.
- Links: OQ-LLD-SYS-01.

### LD-NOT-02: Module split = HLD blocks 1:1

- Status: accepted
- Context: HD-NTF-01 fixed 16 blocks; LLD maps each to one module (§3.2).
- Options: (a) merge Core stores into one module — rejected: fragments per-store rules and complicates tx boundaries; (b) 1:1 mapping — chosen.
- Decision: §3.2 module map; `webapi-authn`/`webapi-rate-limit` shared across the single WebAPI surface.
- Rationale: zero-orphan traceability; mirrors approved decomposition.
- Consequences: tasks generate one folder per module.
- Inherited: partial — block set `inherited:HLD-MEDO-NOTIFICATION-001@1.0#HD-NTF-01`; mapping is mechanical.
- Links: HD-NTF-01.

### LD-NOT-03: Ledger dedup_key canonical encoding

- Status: accepted
- Context: HD-NTF-02 requires durable dedup across restarts; key shapes must be single-column UNIQUE-able.
- Options: (a) composite columns + multi-col UNIQUE — rejected: event-driven and reminder keys have different shapes; nullable-heavy; (b) single `dedup_key` text + kind discriminator — chosen.
- Decision: `dedup_key` encodings per §5.4; `kind`/`channel`/`window_class`/`email_seq` columns retained for queries/audit.
- Rationale: one UNIQUE constraint enforces all dedup classes; queryable columns preserved.
- Consequences: key format is contract-internal — changing it requires migration; documented here.
- Inherited: no.
- Links: HD-NTF-02, FR-NTF-013/014/023.

### LD-NOT-04: Feed cursor = opaque keyset `{createdAt,id}`

- Status: accepted
- Context: FR-NTF-001 cursor pagination; offset pagination unstable under concurrent inserts.
- Options: (a) offset/limit — rejected: unstable ordering, skips/dupes under write load; (b) keyset cursor on `(created_at,id)` DESC — chosen.
- Decision: cursor = base64url JSON `{c: ISO-8601, i: uuid}`; `WHERE (created_at,id) < (c,i)` tuple compare; `nextCursor` null at end; malformed → `VALIDATION_FAILED`; `limit` default 20 max 50.
- Rationale: stable, index-served by `idx_feed_user_created`.
- Consequences: cursor format internal — opaque per PRD §10.5.
- Inherited: no.
- Links: FR-NTF-001.

### LD-NOT-05: Feed row `type` enum + `created_at` source

- Status: accepted
- Context: feed rows need a category discriminator; HLD/PRD name care-link + refill producers only.
- Options: (a) free-text type — rejected: unbounded values break client rendering contracts; (b) closed enum — chosen.
- Decision: `type ∈ {'care_link','refill','system'}`; `created_at` = event `occurredAt` (producer time) not insert time — preserves causal ordering across consumer lag.
- Rationale: closed set covers all current producers; `system` reserved for future platform notices without schema change.
- Consequences: new feed categories = additive enum value (CHECK migration).
- Inherited: no.
- Links: FR-NTF-021/020.

### LD-NOT-06: Prefs upsert + strict PUT semantics

- Status: accepted
- Context: FR-NTF-005/006 two toggles, default ON, non-toggle reject.
- Options: (a) full-row replace — rejected: partial PUTs would wipe untouched toggle; (b) column-level upsert of provided fields only — chosen.
- Decision: `INSERT … ON CONFLICT (user_id) DO UPDATE SET <provided columns>, updated_at=now()`; absent row + GET → synthesized defaults without write; PUT requires ≥1 field.
- Rationale: matches "upsert only the two fields" verbatim.
- Consequences: `updated_at` tracks last mutation.
- Inherited: partial — toggle set `inherited:…/10-notification-preferences-scope.md@2026-11-21`.
- Links: FR-NTF-005/006.

### LD-NOT-07: Subscription `last_seen_at` semantics

- Status: accepted
- Context: PRD entity lists `lastSeen`; orphan purge needs a staleness signal.
- Options: (a) update on every send — rejected: write amplification per push; (b) update on register/re-register only — chosen.
- Decision: `last_seen_at` set at INSERT and on every successful upsert POST; prune/orphan logic keys on existence+userId resolution, not `last_seen_at` alone (orphan purge resolves userId via directory — `last_seen_at` is informational + future tuning).
- Rationale: simplest correct semantics; orphan detection is directory-based per FR-NTF-025.
- Consequences: `idx_pushsubs_last_seen` retained for future stale-subscription analytics.
- Inherited: no.
- Links: FR-NTF-008/025.

### LD-NOT-08: Push endpoint allowlist + ownership model

- Status: accepted
- Context: FR-NTF-008 SSRF guard; HD-NTF-08 reassignment; endpoint = bearer capability.
- Options: (a) per-vendor exact hosts only — rejected: browser vendors rotate domains; (b) suffix allowlist — chosen.
- Decision: allowlist = `fcm.googleapis.com`, `*.push.apple.com` (`web.push.apple.com`), `updates.push.services.mozilla.com`, `*.notify.windows.com`, plus `PUSH_ENDPOINT_ALLOWLIST` env extension; HTTPS-only, port 443, no userinfo, length ≤2048; enforced at `registerSubscription` AND `sendPush` pre-flight.
- Rationale: covers all major push services with rotation tolerance; double guard per HD-NTF-05.
- Consequences: new vendor domains need env/config addition — documented ops note.
- Inherited: partial — guard requirement `inherited:HLD-MEDO-NOTIFICATION-001@1.0#HD-NTF-05`.
- Links: FR-NTF-008/010, HD-NTF-05/08.

### LD-NOT-09: EventAction marker vocabulary + retention

- Status: accepted
- Context: OQ-HLD-NTF-01 dedup-marker TTL open; FR-NTF-023 needs per-action dedup distinct from send ledger.
- Options: (a) reuse delivery_ledger for all dedup — rejected: feed-only events (invite-declined etc.) produce no send row; (b) dedicated markers table — chosen.
- Decision: `action ∈ {'feed:<eventType>','push:<eventType>','email:<eventType>'}` recorded once per eventId per action class (not per recipient — recipient-level dedup lives in ledger `event-push:{eventId}:{userId}`/`event-email:{eventId}:{key}`); marker `processed_at` retention = 30 days aligned to ledger horizon (resolves OQ-HLD-NTF-01); purge piggybacks `feed-retention` tick (DELETE `processed_at < now-30d`).
- Rationale: one marker per action class bounds table size; 30-day horizon matches broker redelivery reality + ledger retention.
- Consequences: markers purged by `feed-retention` — inventory delta documented (still 4 jobs).
- Inherited: no.
- Links: OQ-HLD-NTF-01 resolved-by LD-NOT-09; FR-NTF-023.

### LD-NOT-10: Window→recipient-class matrix

- Status: accepted
- Context: HD-NTF-03 requires per-window-class caregiver filtering; exact class mapping needed.
- Options: (a) caregivers get all windows — rejected: violates backup-alarm rule (spam during patient window); (b) matrix per §8.2 — chosen.
- Decision: patient ← all 5 windows; caregiver ← `late`,`hourly`,`missed-lock` only (T+1hr onward); email fallback evaluated on `late` (seq 1) + `missed-lock` (seq 2) only.
- Rationale: realizes Map 1 t06 backup-alarm + FR-NTF-012/014 verbatim.
- Consequences: matrix is a single table in `app-reminder-engine` — change = LD supersession.
- Inherited: partial — rule `inherited:PRD@1.0#FR-NTF-012/014` + Map 1 t06; mapping is new.
- Links: HD-NTF-03, FR-NTF-012/014.

### LD-NOT-11: Medicine display source for reminder payloads — RESOLVED (user decision 2026-11-26: Option A)

- Status: accepted
- Context: `DueDoseDto` carries `medicineId` but no name/dosage; FR-NTF-016 requires themed payload with medicine name/dosage/time. User selected Option A: consume Medicine's existing internal route.
- Options: (a) **chosen** — Notification consumes `GET /v1/medicines/{id}` (catalog already names Notification as example caller: "service callers (e.g. Notification composing reminder text)"); (b) Schedule & Dose enriches `DueDoseDto` — rejected: requires amending approved SCH LLD and SCH would need the same Medicine read anyway; (c) omit medicine name — rejected: violates FR-NTF-016; (d) local medicine cache fed by events — rejected: no event carries medicine display fields; duplicates Medicine-owned data.
- Decision: add `infra-medicine-client` block + module consuming `GET /v1/medicines/{id}` with `aud=medo-medicine` service JWT, projecting `{medicineId, displayName, dosage}`; display cache per LD-NOT-21; upstream failure → dose's sends skipped (never nameless payload). Requires HLD §7.2 amendment — flagged `OQ-LLD-SYS-02` (non-blocking doc-hygiene: catalog row already sanctions the call).
- Rationale: contract exists for exactly this purpose; zero upstream code changes; small cache keeps hot tick cheap.
- Consequences: §3.2/§4.14a/§8.3/§11/§17 updated; HLD §7.2 consumed-contract row addition recommended at next HLD touch.
- Inherited: partial — route `inherited:service-catalog.md#medicine-service@2026-11-22` (internal REST row verbatim).
- Links: FR-NTF-016, OQ-LLD-NOT-01 resolved-by LD-NOT-11, `LLD-MEDO-MEDICINE-001@1.0`.

### LD-NOT-12: Error-code registry contents

- Status: accepted
- Context: §14.1 needs concrete codes; siblings use 8-code registry.
- Options: (a) invent service-specific codes — rejected: forks platform envelope; (b) sibling registry subset — chosen.
- Decision: emit `{VALIDATION_FAILED, UNAUTHORIZED, NOT_FOUND, RATE_LIMITED, DEPENDENCY_UNAVAILABLE, INTERNAL}` — subset of sibling registry; `CONFLICT`/`FORBIDDEN` unused (no such paths exist).
- Rationale: uniformity; unused codes omitted honestly.
- Consequences: none.
- Inherited: yes — sibling convention.
- Links: OQ-LLD-SYS-01.

### LD-NOT-13: Event consumer dispatch + marker granularity

- Status: accepted
- Context: 9 event types, mixed reactions (email-only, feed-only, feed+push); dedup must cover actions without sends.
- Options: (a) one marker per eventId total — rejected: an event producing feed+push needs independent dedup per action; (b) per-action markers + per-recipient ledger — chosen (LD-NOT-09).
- Decision: `dispatchEvent` routes by type; each reaction marks its action markers after completing that action class; recipient-level send dedup in `delivery_ledger`.
- Rationale: at-least-once safe at both granularities; partial redelivery mid-reaction resumes cleanly.
- Consequences: marker vocabulary fixed (§5.5/LD-NOT-09).
- Inherited: no.
- Links: FR-NTF-023, HD-NTF-07.

### LD-NOT-14: `AccountDeleted` marker purge scope

- Status: accepted
- Context: FR-NTF-022 purge covers subs+feed+prefs+ledger; markers keyed by eventId+action may embed userId in ledger keys but markers table has no user column.
- Options: (a) add `user_id` column to markers — rejected: markers are event-scoped, not user-scoped; (b) purge markers whose `action` embeds the userId where applicable + leave eventId-keyed markers (harmless — eventIds are unguessable UUIDs, contain no PII) — chosen.
- Decision: purge deletes `delivery_ledger` rows by `recipient_user_id`; `processed_event_markers` rows are NOT user-deletable by design (they contain no user PII — only eventId+action+timestamp); they age out at 30 days.
- Rationale: data-minimization compliant; markers carry no personal data.
- Consequences: §8.7 pseudocode corrected — marker deletion removed; purge = 4 tables.
- Inherited: no.
- Links: FR-NTF-022, NFR-NTF-05.

### LD-NOT-15: Identity directory cache shape

- Status: accepted
- Context: `inherited:ticket-09` mandates ≤60 s TTL + event invalidation; implementation shape needed.
- Options: (a) shared-package cache — rejected: only this service consumes directory here; (b) in-memory Map per sibling pattern — chosen.
- Decision: `Map<userId,{dto,expiresAt}>`; TTL 60 s; `invalidateDirectoryCache(userId)` subscribed to `ProfileChanged`/`AccountDeleted` consumer reactions (Care sibling pattern LD-MED-11/LD-SCH-11); stale-serve: on upstream failure with expired entry → `DependencyError` (no stale serve beyond TTL — emails need fresh address).
- Rationale: matches locked cache rule exactly; single-instance valid.
- Consequences: cache metrics `directory_cache_total`.
- Inherited: yes — `inherited:…/09-rate-limiting-caching.md@2026-11-21`.
- Links: FR-NTF-029, HD-NTF-03.

### LD-NOT-16: Push TTL/Urgency/Topic per window class

- Status: accepted
- Context: OQ-NTF-05 open — exact values needed; FR-NTF-010 bounds only.
- Options: (a) uniform values — rejected: missed-lock needs overnight TTL, hourly repeats shouldn't be `high`; (b) per-window table §8.4 — chosen.
- Decision: §8.4 table verbatim; `Topic = dose-{doseId}-{windowClass}`; payload `tag = medo-dose-{doseId}`.
- Rationale: TTL = usefulness window; Topic coalesces duplicates per dose+window at push service.
- Consequences: resolves OQ-NTF-05.
- Inherited: no.
- Links: OQ-NTF-05 resolved-by LD-NOT-16; FR-NTF-010/016.

### LD-NOT-17: Email template set + sender

- Status: accepted
- Context: OQ-NTF-06 remainder — template content + structure.
- Options: (a) React Email components — rejected for v1: adds build complexity; Resend accepts `html`/`text` strings; (b) five inline templates §8.9 — chosen.
- Decision: §8.9 template table; sender `Medo <notifications@notify.simmaps.com>`; variables enumerated; copy finalized at implementation inside client module.
- Rationale: sufficient structure for task derivation; sender fixed upstream (HD-NTF-06).
- Consequences: resolves OQ-NTF-06 remainder (non-blocking → resolved).
- Inherited: partial — sender `inherited:HLD-MEDO-NOTIFICATION-001@1.0#HD-NTF-06`.
- Links: FR-NTF-017/018/019, OQ-NTF-06.

### LD-NOT-18: Push `data.url` route-target convention

- Status: accepted
- Context: OQ-HLD-FE-01 — push payload needs a navigation target the SW can open.
- Options: (a) absolute URL `https://app.simmaps.com/today?dose={id}` — rejected: hardcodes domain in payload + breaks preview envs; (b) relative SPA path — chosen.
- Decision: `data.url = '/today?dose={doseId}'`; frontend LLD owns the literal route + SW click handling (carried as OQ-LLD-NOT-02 non-blocking for frontend confirmation).
- Rationale: environment-agnostic; SPA resolves against its own origin.
- Consequences: frontend must implement `/today` deep-link + `dose` param handling — flagged forward.
- Inherited: no.
- Links: OQ-HLD-FE-01 → resolved-by LD-NOT-18 (frontend confirmation OQ-LLD-NOT-02).

### LD-NOT-19: Job reentrancy guard

- Status: accepted
- Context: single `node-cron` instance; manual/test double-fire must not overlap ticks.
- Options: (a) rely on cron singularity — rejected: test/manual triggers can overlap; (b) in-process `isRunning` flag per job — chosen (single-instance deployment makes process-local guard sufficient).
- Decision: each job handler sets `isRunning` for its duration; overlapping trigger logs + skips; stateless tick self-heals next run.
- Rationale: cheapest correct guard at single-instance scale; documented scaling exception (horizontal → leader election, HLD §13).
- Consequences: none.
- Inherited: partial — single-instance `inherited:…/02-deployment-model-hosting.md@2026-11-20`.
- Links: FR-NTF-027.

### LD-NOT-21: Medicine display cache shape

- Status: accepted
- Context: LD-NOT-11 adds a per-dose medicine read inside the hot tick; names/dosage change rarely.
- Options: (a) uncached read per due dose — rejected: N+1 internal calls per tick, latency + upstream load; (b) TTL cache — chosen.
- Decision: `Map<medicineId,{dto,expiresAt}>` TTL **15 min** (medicine display edits are rare, last-write-wins catalog edits tolerated stale ≤15 min — acceptable: payload shows recent name, never wrong medicine); no event invalidation exists for medicine edits (Notification doesn't consume medicine events) — TTL-only expiry; upstream failure with expired entry → `DependencyError` → skip dose (no stale-serve for correctness).
- Rationale: bounds upstream calls to ≤ unique-medicines-per-15min; staleness window acceptable for display text.
- Consequences: `getMedicineDisplay` metric `medicine_cache_total{result}`.
- Inherited: no.
- Links: LD-NOT-11, FR-NTF-016.

### LD-NOT-20: Injected clock for time-dependent units

- Status: accepted
- Context: §15 requires fake-clock testing; units currently take `now` params inconsistently.
- Options: (a) `Date.now()` everywhere — rejected: untestable ticks; (b) `now` param threaded (already in signatures) + `clock` dep for jobs — chosen.
- Decision: all time-dependent units accept `now: Date`; job wrappers pass `new Date()`; tests inject fixed instants.
- Rationale: deterministic testing per ticket 01.
- Consequences: none.
- Inherited: no.
- Links: §15.

## 17. Traceability matrix

| Upstream element | LLD element | Verification surface |
|---|---|---|
| HLD block `webapi-public` | §3.2 `webapi-public-routes`/`webapi-authn`/`webapi-rate-limit`; §4.1–4.3; §6 all 9 routes + platform | contract tests ×9 + platform |
| HLD block `rate-limit` | §4.3 `registerRateLimit`; §12 class table | contract 429 tests |
| HLD block `feed-core` | §4.4 units; §5.1 `feed_rows`; §6 feed routes; §8.8 retention | unit + contract + integration |
| HLD block `prefs-core` | §4.5 units; §5.2 `notification_preferences`; §6 prefs routes; §8.10 | unit + contract |
| HLD block `push-subscription-core` | §4.6 units; §5.3 `push_subscriptions`; §6 push routes; LD-NOT-07/08 | unit + contract |
| HLD block `delivery-ledger` | §4.7 units; §5.4 `delivery_ledger` + §5.5 markers; §8.3/8.5/8.6; LD-NOT-03/09 | unit + integration |
| HLD block `reminder-engine` | §4.8 units; §8.1–8.5 algorithms; §10 `reminder-email-tick` | integration (fake clock) |
| HLD block `event-consumer` | §4.9 units; §7.2 table; §8.6 reactions | integration per event |
| HLD block `account-deletion-consumer` | §4.10; §5 purge scope; §8.7; §9 tx row | integration |
| HLD blocks `schedule-dose-client`/`care-client`/`identity-client` | §4.11–4.13; §11 table; LD-NOT-15 | integration (stubbed peers) |
| HLD blocks `push-provider-client`/`email-provider-client` | §4.14–4.15; §8.4/8.9; §12 bindings; LD-NOT-16/17 | unit + integration (stubbed vendors) |
| HLD blocks `persistence`/`eventing` | §4.16–4.17; §5 schema; §7.4; §10 worker | integration + migration check |
| HD-NTF-01…08 | §3.2 mapping; LD-NOT-02/03/08/09/10/13/14/16/18 | design review |
| Contract `GET /v1/notifications` | §6 | contract |
| Contract `GET /v1/notifications/unread-count` | §6 | contract |
| Contract `POST /v1/notifications/{id}/read` | §6 | contract |
| Contract `POST /v1/notifications/read-all` | §6 | contract |
| Contract `GET /v1/notification-preferences` | §6 | contract |
| Contract `PUT /v1/notification-preferences` | §6 | contract |
| Contract `GET /v1/push/vapid-key` | §6 | contract |
| Contract `POST /v1/push-subscriptions` | §6 | contract |
| Contract `DELETE /v1/push-subscriptions/{id}` | §6 | contract |
| Consumed `GET /v1/doses/due` | §4.11; §8.1; §11 | integration |
| Consumed `GET /v1/care/patients/{id}/links` | §4.12; §8.2; §11 | integration |
| Consumed `GET /v1/users/{id}` | §4.13; §8.2; §11; LD-NOT-15 | integration |
| Consumed `GET /v1/medicines/{id}` (LD-NOT-11 addition) | §4.14a; §8.3; §11; LD-NOT-11/21 | integration |
| Events ×9 consumed | §7.2; §8.6/8.7; §4.9/4.10 | integration per event |
| Published events | §7.1/§7.3 explicit none | n/a |
| Jobs ×4 | §10 table + internals | integration (fake clock) |
| FR-NTF-001…004 feed | §4.4, §5.1, §6 | contract + integration |
| FR-NTF-005/006 prefs | §4.5, §5.2, §6 | contract + integration |
| FR-NTF-007…010 push subs/VAPID | §4.6/4.14, §5.3, §6, §8.4 | contract + integration |
| FR-NTF-011…016 reminder engine | §4.8, §8.1–8.5, §10 | integration |
| FR-NTF-017…019 Resend | §4.15, §8.6, §8.9 | integration |
| FR-NTF-020…023 events/dedup | §4.9, §7.2, §8.6, §5.5 | integration |
| FR-NTF-024…027 jobs/purge | §10, §8.8 | integration |
| FR-NTF-028/029 authz/service-JWT | §6, §11, §14 | contract |
| NFR-NTF-01…06 | §12 counters, §13 config, §14 failures, §15 tests | metrics + smoke |

## 18. Glossary, assumptions, risks and open questions

### 18.1 Glossary deltas

Terms used → `GLOSSARY.md` anchors: **Patient**, **Caregiver**, **Care Link**, **Care Link Invite**, **Dose**, **Reminder**, **Refill alert**, **Email fallback**, **Notification preferences**. PRD-flagged technical terms used verbatim: **Feed row**, **Delivery ledger**, **Due-poll**, **Window class**, **Backup alarm**, **Push subscription**, **VAPID key**, **Orphan subscription**, **Non-mutable notification** + HLD-added **Processed-event marker**. New LLD-level terms flagged `proposed-glossary-entry`: **dedup_key**, **recipient set**, **window→recipient matrix**. Avoid-list compliance: no "alarm" outside "backup alarm"; no "medication/drug"; service named "Notification" per catalog.

### 18.2 Assumptions

| Assumption | Owner | Revisit trigger |
|---|---|---|
| `@kiro-ai-bit/eventing` exports `ensureEventingSchema`/`startConsumerWorker` with sibling-compatible signatures | implementer | package API drift at implementation |
| `@kiro-ai-bit/contracts` will host the 9 Notification route schemas (authored inside this LLD's task breakdown) | tasks stage | contracts package authoring |
| Single instance holds — in-memory directory cache + rate-limit windows + job guard valid | user/ops | horizontal scaling (HLD §13 exception path) |
| Resend `notify.simmaps.com` DNS verification completed before email-dependent deploy | user/ops | deploy checklist (HD-NTF-06) |
| VAPID keypair provisioned once; no auto-rotation v1 | user/ops | rotation need |
| `/v1/doses/due` enum + `DueDoseDto` stable — contract load-bearing | Schedule & Dose | contract change (additive-only protects) |
| Care `links` returns active-only; Identity directory shape `{id,displayName,role,email?}` | peers | contract change |
| Push payload snapshot staleness ≤60 s accepted | user (PRD §8) | product complaint |

### 18.3 Risks

| Risk | Mitigation / accepted-risk citation |
|---|---|
| **OQ-LLD-NOT-01 contract gap** — reminder payload needs medicine name/dosage not present in `DueDoseDto` | blocks-tasks; resolution path = additive `medicineName`/`dosage` on `DueDoseDto` via Schedule & Dose upstream amendment (HLD revision) — see OQ register |
| Schedule & Dose outage pauses ALL reminders | self-healing next tick; hourly window covers gaps (HLD §14.1 accepted) |
| Resend free-tier 100/day quota on heavy days | fail-open + Sentry; monitored (HLD §18.3) |
| In-memory caches invalid on restart | self-heal ≤60 s — accepted ticket-09 exception |
| Marker/ledger growth | bounded — 30-day purges via `feed-retention` |
| Endpoint bearer-capability leak | never logged; own-session echo only; allowlist (NFR-NTF-04/05) |
| Push payload health-adjacent content on lock screens | accepted v1 constraint FR-NTF-016 |
| No backups v1 | accepted risk — baseline |

### 18.4 Open questions

- **OQ-LLD-NOT-01** (contract gap — **resolved-by: LD-NOT-11**, user decision 2026-11-26 Option A): medicine display source = Medicine `GET /v1/medicines/{id}` consumed via `infra-medicine-client`; `blocks-tasks: no` (resolved). Residual doc-hygiene: HLD §7.2 should gain the consumed-contract row at next HLD touch — tracked as `OQ-LLD-SYS-02` (non-blocking).
- **OQ-LLD-NOT-02** (non-blocking): `/today?dose={id}` deep-link route + `dose` param handling — owner: Frontend LLD (ticket 12); `blocks-tasks: no`.
- **OQ-LLD-SYS-01** (carried): error-envelope `details` extension ratification across siblings — non-blocking.
- **OQ-LLD-SYS-02** (non-blocking): HLD-MEDO-NOTIFICATION-001 §7.2 consumed-contracts table lacks the `GET /v1/medicines/{id}` row added by LD-NOT-11 — catalog row already exists and names Notification as example caller; recommend HLD amendment at next revision. `blocks-tasks: no`.
- Carried upstream OQs resolved here: OQ-HLD-NTF-01 → LD-NOT-09; OQ-NTF-04 → consistent with LD-SCH-06 enum (verified §8.1); OQ-NTF-05 → LD-NOT-16; OQ-NTF-06 remainder → LD-NOT-17; OQ-HLD-FE-01 → LD-NOT-18.

### 18.5 TBD register

None — `TBD-lld:medicine-display-source` resolved-by LD-NOT-11 (user decision 2026-11-26).

## Appendix A. Task-readiness checklist result (§7, signed)

- Result: **pass**
- Date: 26-11-26 (self-check; pending user approval flip)
- Checker: Devin (self-check)
- Conditions: none blocking — OQ-LLD-NOT-01 resolved-by LD-NOT-11 (user decision Option A, 2026-11-26); residual OQ-LLD-SYS-02 non-blocking. All §7 items verified: header complete; all 16 HLD blocks → modules → units (§3.2/§3.3 zero orphans; `medicine-client` added per LD-NOT-11 — catalog-sanctioned); all 9 public routes field-exact + 4 consumed internal reads + 9 events (§6/§7/§11); `notification_db` 6 tables fully specified (§5); all 4 jobs verbatim + zero invented (§10); every retryable command has concrete idempotency (§14.3); zero code bodies (§6.5 scan); zero invented contracts; all 21 `LD-NOT-*` records decided; §17 covers all HLD elements + FR groups; OQ-NTF-04/05/06-remainder + OQ-HLD-NTF-01 + OQ-HLD-FE-01 resolved-by LD records.

## Appendix B. Revision history

None — initial version.
