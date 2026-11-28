---
hld_id: HLD-MEDO-NOTIFICATION-001
application: Medo
component: Notification
profile: backend-microservice
version: "1.0"
status: approved
author: Devin
approver: Sir Asim
approval_date: 23-11-26 09-08-22 UTC
upstream:
  prd: docs/prd/notification/PRD-MEDO-NOTIFICATION-001.md@1.0
  service_catalog: docs/contracts/service-catalog.md@2026-11-22
  frontend_map: docs/contracts/frontend-map.md@2026-11-22
  feature_list: docs/features/feature-list.md@2026-11-20
  architecture_standard: docs/architecture/MicroservicesApps-Architecture-Standard.md
  quality_baseline: docs/architecture/platform-quality-baseline.md@2026-11-21
  observability: docs/architecture/platform-observability.md@2026-11-21
  scheduled_jobs: docs/architecture/scheduled-jobs.md@2026-11-21
  glossary: GLOSSARY.md@2026-11-21
  locked_decisions: .scratch/medo-backend/issues/01-10 @2026-11-21; .scratch/medo-hld/issues/01-03 @2026-11-22/23
downstream: [LLD, tasks]
lld_readiness: pass
supersedes: none
superseded_by: null
---

# HLD-MEDO-NOTIFICATION-001: Notification Service — outbound messaging, in-app feed, and pull-model reminder engine

## 1. Document control header

Notification | backend-microservice | PRD-MEDO-NOTIFICATION-001@1.0 | approved

## 2. Design context and scope

### 2.1 Upstream PRD consumed

`PRD-MEDO-NOTIFICATION-001@1.0` (status: approved). Sections consumed by reference: §2 goals G-1…G-7 and non-goals NG-1…NG-10; §3 actors; §4 user stories US-NTF-01…08; §5 functional requirements FR-NTF-001…029 grouped 5.1 feed & preferences, 5.2 push subscriptions & VAPID, 5.3 reminder engine (pull model), 5.4 transactional email (Resend), 5.5 event consumption, purge & jobs; §6 NFRs NFR-NTF-01…06; §8 edge cases; §8.1 dependency failure behavior; §9 data requirements; §10 contract inventory; §7.5 boundary statement; §7.4 open questions OQ-NTF-04/05/06. No requirement text is restated here (cite-don't-copy, hld-standard §6.1).

### 2.2 Component place in system

The Notification Service is Medo's only outbound voice (`service-catalog.md#notification-service@2026-11-22`; PRD §7.5). It owns the stored per-user **feed** rows, the two-toggle **notification preferences** store, per-device **push subscriptions**, the **delivery ledger** enforcing send-once semantics, the pull-model **reminder engine** (`reminder-email-tick` — the service's only dose-state input is `GET /v1/doses/due`), Resend **transactional email**, and the remaining three embedded jobs (`feed-retention`, `push-orphan-purge`, `broker-watchdog`). It publishes **no** events — it is a pure consumer of the 9 subscribed event types plus three internal REST reads.

It does NOT own: dose state, schedules, outcome classification, missed-lock, or snooze semantics (Schedule & Dose — this service polls `/v1/doses/due` fresh each tick and stores nothing); medicine records, Doses Remaining, or refill-threshold detection (Medicine — this service only reacts to `RefillThresholdCrossed`); Care Link lifecycle, invites, or check-link authz (Care — this service consumes its events and reads `patients/{id}/links` for recipient mapping only); user accounts, profiles, credentials, or the directory of record (Identity — this service consumes its events and reads `GET /v1/users/{id}` for email/displayName resolution only); Harmony Points/theme (Gamification — never referenced); on-device local notification scheduling, Dexie, or service-worker rendering (combined frontend — server push is the backup channel with no handoff logic, Map 1 ticket 09).

### 2.3 Design goals

- DG-NTF-1: The reminder engine is a pure pull consumer — every tick works from a fresh `GET /v1/doses/due` response and stores zero dose state; correctness depends on poll freshness (≤60 s), never on replicated schedule truth. [`PRD-MEDO-NOTIFICATION-001@1.0#FR-NTF-011`; Map 2 ticket 05 via `.scratch/medo-services/`]
- DG-NTF-2: Every outward send is bounded by the delivery ledger — at most one push per (dose, window-class, recipient), at most two emails per dose per recipient, exactly one reaction per `eventId`; the ledger is durable across restarts and purged at 30 days. [`PRD-MEDO-NOTIFICATION-001@1.0#FR-NTF-013/014/023`; HD-NTF-02]
- DG-NTF-3: Recipient resolution is always fresh-at-tick — Patient + active linked Caregivers via Care `patients/{id}/links`, emails/displayNames via Identity `GET /v1/users/{id}` with ≤60 s directory cache; a lookup failure skips that patient's sends entirely (fail-safe, no partial recipient sets). [`PRD-MEDO-NOTIFICATION-001@1.0#FR-NTF-012/014/029`]
- DG-NTF-4: Non-mutable notifications (dose reminders, auth emails, the Care Link invite email) are never suppressible by prefs; mutable categories (`refillAlerts`, `careLinkNotifications` post-link) suppress push/email/local but still record feed rows. [`PRD-MEDO-NOTIFICATION-001@1.0#FR-NTF-006/015/017`; Map 3 ticket 10]
- DG-NTF-5: All outward channels fail open per the platform resilience matrix — Resend fail-open (log + Sentry, no queue), push-endpoint failures isolated per subscription with inline pruning, upstream poll failures abort the tick and self-heal next minute. [`PRD-MEDO-NOTIFICATION-001@1.0#FR-NTF-019`, §8.1; `platform-quality-baseline.md#resilience-defaults@2026-11-21`]
- DG-NTF-6: `AccountDeleted` purges all user notification data — feed rows, prefs, push subscriptions, ledger rows — in one consumer transaction; redelivery is a no-op. [`PRD-MEDO-NOTIFICATION-001@1.0#FR-NTF-022`]
- DG-NTF-7: The service is stateless at process level except `notification_db` + documented in-memory exceptions (rate-limit windows, Identity directory cache); the four embedded jobs are stateless ticks per `scheduled-jobs.md`. [`inherited:ticket-09@2026-11-21`; `scheduled-jobs.md#pattern@2026-11-21`]

### 2.4 Design non-goals

- `/v1/doses/due` window-class enum values + per-window DTO fields → owned by Schedule & Dose (`OQ-HLD-SCH-01` there); Notification consumes whatever enum ships — LLD binding, non-blocking.
- Push `Topic`/TTL/Urgency exact values per window class, payload truncation rules, Resend template content, Dexie schema, SW detail → LLD / frontend HLD.
- Reminder timing/policy semantics (window definitions, caregiver backup-alarm rule, snooze re-ping origin) → owned by Schedule & Dose state + Map 1 feature decisions; this HLD realizes the delivery mechanics only.
- Quiet hours, per-patient granularity, additional toggles, per-user channel choice, SMS/WhatsApp, welcome email → rejected/deferred upstream (PRD NG-7…NG-9; Map 1 ticket 09; Map 2 ticket 05).
- Rate-limit numeric tuning beyond locked defaults → LLD config.

### 2.5 Inherited locked decisions

- Runtime/framework: Node.js + TypeScript + Fastify + Drizzle ORM (`inherited:.scratch/medo-backend/issues/01-backend-runtime-framework.md@2026-11-20` — `web-push`, `resend`, `jose`, `node-cron` already locked libs).
- Deployment/hosting: single AWS EC2 `t3.micro` + Docker Compose; frontend Vercel; `.env` local / SSM Parameter Store prod; Budget alert $25 (`inherited:…/02-deployment-model-hosting.md@2026-11-20`).
- Database: self-hosted Postgres container, six logical DBs with per-service users, `drizzle-kit` migrations; `notification_db` + own DB user (`inherited:…/03-database-technology.md@2026-11-21`).
- Object storage: Cloudflare R2 — **not used by this service** (no file/photo storage; stated for completeness — `inherited:…/04-object-storage-provider.md@2026-11-21`).
- API gateway: Caddy reverse proxy, explicit public-route table, per-service JWT verify, proxy-level CORS (`inherited:…/05-api-gateway-entry-point.md@2026-11-21`).
- Auth token mechanics: user JWTs verified locally via Identity JWKS/static config; internal service JWTs `iss=medo-<caller>`, `aud=medo-<target>`, 5-min, minted per call, static pubkey config (`inherited:…/06-auth-token-mechanics.md@2026-11-21`).
- Event transport: per-service transactional outbox → publisher → `broker_db.events`; sequential in-order per consumer, `last_event_id` offset, `eventId` dedupe, 5 attempts → `broker_db.dead_letters`; `@medo/eventing` shared package (`inherited:…/07-message-broker-event-transport.md@2026-11-21`). Notification **publishes no outbox rows** — consumption only.
- Observability: Pino JSON + `X-Request-Id`/`eventId`; per-service `/metrics`, `/health`, `/ready`; Sentry per service (`inherited:…/08-observability.md@2026-11-21`; `platform-observability.md@2026-11-21`).
- Rate limiting & caching: per-service Fastify plugin, in-memory sliding window; public 30/min/IP, auth'd writes 60/min/userId, auth'd reads 300/min/userId, internal exempt; 429 + `Retry-After`; caller-side caches this service depends on: Identity directory ≤60 s TTL with `ProfileChanged`/`AccountDeleted` invalidation (`inherited:…/09-rate-limiting-caching.md@2026-11-21`).
- Notification prefs owned by this service — the two-toggle store is native here (`inherited:…/10-notification-preferences-scope.md@2026-11-21`).
- Domain: `simmaps.com` — `app.simmaps.com` (Vercel), `api.simmaps.com` (Caddy→EC2), `photos.simmaps.com` (R2) (`inherited:.scratch/medo-hld/issues/01-domain-selection.md@2026-11-22`).
- Deploy mechanism: `medo-infra` repo (`compose.yml` + `Caddyfile` + `deploy.sh`); git-SHA images on GHCR; `deploy.sh` health-gates `/health`+`/ready` ~60 s with auto-rollback to `.last-good` (`inherited:.scratch/medo-hld/issues/02-cicd-deploy-mechanism.md@2026-11-23`).
- Quality/ops baselines: `platform-quality-baseline.md@2026-11-21`, `scheduled-jobs.md@2026-11-21`, `platform-observability.md@2026-11-21`.
- Service boundary + contract surface: `service-catalog.md#notification-service@2026-11-22` (Map 2 ticket 07 + Map 4 ticket 09 amendment, user-approved).
- Feature rules: reminder windows + caregiver backup alarm + snooze re-ping + missed-lock midnight ping + iOS PWA requirement (Map 1 tickets 06/09); invite-email-only Care Link rule (Map 1 ticket 07); refill alert recipients + channels (Map 1 tickets 08/09); two-toggle prefs + feed-rows-still-recorded mute semantics (Map 3 ticket 10).
- Pull-model reminder firing on `/doses/due` + timer/state re-check for email fallback, zero reminder events; feed stored rows + retention + push-sub + prefs ownership; Resend provider; web-push protocol mechanics — Map 2 tickets 05/07 + research 09/10 via `.scratch/medo-services/`.

## 3. System context

FIG-NTF-01: system context diagram

```mermaid
flowchart LR
    subgraph Users
        P[Patient]
        C[Caregiver]
    end
    FE[Combined Frontend<br/>app.simmaps.com]
    NOT[Notification Service]
    SCH[Schedule & Dose Service]
    CARE[Care Service]
    MED[Medicine Service]
    ID[Identity Service]
    GAM[Gamification Service]
    CADDY[Caddy reverse proxy<br/>api.simmaps.com]
    BROKER[(broker_db.events<br/>+ dead_letters)]
    PG[(Postgres container<br/>notification_db + broker_db)]
    RESEND[Resend API]
    PUSH[Browser push services<br/>Apple/Google/Mozilla endpoints]

    P --> FE
    C --> FE
    FE -->|public Notification REST| CADDY
    CADDY --> NOT
    NOT -->|GET /v1/doses/due<br/>service JWT aud=medo-schedule-dose| SCH
    NOT -->|GET /v1/care/patients/{id}/links<br/>service JWT aud=medo-care| CARE
    NOT -->|GET /v1/users/{id}<br/>service JWT aud=medo-identity| ID
    SCH -->|DoseOutcomeChanged — NOT subscribed| BROKER
    CARE -->|5 Care events| BROKER
    MED -->|RefillThresholdCrossed| BROKER
    ID -->|AccountDeleted + 2 auth events| BROKER
    BROKER -->|poll| NOT
    NOT --> PG
    NOT -->|transactional email| RESEND
    NOT -->|VAPID-signed push| PUSH
```

| Counterparty | Relationship (calls/consumes/publishes/is-called-by) | Contract(s) |
|---|---|---|
| Patient / Caregiver (via Combined Frontend) | is-called-by | All 9 public REST rows §7.1 (feed, prefs, push-subscriptions, vapid-key) |
| Combined Frontend | calls through Caddy; never calls internal routes | §7.1 public rows; `frontend-map.md` feed/prefs/push-lifecycle rows |
| Caddy reverse proxy | pass-through entry; public-route table | `inherited:ticket-05@2026-11-21` |
| Schedule & Dose Service | Notification calls `GET /v1/doses/due?window=` per-minute poll; Schedule & Dose publishes `DoseOutcomeChanged` — **not subscribed** (reminders derive from due-poll state, not outcome events) | §7.2 consumed row; §8.3 |
| Care Service | Notification calls `GET /v1/care/patients/{id}/links` for recipient mapping; Care publishes 5 Care events consumed here | §7.2 consumed row; §8.2 |
| Medicine Service | publishes `RefillThresholdCrossed` consumed here; no REST calls | §8.2 |
| Identity Service | Notification calls `GET /v1/users/{id}` directory; Identity publishes `AccountDeleted` + `EmailVerificationRequested` + `PasswordResetRequested` | §7.2 consumed row; §8.2 |
| Gamification Service | no interaction — never referenced | none (explicit none) |
| `broker_db` event fabric | consumes 9 event types via `@medo/eventing` poll; **publishes nothing** | §8.2; `inherited:ticket-07@2026-11-21` |
| Resend | transactional email sends (invite/verify/reset/fallback) | external provider — Map 2 ticket 09 research |
| Browser push services | VAPID-signed Web Push POSTs to subscription endpoints | external — web-push protocol, Map 2 ticket 10 research |
| UptimeRobot | `GET /health` liveness target | `platform-observability.md@2026-11-21` |

## 4. Application topology and service boundaries

### 4.1 Deployable unit & entry path

Notification runs as the `notification` container in the single Docker Compose stack on the AWS EC2 `t3.micro` (region ap-south-1 recommended, confirmed at deploy), alongside the other five services and the shared Postgres container (`inherited:ticket-02@2026-11-20`, `ticket-03@2026-11-21`, `.scratch/medo-hld/issues/02-cicd-deploy-mechanism.md@2026-11-23`). Public traffic enters via `api.simmaps.com` → Caddy → explicit public-route table → `notification` (`inherited:ticket-05@2026-11-21`, `.scratch/medo-hld/issues/01-domain-selection.md@2026-11-22`). Service-to-service calls go direct on the Docker network with per-service JWTs. Deploys are manual SSH via `medo-infra` (`deploy.sh` health-gates + rollback) pulling git-SHA images from GHCR. The single `node-cron` scheduler hosting four named tasks (`reminder-email-tick`, `feed-retention`, `push-orphan-purge`, `broker-watchdog`) runs inside this same process — no worker service (`scheduled-jobs.md#notification-service@2026-11-21`).

### 4.2 Boundary statement

Mirroring `service-catalog.md#notification-service@2026-11-22` and PRD §7.5: Notification solely owns all outbound messaging and the in-app feed — stored per-user feed rows, the two-toggle preference store, per-device push subscriptions, the delivery ledger, the pull-model reminder engine, Resend transactional email, the four embedded jobs, and consumption of 9 event types.

Denied capabilities (explicit): no dose/schedule/outcome state, missed-lock, or snooze semantics (Schedule & Dose — `/v1/doses/due` is polled fresh and never stored); no medicine records, Doses Remaining arithmetic, or refill-threshold detection (Medicine — `RefillThresholdCrossed` is consumed, never recomputed); no Care Link lifecycle, invites, or `check-link` authz (Care — `patients/{id}/links` is recipient mapping only); no accounts, sessions, profiles, or directory ownership (Identity — `GET /v1/users/{id}` is read-only resolution); no Harmony Points/theme (Gamification); no API-gateway logic (Caddy); no client-side scheduling, Dexie, or service-worker notification rendering (frontend HLD).

### 4.3 Boundary invariants

- Own repository, own logical database `notification_db` in the shared Postgres container with own DB user; cross-DB access prohibited — peers are reached only via contracts/events (`inherited:ticket-03@2026-11-21`). `broker_db` is read/written only through `@medo/eventing` consumer machinery and the `broker-watchdog` job (sole dead-letter writer platform-wide).
- No shared domain models or schemas with peer services; DTOs at every boundary (`service-catalog.md#conventions@2026-11-22`). `doseId`/`medicineId`/`patientId`/`userId`/`inviteId`/`linkId` are opaque foreign references — never resolved into peer schemas beyond the cataloged directory/links reads.
- Four logical layers `Infrastructure / Core / Application / WebAPI` per Architecture Standard; every §5 block carries exactly one primary layer (cross-layer justified inline).
- Read/write flow pattern: HTTP requests enter `webapi-public` (Zod DTO validation, rate-limit plugin, session authz) → Core rules via `persistence` repositories → `notification_db`. The reminder engine and event consumers orchestrate Application-level reactions off-request: `reminder-engine` polls Schedule & Dose and fans out through provider clients; `event-consumer` applies per-event reactions. Peer I/O never inside the `notification_db` transaction — recipient resolution and provider sends are pre- or post-transaction orchestration (HD-NTF-02/03). Deviations: none beyond the documented consumer-tx boundary for `AccountDeleted` purge (HD-NTF-07).

FIG-NTF-02: topology position

```mermaid
flowchart TB
    subgraph EC2["AWS EC2 t3.micro — Docker Compose"]
        CADDY[Caddy :443<br/>public-route table]
        subgraph SVC["backend services (Docker network)"]
            NOT[Notification]
            SCH[Schedule & Dose]
            CARE[Care]
            ID[Identity]
            MED[Medicine]
            GAM[Gamification]
        END
        PG[(Postgres container<br/>6 logical DBs incl. notification_db + broker_db)]
        NOT --- PG
        SCH --- PG
        CARE --- PG
        ID --- PG
        MED --- PG
        GAM --- PG
    END
    FE["Combined Frontend — Vercel<br/>app.simmaps.com"] -->|HTTPS| CADDY
    CADDY -->|9 public routes only| NOT
    NOT <-.->|GET /v1/doses/due| SCH
    NOT <-.->|GET /v1/care/patients/{id}/links| CARE
    NOT <-.->|GET /v1/users/{id}| ID
    CARE -.->|5 Care events| BROKERX[broker_db.events]
    MED -.->|RefillThresholdCrossed| BROKERX
    ID -.->|AccountDeleted + auth events| BROKERX
    SVC <-.->|broker_db.events poll| PG
    NOT -->|Resend API| RESENDX[Resend]
    NOT -->|Web Push| PUSHX[Browser push endpoints]
```

## 5. Decomposition and internal structure

| Block | Responsibility | Layer | Contracts/events | HD-ref |
|---|---|---|---|---|
| `webapi-public` | HTTP presentation for all 9 public Notification routes (4 feed + 2 prefs + 1 vapid-key + 2 push-subscriptions); user-JWT verification boundary; the only WebAPI surface — **no internal routes exist** | WebAPI | §7.1 public rows | HD-NTF-01 |
| `rate-limit` | Per-route sliding-window limiter plugin (auth'd classes + public-by-IP for `vapid-key`) + 429/`Retry-After` | WebAPI | all §7.1 rows | — |
| `feed-core` | Feed row rules: cursor-paginated newest-first reads, unread count, mark-one/mark-all read (idempotent), retention predicates (90d unread / 30d read), per-user scoping (`userId` = session `sub`) | Core | feed routes; invoked by `event-consumer` + `reminder-engine`-adjacent reactions | HD-NTF-01 |
| `prefs-core` | Two-toggle store (`refillAlerts`, `careLinkNotifications`), default-ON semantics, strict PUT validation (non-toggle fields rejected), send-time pref evaluation | Core | prefs routes; consulted by `reminder-engine` + `event-consumer` send paths | HD-NTF-04 |
| `push-subscription-core` | Subscription rules: upsert per (userId, endpoint), endpoint HTTPS + known-push-host validation (SSRF guard), delete-own-only, orphan classification | Core | push-subscription routes | HD-NTF-05/08 |
| `delivery-ledger` | Send-record rules: (doseId, windowClass, recipientUserId, channel) dedup keys, max-1-per-window push + max-2-per-dose email enforcement, per-`eventId` outward-action dedup, 30-day purge predicates | Core | invoked by `reminder-engine` + `event-consumer` send paths | HD-NTF-02 |
| `reminder-engine` | `reminder-email-tick` orchestrator: per-minute `/v1/doses/due` poll per window class → recipient resolution (Care links + Identity directory) → window-class filtering (patient all / caregiver T+1hr+) → push fan-out + email-fallback evaluation from the same fresh response | Application | `reminder-email-tick` job; invokes `delivery-ledger`, `prefs-core`, provider clients, peer clients | HD-NTF-02/03/06 |
| `event-consumer` | `@medo/eventing` consumer worker: 9 subscribed event types → per-type reactions (feed rows, invite/auth/refill emails, refill pushes, `AccountDeleted` purge); sequential in-order, `last_event_id` offsets, per-`eventId` dedup | Application | consumes 9 events; invokes `feed-core`/`prefs-core`/`delivery-ledger`/provider clients | HD-NTF-07 |
| `account-deletion-consumer` | `AccountDeleted` reaction: single-tx purge of the user's feed rows, prefs, push subscriptions, ledger rows; no further sends possible (subs are the send target) | Application | consumes `AccountDeleted` | HD-NTF-07 |
| `schedule-dose-client` | Schedule & Dose `GET /v1/doses/due?window=` internal call (service JWT `aud=medo-schedule-dose`); timeout/retry; the reminder engine's only dose-state input | Infrastructure | §7.2 consumed row | HD-NTF-03 |
| `care-client` | Care `GET /v1/care/patients/{id}/links` internal call (`aud=medo-care`) for active-link recipient mapping; no cache — links must be current per tick | Infrastructure | §7.2 consumed row | HD-NTF-03 |
| `identity-client` | Identity `GET /v1/users/{id}` internal call (`aud=medo-identity`) for `{displayName, email?}` resolution + orphan-subscription checks; ≤60 s caller-side cache with `ProfileChanged`/`AccountDeleted` invalidation | Infrastructure | §7.2 consumed row | HD-NTF-03 |
| `push-provider-client` | Web Push sends via `web-push` lib: VAPID-signed POST per subscription, payload/TTL/urgency/topic bounds, inline 404/410/403-VapidPkHashMismatch pruning, bounded 429/5xx retry honoring `Retry-After` | Infrastructure | external push endpoints | HD-NTF-05 |
| `email-provider-client` | Resend sends via `resend` lib: 10 s timeout + 2 retries exp. backoff → fail-open; templates + sending identity per HD-NTF-06 | Infrastructure | Resend API | HD-NTF-06 |
| `persistence` | `notification_db` repositories + consumer-offset storage via `@medo/eventing`; **no outbox table** — the service publishes nothing | Infrastructure | §6.1/§8 | — |
| `eventing` | `@medo/eventing` consumer worker(s): sequential poll of `broker_db.events`, per-consumer `last_event_id` offset, `eventId` dedupe, 5 attempts → `dead_letters` | Infrastructure | §8.2 consumed events | HD-NTF-07 |

Read/write flow: HTTP requests enter `webapi-public` (Zod DTO validation, rate-limit plugin, session authz binding `userId` = `sub`) → `feed-core`/`prefs-core`/`push-subscription-core` rules via `persistence` → `notification_db`. Off-request: `reminder-engine` (per-minute tick) and `eventing` consumer workers orchestrate Application-level reactions — peer I/O via `schedule-dose-client`/`care-client`/`identity-client`, provider I/O via `push-provider-client`/`email-provider-client` — always outside `notification_db` transactions; only ledger/feed/prefs/subscription writes commit locally. Cross-layer deviations: none — no peer call ever sits inside a DB transaction.

## 6. Data architecture

### 6.1 Owned store & entity inventory

Owned store: `notification_db` — sole ownership; never shared, never read by peers (`PRD-MEDO-NOTIFICATION-001@1.0#9.1`; `inherited:ticket-03@2026-11-21`). Persistence approach: PostgreSQL + Drizzle ORM + `drizzle-kit` migrations at deploy (`inherited:ticket-01/03`). Shape classification at approach level: relational entity set (feed rows, prefs, push subscriptions, delivery ledger, consumer offsets) — uniform platform pattern, no `HD-` needed for the store choice itself.

Entity inventory (ownership granularity, lifecycle per PRD §9.1 — cited, not re-derived):

| Entity | Lifecycle class | Notes |
|---|---|---|
| Feed row (userId, type, title, body, createdAt, readAt) | create on event → read/mark → purge at retention (90d unread / 30d read) or `AccountDeleted` | the durable in-app record; muted categories still recorded (FR-NTF-015); dose reminders NEVER write feed rows (OQ-NTF-03 resolved — feed = persistent event record, reminders are ephemeral pings) |
| Notification preferences (userId, refillAlerts, careLinkNotifications) | lazy-create on first GET/PUT → update → purge on `AccountDeleted` | exactly two toggles; absent row = both ON; non-toggle fields rejected at boundary |
| Push subscription (userId, endpoint, p256dh, auth, createdAt, lastSeen) | register/upsert per (userId, endpoint) → prune on 404/410/403-mismatch → delete on unsubscribe → purge on `AccountDeleted`/weekly orphan-purge | endpoint = bearer capability — stored like a secret, never logged, host-allowlisted at write AND send time (FR-NTF-008/010) |
| Delivery ledger (doseId, windowClass, recipientUserId, channel, sentAt, eventId?) | insert on send → purge > 30d via `feed-retention` delta or `AccountDeleted` | enforces max-1-per-window push + max-2-per-dose email + per-`eventId` dedup; operational, not history (HD-NTF-02) |
| Consumer offsets (`last_event_id` per subscribed type) | advance per consumed event | `@medo/eventing` pattern — sequential in-order delivery |
| Processed-event dedup markers | insert per handled `eventId` → bounded retention | backs FR-NTF-023 outward-action idempotency for event-driven sends |

### 6.2 Shared / consumed data

- **No shared/community data** — all owned data is per-user private (PRD §9.3). No catalog or cross-user entities exist.
- Consumed (sync, internal REST): Schedule & Dose `GET /v1/doses/due?window=` — the reminder engine's only dose-state input, polled per window class every minute; trusted absolutely, never stored. Care `GET /v1/care/patients/{id}/links` — active-link recipient mapping for reminders, refill alerts, and Care Link feed rows; active links only, never cached (freshness per tick). Identity `GET /v1/users/{id}` — `{displayName, email?, role}` resolution for email sends, feed-row text, and orphan-subscription checks; ≤60 s caller-side cache with `ProfileChanged`/`AccountDeleted` invalidation (`inherited:ticket-09@2026-11-21`).
- Read-through data owned elsewhere: `doseId`/`medicineId`/`patientId`/`inviteId`/`linkId` are opaque references resolved only through contracts — no peer schemas replicated.

### 6.3 Consistency & coordination model

- Local transaction ownership: feed/prefs/subscription/ledger writes are single `notification_db` transactions; the `AccountDeleted` purge is one consumer transaction covering all four user-scoped stores (HD-NTF-07). Peer I/O (due-poll, links, directory) and provider I/O (push, email) are always outside DB transactions — sends are post-commit or read-only-then-send orchestration.
- Cross-service workflows (§8.4): the reminder tick is read-then-send (poll → resolve → ledger-check → send → ledger-record); event consumption is event-then-react (consume → dedup-check → react → mark offset). No compensating actions exist — coordination is poll-then-send or event-then-local-write.
- Event consistency: consumes via `@medo/eventing` — sequential in-order per consumer, `last_event_id` offset advanced only after successful reaction, at-least-once + `eventId` dedupe, 5 attempts → `broker_db.dead_letters` (`inherited:ticket-07@2026-11-21`). Notification publishes **nothing** — no outbox table exists in `notification_db`.
- Delivery-ledger consistency: the ledger row is written in the same local tx as the feed-row/marking side-effects where they co-occur; push sends record ledger entries keyed (doseId, windowClass, recipientUserId, channel=push) BEFORE provider I/O completes — a crash after send but before ledger-write can at worst produce one duplicate push within a tick, bounded by per-window dedup on the next tick (HD-NTF-02 accepted bound). Email sends record ledger entries keyed (doseId, emailSeq, recipientUserId, channel=email) with the same ordering.
- Pref consistency: prefs are evaluated at send time inside the reaction — latest committed value wins (FR-NTF-006b); no pref caching in the send path beyond the single-tx read.
- Recipient-resolution consistency: Care `links` and Identity directory answers are point-in-time per tick; a link ended mid-tick may receive one in-flight send (≤60 s grace, consistent with instant-revoke semantics — PRD §8).

### 6.4 Retention & deletion

Per `platform-quality-baseline.md#data-retention@2026-11-21` + `scheduled-jobs.md#notification-service@2026-11-21`, Notification-owned obligations:

- Feed rows: 90 days unread / 30 days after read — `feed-retention` job daily `04:00 UTC` (FR-NTF-024); also purged on `AccountDeleted` (FR-NTF-022).
- Push subscriptions: until unsubscribe / 404-410-403 prune / `AccountDeleted` / weekly orphan purge `Sun 04:30 UTC` (FR-NTF-025) — per baseline retention table.
- Notification preferences: account lifetime; purged on `AccountDeleted`.
- Delivery ledger: 30 days — `feed-retention` delta (FR-NTF-024); purged on `AccountDeleted`.
- Processed-event dedup markers: bounded retention aligned to ledger horizon (LLD tunes exact TTL — non-blocking).
- Consumer offsets: advance continuously; reset-safe per `@medo/eventing`.
- Dead letters: platform-wide retention (>30d purge by this service's `broker-watchdog` — sole writer per `scheduled-jobs.md`).
- No backups in v1 — accepted risk (`platform-quality-baseline.md`).

## 7. External contracts

### 7.1 Exposed contracts

| Contract (verbatim) | Block | Sync/Async | Public/Internal | Authz binding | Idempotent? | Rate-limit class | Catalog ref |
|---|---|---|---|---|---|---|---|
| `GET /v1/notifications?cursor=` | `feed-core` via `webapi-public` | REST sync | public | session — own `userId` only | n-a | auth'd read 300/min/userId | catalog §Notification public REST |
| `GET /v1/notifications/unread-count` | `feed-core` via `webapi-public` | REST sync | public | session — own `userId` only | n-a | auth'd read 300/min/userId | catalog §Notification public REST |
| `POST /v1/notifications/{id}/read` | `feed-core` via `webapi-public` | REST sync | public | session — own `userId` only | yes (repeat no-op) | auth'd write 60/min/userId | catalog §Notification public REST |
| `POST /v1/notifications/read-all` | `feed-core` via `webapi-public` | REST sync | public | session — own `userId` only | yes | auth'd write 60/min/userId | catalog §Notification public REST |
| `GET /v1/notification-preferences` | `prefs-core` via `webapi-public` | REST sync | public | session — own `userId` only | n-a | auth'd read 300/min/userId | catalog §Notification public REST |
| `PUT /v1/notification-preferences` | `prefs-core` via `webapi-public` | REST sync | public | session — own `userId` only | yes (upsert) | auth'd write 60/min/userId | catalog §Notification public REST |
| `GET /v1/push/vapid-key` | `push-subscription-core` via `webapi-public` | REST sync | public | **public — non-secret key only** | n-a | public 30/min/IP | catalog §Notification public REST |
| `POST /v1/push-subscriptions` | `push-subscription-core` via `webapi-public` | REST sync | public | session — own `userId` only | yes (upsert by endpoint) | auth'd write 60/min/userId | catalog §Notification public REST |
| `DELETE /v1/push-subscriptions/{id}` | `push-subscription-core` via `webapi-public` | REST sync | public | session — own `userId` only | yes (repeat no-op) | auth'd write 60/min/userId | catalog §Notification public REST |

Rate-limit classes per `inherited:ticket-09@2026-11-21` defaults. `GET /v1/push/vapid-key` is the service's **only unauthenticated route** — public-by-IP class; it returns the non-secret VAPID public key only (FR-NTF-007). Every other route requires a valid session JWT and acts exclusively on the caller's `userId` (= session `sub`) — there are no patient-scoped routes and therefore no `check-link` calls anywhere in this service (FR-NTF-028).

### 7.2 Consumed contracts

| Contract (verbatim) | Provider | Sync/Async | Public/Internal | Cache/staleness binding | Failure ref (§14) | Catalog ref |
|---|---|---|---|---|---|---|
| `GET /v1/doses/due?window=` | Schedule & Dose Service | sync REST | internal | none — fresh poll every tick is the correctness bound; never cached, never stored | §14 row SCH-DUE | catalog §Schedule & Dose internal REST |
| `GET /v1/care/patients/{id}/links` | Care Service | sync REST | internal | none — active links must be current per tick; never cached | §14 row CARE-LINKS | catalog §Care internal REST |
| `GET /v1/users/{id}` | Identity Service | sync REST | internal | ≤60 s caller-side TTL; `ProfileChanged`/`AccountDeleted` invalidation; push sends do NOT need it | §14 row ID-DIRECTORY | catalog §Identity internal REST |

### 7.3 Contract realization notes (backend profile §4.3/§4.5)

- Route groups: `webapi-public` hosts all 9 public routes — the service's entire HTTP surface; there is **no** `webapi-internal` block and no internal REST routes (catalog: "Internal REST — None"). Callee-side expectation for inbound calls is moot — nothing calls in; all peer calls are outbound with minted service JWTs.
- Shared aggregates: feed rows underlie 4 feed routes; prefs underlie 2 prefs routes; subscriptions underlie 2 push routes — multiple route groups per Core aggregate, one WebAPI surface.
- Thin proxies: none — every route executes Core rules against `notification_db`; `vapid-key` is a config/env read, not a DB query.
- Sync fan-out to peers: `schedule-dose-client` polls `/v1/doses/due` once per window class per minute inside `reminder-engine`; `care-client` resolves active links per due dose's patientId; `identity-client` resolves `{displayName, email?}` per recipient for emails/feed text/orphan checks. All are pre-send orchestration — never inside a `notification_db` transaction. Timeout/retry/fail-mode per §14.
- Internal surface: **zero exposed rows** — explicit per catalog. Outbound calls mint `aud=medo-schedule-dose` / `aud=medo-care` / `aud=medo-identity` per call, 5-min tokens (`inherited:ticket-06@2026-11-21`).
- Caller-side caching obligations: only the Identity directory cache (≤60 s, event-invalidated) exists — the due-poll and links reads are deliberately uncached because their freshness IS the correctness model (DG-NTF-1/3).
- DTO rules: feed rows expose `{id, type, title, body, createdAt, readAt}` only — never internal fields (ledger keys, eventIds beyond dedup need); prefs DTO exposes exactly the two toggles; subscription DTO exposes `{id, endpoint?, createdAt}` — endpoint echoed only to its owner or omitted per LLD DTO decision (endpoint is a bearer capability — flagged §11.3).

## 8. Integration events and workflows

### 8.1 Published events

**None — explicit per catalog** ("Publishes: none"). `notification_db` contains no outbox table; `eventing` runs consumer workers only. No Notification action produces a `broker_db.events` row — feed rows, pushes, and emails are terminal outward effects.

### 8.2 Consumed events

All 9 subscriptions flow through `eventing` → `broker_db.events` sequential in-order poll with own-DB `last_event_id` offsets; every reaction dedupes per `eventId` via processed-event markers (FR-NTF-023). Failures retry per `@medo/eventing` — 5 attempts → `broker_db.dead_letters`, manual replay only.

| Event (verbatim) | Producer | Required reaction | Idempotent-consumer statement | Failure path |
|---|---|---|---|---|
| `RefillThresholdCrossed` | Medicine | Refill push + feed rows for Patient + all linked Caregivers (resolved via `patients/{id}/links` + Identity directory); each recipient's `refillAlerts` pref gates push/email — feed rows always recorded | Per-`eventId` dedup → one notification cycle; the medicine's `refillThreshold` value and threshold=0 are distinct events | 5 attempts → `dead_letters`; manual replay |
| `CareLinkInviteCreated` | Care | Invite email via Resend to `caregiverEmail` — the ONLY Care Link email; **non-mutable/always-sent** regardless of prefs; **zero feed rows** | Per-`eventId` dedup → one email max; redelivery never resends | 5 attempts → `dead_letters`; Resend failure inside reaction = fail-open per §14 |
| `CareLinkInviteDeclined` | Care | In-app feed rows for relevant parties (patient + caregiver per payload) | Per-`eventId` dedup → one feed row set | 5 attempts → `dead_letters` |
| `CareLinkInviteExpired` | Care | In-app feed rows for relevant parties | Per-`eventId` dedup | 5 attempts → `dead_letters` |
| `CareLinkCreated` | Care | In-app feed rows + post-link Care Link push honoring `careLinkNotifications` | Per-`eventId` dedup | 5 attempts → `dead_letters` |
| `CareLinkEnded` | Care | In-app feed rows + post-link push honoring `careLinkNotifications`; preserves "link ended" visibility incl. next-open banner source | Per-`eventId` dedup | 5 attempts → `dead_letters` |
| `AccountDeleted` | Identity | Purge user's push subscriptions + feed rows + prefs + ledger rows + processed-event markers in one tx; emit no further sends | Terminal-state idempotent — redelivery finds nothing to purge | 5 attempts → `dead_letters`; manual replay |
| `EmailVerificationRequested` | Identity | Verification email via Resend to payload `email` — non-mutable | Per-`eventId` dedup → one email max | 5 attempts → `dead_letters`; Resend failure = fail-open |
| `PasswordResetRequested` | Identity | Password-reset email via Resend to payload `email` — non-mutable | Per-`eventId` dedup → one email max | 5 attempts → `dead_letters`; Resend failure = fail-open |

### 8.3 Explicit none-statements

- Publishes **zero** events — the only Medo service with no outbox. `UserRegistered`/`ProfileChanged`/`MedicineArchived`/`DoseOutcomeChanged`/`CareLinkInviteCreated`-as-feed are **not** subscribed (no welcome email by design; `MedicineArchived`/`DoseOutcomeChanged` belong to other consumers; invite creation produces email only, never a feed row — AC-NTF-021b).
- `DoseOutcomeChanged` is deliberately NOT subscribed: dose reminders derive entirely from the `/v1/doses/due` poll — outcome events would duplicate what the next tick already sees (Map 2 ticket 05 pull model; zero reminder events).
- `AccountDeleted` purge emits **no** Notification event — no consumer needs a "notifications purged" signal.
- No reminder/due/feed/push events exist in either direction — the reminder engine is pull-only and the feed is read-API-only.

### 8.4 Cross-service workflows

| Workflow | FIG | Coordination model per hop | Failure semantics |
|---|---|---|---|
| Reminder tick → push + email fan-out | FIG-NTF-04-1 | `reminder-email-tick` every minute → `schedule-dose-client` `GET /v1/doses/due?window=` per window class → per due dose: `care-client` links + `identity-client` directory → `delivery-ledger` dedup check → `prefs-core` send-time gate → `push-provider-client` fan-out per subscription + `email-provider-client` fallback eval → ledger records | `/doses/due` down ⇒ tick aborted, next minute retries (≤1-tick lag bound); links lookup down ⇒ that patient's sends skipped entirely (no partial recipient sets); directory expired+down ⇒ email-dependent sends skipped, push unaffected; push endpoint 404/410/403 ⇒ inline prune; Resend down ⇒ fail-open log+Sentry |
| Snooze re-ping / outcome-edit re-entry | FIG-NTF-04-2 | dose leaves `/doses/due` while `now < snoozedUntil` or while marked → reappears after snooze expiry / state correction → next tick treats it as a new send opportunity under its current window class | ledger keys on (doseId, windowClass, recipient) — re-appearance produces exactly one re-ping; hourly rhythm resumes via subsequent window classes; marked/missed-locked doses never reappear |
| Event consume → feed/email/push reaction | FIG-NTF-04-3 | `broker_db.events` → `eventing` sequential poll → per-type `event-consumer` reaction: dedup-check → resolve recipients (links + directory where needed) → `feed-core` row write + provider sends gated by `prefs-core` + `delivery-ledger` | redelivery deduped per `eventId`; 5 attempts → `dead_letters`; Resend fail-open; push prune inline; muted categories still write feed rows |
| `AccountDeleted` consume → purge | FIG-NTF-04-4 | Identity `AccountDeleted` → `eventing` poll → `account-deletion-consumer` single tx purge (subs + feed + prefs + ledger + dedup markers) | idempotent re-run; subs gone ⇒ no future sends possible; in-flight tick sends race-bounded by prune-on-send |
| Push send → inline prune | FIG-NTF-04-5 | `push-provider-client` POST per endpoint → 404/410/403-VapidPkHashMismatch ⇒ delete subscription row + exclude from future sends; 429/5xx ⇒ bounded retry honoring `Retry-After` then drop + metric | per-subscription isolation — one dead endpoint never blocks other recipients; prune is inline, not a job (`scheduled-jobs.md` note) |

FIG-NTF-04-1: reminder tick → push + email fan-out

```mermaid
sequenceDiagram
    participant JOB as reminder-email-tick (every minute)
    participant NOT as Notification Service
    participant SCH as Schedule & Dose
    participant CARE as Care Service
    participant ID as Identity Service
    participant DB as notification_db
    participant PUSH as Browser push endpoints
    participant RES as Resend
    JOB->>NOT: tick fires (embedded node-cron)
    NOT->>SCH: GET /v1/doses/due?window=<class> (service JWT aud=medo-schedule-dose)
    SCH-->>NOT: due doses for window class
    loop per due dose
        NOT->>CARE: GET /v1/care/patients/{id}/links (aud=medo-care)
        CARE-->>NOT: active linked caregivers
        NOT->>ID: GET /v1/users/{id} per recipient (aud=medo-identity; ≤60s cache)
        ID-->>NOT: {displayName, email?, role}
        NOT->>DB: delivery-ledger dedup check (doseId, windowClass, recipient, channel)
        NOT->>DB: prefs send-time evaluation
        NOT->>PUSH: VAPID-signed push per active subscription (patient: all windows; caregiver: T+1hr+ only)
        PUSH-->>NOT: 2xx | 404/410/403→prune | 429/5xx→bounded retry
        NOT->>RES: email fallback eval — T+1hr unmarked + midnight missed, max 2/dose (non-mutable)
        RES-->>NOT: sent | fail-open (log+Sentry)
        NOT->>DB: ledger records per send
    end
```

FIG-NTF-04-2: snooze re-ping / outcome-edit re-entry

```mermaid
sequenceDiagram
    participant SCH as Schedule & Dose
    participant NOT as Notification Service
    participant DB as notification_db
    participant U as Patient/Caregiver
    Note over SCH: dose snoozed → excluded from /doses/due while now < snoozedUntil
    U->>SCH: POST /v1/doses/{id}/snooze {duration}
    SCH-->>U: 200 — snoozedUntil set
    Note over NOT,DB: tick sees no due row → no sends; ledger untouched
    Note over SCH: snoozedUntil passes → dose reappears in /doses/due
    NOT->>SCH: GET /v1/doses/due?window=<current class>
    SCH-->>NOT: dose present again (same doseId)
    NOT->>DB: ledger check — (doseId, windowClass, recipient) already sent?
    alt window class already sent for this dose+recipient
        NOT->>NOT: skip — no double ping
    else new window class (re-ping opportunity)
        NOT->>DB: record + send exactly one re-ping
    end
    Note over SCH,NOT: outcome edit → dose leaves/re-enters due set per new state;<br/>ledger keys on window-class so only correct remaining pings fire
```

FIG-NTF-04-3: event consume → feed/email/push reaction

```mermaid
sequenceDiagram
    participant BR as broker_db.events
    participant EV as eventing consumer
    participant NOT as Notification Service
    participant CARE as Care Service
    participant ID as Identity Service
    participant DB as notification_db
    participant RES as Resend
    participant PUSH as Browser push endpoints
    BR->>EV: sequential poll, last_event_id offset
    EV->>NOT: event {eventId, type, payload}
    NOT->>DB: processed-event dedup check (eventId)
    alt already processed
        NOT->>EV: skip — advance offset
    else new eventId
        NOT->>NOT: route by type → resolve recipients (links + directory as needed)
        NOT->>DB: feed-core: write feed rows (muted categories still recorded)
        NOT->>NOT: prefs-core send-time gate per recipient
        opt push-eligible (refill, post-link Care events)
            NOT->>PUSH: VAPID-signed push per subscription
        end
        opt email-eligible (invite, verify, reset — non-mutable; refill has no email)
            NOT->>RES: transactional email via Resend
        end
        NOT->>DB: delivery-ledger + processed-event marker
        NOT->>EV: advance last_event_id
    end
```

FIG-NTF-04-4: `AccountDeleted` consume → purge

```mermaid
sequenceDiagram
    participant ID as Identity Service
    participant BR as broker_db.events
    participant NOT as Notification Service
    participant DB as notification_db
    ID->>BR: AccountDeleted {userId} (same tx as account purge)
    BR->>NOT: sequential poll, last_event_id offset
    NOT->>DB: single tx: delete push subscriptions + feed rows + prefs + ledger rows + processed-event markers for userId
    Note over NOT,DB: subscriptions were the send target — no future sends possible;<br/>no Notification event emitted on purge
```

FIG-NTF-04-5: push send → inline prune

```mermaid
sequenceDiagram
    participant NOT as Notification Service
    participant DB as notification_db
    participant EP as Push endpoint (browser vendor)
    NOT->>EP: VAPID-signed POST {payload ≤4KB, TTL, Urgency, Topic}
    alt 2xx
        EP-->>NOT: accepted
    else 404 / 410 / 403 VapidPkHashMismatch
        EP-->>NOT: gone / invalid
        NOT->>DB: delete subscription row — excluded from all future sends
    else 429 / 5xx
        EP-->>NOT: Retry-After / error
        NOT->>NOT: bounded retry honoring Retry-After → drop + metric on exhaustion
    end
    Note over NOT,EP: per-subscription isolation — one failure never blocks other recipients
```

## 9. Frontend contract surface

| frontend-map row | Screen/module | Contract IDs used | Sync pattern | Offline classification |
|---|---|---|---|---|
| Today (notifications leg) | Today screen | `GET /v1/notifications`, `GET /v1/notifications/unread-count` | parallel fan-out leg alongside Schedule & Dose/Gamification/Medicine calls | **API-only — never Dexie-cached** (frontend-map rule); unread badge degrades to last-known/hide offline |
| Notifications feed + prefs | Feed + settings screens | `GET /v1/notifications?cursor=`, `POST .../read`, `POST /v1/notifications/read-all`, `GET/PUT /v1/notification-preferences` | user-driven reads + mutations; cursor pagination | API-only online; no write-queue entries — feed/prefs are never queued offline |
| Push subscription lifecycle | App bootstrap / permission grant / logout | `GET /v1/push/vapid-key` → `POST /v1/push-subscriptions` on grant → `DELETE /v1/push-subscriptions/{id}` on logout | lifecycle hooks on app open + permission events | online-only; subscribe requires connectivity; unsubscribe on logout is best-effort (server also prunes on 404/410/403 + weekly orphan purge) |

`patientId` rule binding: **no patient-scoped routes exist in this service** — every route acts on the session `userId` (= `sub`); Patient and Caregiver accounts share the identical own-account surface (PRD §10.4). Notification delivery to a patient or their caregivers is server-side recipient resolution (Care links + Identity directory), never a client parameter. Offline implications: feed/prefs/subscription calls are API-only and never enter the Dexie store or the FIFO write-queue (frontend-map "API-only" rule); local on-device notifications are frontend-owned and independent of every contract in this table; internal contracts (`/doses/due`, `links`, `users/{id}`) are never called by the frontend.

## 10. Cross-cutting concerns

### 10.1 Authentication & authorization summary

Two token domains, inbound user-JWT only (`inherited:ticket-06@2026-11-21`):

- **User JWTs** — issued by Identity, verified locally via JWKS/static config. 8 of 9 public routes require a valid access JWT and act only on the caller's `userId` (= session `sub`): feed reads/marks, prefs GET/PUT, push-subscription POST/DELETE. `GET /v1/push/vapid-key` is the sole public-unauthenticated route returning the non-secret VAPID public key.
- **Service JWTs** — outbound only: `reminder-engine`/`event-consumer` mint `aud=medo-schedule-dose`, `aud=medo-care`, `aud=medo-identity` per call, 5-min tokens. No inbound service-JWT routes exist — the service exposes nothing to peers.

Authz level per contract is stated in §7.1; the distinctive Notification rules: there is **no patient-scoped surface and no `check-link`** — caregiver delivery is recipient resolution from Care links + event payloads, not request authz (FR-NTF-028/029); push `endpoint` ownership is bound to `userId` at subscribe time and re-verified on every send-path lookup; non-mutable categories (dose reminders, auth emails, invite email) ignore prefs entirely while mutable categories suppress push/email/local but still record feed rows (FR-NTF-015).

### 10.2 Observability binding

Per `platform-observability.md@2026-11-21` with Notification deltas:

- Logs: Pino JSON, `service=notification`, `requestId`/`eventId` correlation; **never log push `endpoint` URLs or payloads beyond request-scoped need** (bearer capability + health-adjacent content, NFR-NTF-04/05).
- `GET /metrics` (service-JWT gated, internal): fixed RED set + Notification counters — feed rows written/read, unread-count calls, prefs updates, push-subs registered/pruned/deleted, push sent/failed/pruned/retried per outcome class, emails sent/failed per type (invite/verify/reset/fallback), `/doses/due` poll count+latency, per-job run success/fail ×4, events consumed per type + dedup hits, `dead_letters` count, directory-cache hit/miss (PRD NFR-NTF-06).
- Sentry project: `medo-notification` (DSN via env/SSM).
- `GET /health` public liveness; `GET /ready` internal readiness — dependency checks: own `notification_db` ping + `broker_db` ping (consumer + watchdog). Deps named: `notification_db`, `broker_db`. External providers (Resend, push endpoints, upstream REST) are NOT readiness deps — they degrade per §10.3.

### 10.3 Resilience binding

Notification's dependency rows from `platform-quality-baseline.md#resilience-defaults@2026-11-21`:

| Dependency | Binding |
|---|---|
| Own Postgres (`notification_db`) | 5 s fast-fail → 503 on routes; jobs abort tick, retry next run; cited, no delta |
| Schedule & Dose `GET /v1/doses/due` (internal REST row) | 3 s timeout + 1 retry/200 ms → **tick aborted** + log + Sentry; next minute retries; reminders lag ≤1 tick, never silently lost beyond ledger bounds (FR-NTF-011a); cited |
| Care `GET /v1/care/patients/{id}/links` (internal REST row) | 3 s timeout + 1 retry/200 ms → **per-patient sends skipped that tick** — no partial recipient sets (FR-NTF-012c); cited |
| Identity `GET /v1/users/{id}` (internal REST row) | 3 s timeout + 1 retry/200 ms → ≤60 s directory cache absorbs blips; beyond TTL, email-dependent sends + orphan-purge batches skipped + Sentry; **push sends unaffected** (no directory needed); cited |
| `broker_db` event transport (9 consumers, no publisher) | consumer retry built into `@medo/eventing`; 5 attempts → `dead_letters`; cited |
| Resend API (external) | 10 s timeout + 2 retries exp. backoff → **fail-open**: log + Sentry, feed rows still recorded, no queue, no crash (FR-NTF-019; baseline matrix); cited |
| Browser push endpoints (external) | 404/410/403-VapidPkHashMismatch → inline prune; 429/5xx → bounded retry honoring `Retry-After` then drop + metric; per-subscription isolation (FR-NTF-010); cited |

Inbound callers: the combined frontend only (9 public routes via Caddy). No service calls Notification — it exposes no internal routes.

### 10.4 Rate limiting & caching

Per `inherited:ticket-09@2026-11-21`: per-service Fastify plugin, in-memory sliding window; internal service-JWT routes exempt (none exist here); 429 + `Retry-After`. Notification deltas: `GET /v1/push/vapid-key` is the only public-by-IP route (30/min/IP); all session routes use auth'd classes — reads 300/min/userId, writes 60/min/userId. Caches: the **Identity directory cache** in `identity-client` — ≤60 s TTL, `ProfileChanged`/`AccountDeleted` event-invalidation per ticket 09; push sends never depend on it. No other caches — feed reads are indexed queries; the due-poll and links reads are deliberately uncached (freshness = correctness, DG-NTF-1/3). In-memory rate-limit windows valid because single-instance (`inherited:ticket-09`).

### 10.5 Error handling & input protection

Standard JSON error body platform-wide; `Retry-After` on 429; fail-cleanly rule (clear 4xx/5xx, never crash/hang; degrade where cheap; no silent data loss) per `platform-quality-baseline.md#availability`. DTO-at-boundary with Zod validation at `webapi-public` (`inherited:ticket-01@2026-11-20` libs). Response posture: malformed cursor → rejected/empty per pagination contract; mark-read on foreign/missing row → not-found/denied; prefs PUT with non-toggle fields → 4xx reject (FR-NTF-006); push-subscription POST with malformed/non-HTTPS/unknown-host endpoint or missing `keys.{p256dh,auth}` → 4xx reject (FR-NTF-008 — SSRF guard at write time AND send time); unknown subscription id on DELETE → not-found/idempotent no-op; empty feed → empty page, not error.

### 10.6 Sensitive-data handling

PII/secrets inventory (PRD §9.5, NFR-NTF-05): user emails + display names (directory reads, event payloads, email sends); medicine names/dosage/scheduled time inside push payloads — health-adjacent content visible on lock screens, **accepted v1 constraint** (FR-NTF-016); push `endpoint` URLs = **bearer capabilities** — stored like secrets, never logged, host-allowlisted at write and send; VAPID **private** key + `RESEND_API_KEY` in env/SSM, never in DB or logs; the VAPID **public** key is served by `vapid-key` route by design (non-secret). `notification_db` holds per-user private rows only — purged wholesale on `AccountDeleted`. Event payloads carry minimal fields per catalog conventions (data minimization). No backups in v1 — accepted risk.

## 11. Security architecture

### 11.1 Trust boundaries

| Boundary | Mechanism | Binding |
|---|---|---|
| Internet → Caddy → Notification (public routes) | explicit public-route table only; unlisted = 404; user JWT verified per-service; `vapid-key` public by design | `inherited:ticket-05@2026-11-21` |
| Internal routes → Notification | **none exist** — no internal REST surface; nothing to gate inbound | catalog §Notification internal REST = None |
| Notification → Schedule & Dose / Care / Identity | per-service JWTs minted per call (`aud`-scoped, 5-min) | `inherited:ticket-06@2026-11-21` |
| Notification → Resend | `RESEND_API_KEY` via env/SSM; TLS-only API | Map 2 ticket 09 research |
| Notification → browser push endpoints | VAPID JWT-signed POSTs; endpoint host allowlist (SSRF guard) at store AND send | FR-NTF-008/010; research web-push.md |
| Frontend → API | `Authorization: Bearer` access JWT; refresh cookie `HttpOnly; Secure; SameSite=Lax; Path=/v1/auth`, host-only on `api.simmaps.com`, set by Identity via proxy | `inherited:ticket-05@2026-11-21`; domain ticket 01 |
| CORS | terminated once at Caddy; exact-origin allowlist + `Allow-Credentials`; no wildcard+credentials | `inherited:ticket-05@2026-11-21` |

### 11.2 Token lifecycle binding

Notification is stateless-verify only for inbound and mint-per-call for outbound (`inherited:ticket-06@2026-11-21`):

- User access JWTs: 25-min stateless, verified via Identity JWKS/static config; revocation lag ≤25 min accepted platform-wide.
- Refresh/session lifecycle: entirely Identity-owned — Notification has no obligation beyond rejecting expired/invalid access JWTs.
- Service JWTs: 5-min aud-scoped, minted per call for `/v1/doses/due` (`aud=medo-schedule-dose`), `patients/{id}/links` (`aud=medo-care`), `users/{id}` (`aud=medo-identity`) — no caching of minted tokens.
- VAPID keypair: ECDSA P-256; **private key in env/SSM** (rotation = config change + redeploy or SSM update; clients refetch `vapid-key` — FR-NTF-007); old-key subscriptions die on next send via 403-VapidPkHashMismatch → inline prune → client resubscribes (FR-NTF-010c). VAPID rotation runbook detail = LLD/ops.
- No `actorId`/identity fields are trusted from clients — all user scoping derives from the verified session `sub`.

### 11.3 Data exposure analysis

- Feed DTOs: `{id, type, title, body, createdAt, readAt}` — own rows only (`userId` = `sub` filter enforced in every query); no internal fields, no cross-user visibility possible by construction (FR-NTF-001/003).
- Prefs DTOs: exactly `{refillAlerts, careLinkNotifications}` — absent row reads as both ON; non-toggle input rejected at boundary.
- Subscription DTOs: `{id, endpoint, createdAt}` — endpoint echoed only to its owning session (it is a bearer capability; whether the list/read surface echoes it back is LLD DTO detail — no list route exists in v1 contract, POST returns the created row).
- Push payloads: fixed compact schema {title, body, tag, data{doseId…}} ≤ ~4 KB; medicine name/dosage/time only — no PHI beyond accepted constraint (FR-NTF-016); `data` carries opaque IDs for SW actions.
- Email content: Resend templates render `{displayName, inviteLink|verifyLink|resetLink, expiry, medicine context}` — links are single-use/expiring per producer contracts; template content = LLD detail (OQ-NTF-06 partial).
- Internal DTOs: none exposed — the service has no internal routes; outbound calls consume catalog DTOs only.
- PII classes: emails, display names, health-adjacent push content, bearer-capability endpoints at rest in `notification_db`; `userId`-shaped references elsewhere.

### 11.4 Abuse controls

| Control | Binding |
|---|---|
| Public-by-IP 30/min on `vapid-key` (only unauthenticated route) | `inherited:ticket-09@2026-11-21` |
| Auth'd read 300/min/userId on feed/prefs GETs; write 60/min/userId on marks/prefs PUT/subscription POST+DELETE | `inherited:ticket-09@2026-11-21` |
| Session routes act only on caller `userId` — cross-user feed/prefs/subs access impossible | FR-NTF-028/001/003/005/009 |
| Push endpoint SSRF guard — HTTPS + known push-service host allowlist at subscribe AND before every send | FR-NTF-008b/010 |
| Push endpoint never logged; treated as bearer secret | NFR-NTF-04/05 |
| Non-toggle pref fields rejected — prefs surface cannot be expanded silently | FR-NTF-006a |
| Per-`eventId` + per-(dose,window,recipient,channel) dedup — replay/duplicate floods cannot multiply sends | FR-NTF-013/023; HD-NTF-02 |
| Resend daily-quota fail-open — abuse of email path degrades to Sentry, never crash/queue-flood | FR-NTF-019 |
| Poison/malformed event payloads → zod validation → failed attempt → `dead_letters` after 5 | `@medo/eventing` + §8.1 |

No new security choice beyond HD records — nothing flagged for approval.

## 12. Deployment topology and assumptions

### 12.1 Runtime & platform binding

Node.js + TypeScript + Fastify + Drizzle (`inherited:ticket-01@2026-11-20`); `notification` container in the shared Docker Compose stack on AWS EC2 `t3.micro` (ap-south-1 recommended) with five peer services + one Postgres container hosting `notification_db` among six logical DBs (`inherited:ticket-02/03@2026-11-20/21`). Frontend on Vercel at `app.simmaps.com` (`inherited:.scratch/medo-hld/issues/01-domain-selection.md@2026-11-22`).

### 12.2 Entry path & network position

`app.simmaps.com` (browser) → `api.simmaps.com` → Caddy public-route table → `notification` container for all 9 public routes (`vapid-key` is the only unauthenticated row). No internal routes exist — nothing is reachable service-to-service inbound; Notification reaches Schedule & Dose, Care, and Identity directly on the Docker network for its three consumed reads; events flow via `broker_db` tables in the same Postgres container; Resend and browser push endpoints are the only external egress beyond the platform (`inherited:ticket-05/07`).

### 12.3 Environments & secrets

Local Docker Compose dev + single AWS prod; no staging (`inherited:ticket-02@2026-11-20`). Secrets: `.env` local / SSM Parameter Store prod via instance IAM role — Notification's secrets: service private key (mint `aud=medo-schedule-dose`/`aud=medo-care`/`aud=medo-identity` calls), DB credentials, Sentry DSN, **VAPID private key**, **`RESEND_API_KEY`** (`inherited:ticket-02/06/08`). Resend sending-domain DNS verification (`notify.simmaps.com` or chosen sender identity — HD-NTF-06) is a deploy-time prerequisite for email flows.

### 12.4 Resource & scaling assumptions

Single instance per service; RAM footprint class small-to-moderate (Fastify service + one `node-cron` scheduler with four tasks + nine event consumers; no media processing). In-memory rate-limit windows and the Identity directory cache valid because single-instance (`inherited:ticket-09@2026-11-21`) — documented exceptions; stores swappable if horizontal scaling arrives. `reminder-email-tick` is the hot loop — one `/doses/due` poll set per minute plus fan-out bounded by doses × windows × recipients (low hundreds of thousands sends/day worst case at envelope, NFR-NTF-03); feed/prefs/subscription routes are ordinary session traffic; event volume is tens/day. Push send concurrency is per-subscription isolated — a slow vendor endpoint cannot stall the tick beyond its bounded retry budget (tick must complete < 60 s, NFR-NTF-01).

### 12.5 Health, jobs hooks & deploy checks

- `GET /health` — public liveness (UptimeRobot target via gateway).
- `GET /ready` — internal readiness; checks `notification_db` ping + `broker_db` ping.
- Deploy: `medo-infra` `deploy.sh` health-gates `/health`+`/ready` ~60 s, auto-rollback to `.last-good` (`inherited:.scratch/medo-hld/issues/02-cicd-deploy-mechanism.md@2026-11-23` — identical binding across all HLDs).
- Jobs hooks: one embedded `node-cron` scheduler hosts four named tasks inside the service process per `scheduled-jobs.md#notification-service@2026-11-21` — `reminder-email-tick` every minute, `feed-retention` daily `04:00 UTC`, `push-orphan-purge` weekly `Sun 04:30 UTC`, `broker-watchdog` daily `05:00 UTC`. All stateless ticks: failure = log + Sentry + next-tick retry; each exposes a job success/fail counter on `/metrics`.

### 12.6 Assumptions register

| Assumption | Owner | Revisit trigger |
|---|---|---|
| Region ap-south-1 confirmed at AWS deploy | user | EC2 provisioning |
| Elastic IP reserved for stable `api.simmaps.com` A-record | user | DNS cutover (`inherited:ticket-01` carried note) |
| Cloudflare free-tier front layer deferred to V2 | user | V2 planning |
| Vercel preview deploys have no login in v1 | user | first preview needing auth |
| Single instance per service holds for Notification's deploy lifetime — required for tick exclusivity and in-memory caches | user/ops | first horizontal-scaling need (job leader-election + cache/limit store swap per ticket 09) |
| `notification_db` logical DB + dedicated DB user provisioned by compose/migration tooling | LLD | LLD persistence design |
| SSM Parameter Store reachable from EC2 instance role for secrets (incl. VAPID private key + `RESEND_API_KEY`) | user/ops | AWS deploy (`inherited:ticket-02`) |
| Schedule & Dose, Care, Identity reachable on Docker network for sync calls | ops | compose topology change |
| Resend account + verified sending domain provisioned before first deploy needing email | user/ops | deploy checklist (OQ-NTF-06/HD-NTF-06) |
| VAPID keypair generated once and stored in SSM/`.env` — no auto-rotation in v1 | user/ops | first key-compromise or rotation need |
| `/v1/doses/due` window-class enum + response fields stable (Schedule & Dose contract) | Schedule & Dose HLD/LLD | contract change — additive-only rule protects consumers |

## 13. Scalability, performance and capacity

Cited envelope (`platform-quality-baseline.md#load-envelope@2026-11-21`): <50 concurrent users, <5k dose events/day, <10k catalog entries, single `t3.micro` sizing. Latency classes (`#latency-targets`): public reads <300 ms p95 (feed list/unread-count/prefs GET/vapid-key), public writes <500 ms p95 (mark-read, read-all, prefs PUT, subscription POST/DELETE), internal <200 ms p95 — consumed reads (`/v1/doses/due`, links, users) must stay cheap for their providers; `reminder-email-tick` full fan-out completes < 60 s so the next minute's tick is never skipped (NFR-NTF-01).

Notification's position in the envelope — the platform's delivery edge:

- `reminder-email-tick` is the only hot loop: one `/doses/due` poll per window class per minute + fan-out bounded by due doses × recipients × devices — low hundreds of thousands push sends/day worst case, trivial for web-push endpoints (NFR-NTF-03).
- Feed/prefs/subscription routes are indexed `notification_db` queries — feed rows bounded by care/refill event rate (tens/day) + retention purges; ledger rows bounded by doses × recipients, purged at 30d.
- Event consumption is sequential per `@medo/eventing` offsets; volume is tens of events/day — consumer lag is a non-issue at envelope, watched by `broker-watchdog`.
- Push send concurrency: per-subscription isolation with bounded retry — a slow vendor endpoint consumes at most its retry budget; the tick's 60 s bound is the design constraint (NFR-NTF-01), not throughput.
- Stress point: none beyond envelope; the binding constraint is **timing correctness** — per-minute windows, max-2-emails-per-dose, snooze re-ping semantics, at-least-once redelivery (PRD §1).

Scaling model: scale-up-then-horizontally-per-service — single instance now; design must not preclude horizontal scaling. Statelessness holds: all durable state in `notification_db`; non-scalable components are the in-memory rate-limit window and directory cache (documented exceptions, swappable stores — `inherited:ticket-09`). Horizontal scaling would additionally require job leader-election for the `node-cron` scheduler and per-consumer-group offset partitioning — documented exception path, not built in v1.

## 14. Failure, recovery and degraded operation

| Dependency/Contract/Event | Failure mode | Required behavior | Mechanism class | HD-ref |
|---|---|---|---|---|
| `notification_db` | timeout/unavailable | 503 JSON on routes; all jobs abort tick; all consumers pause (offset not advanced) | fast-fail per baseline | — |
| Schedule & Dose `GET /v1/doses/due` | timeout/error during tick | tick aborted + log + Sentry; next minute retries; reminders lag ≤1 tick — hourly window covers gaps; no partial sends for that poll cycle | fail-safe abort per baseline | HD-NTF-03 |
| Care `patients/{id}/links` | timeout/error during tick/event reaction | that patient's sends skipped entirely — no partial recipient sets; next tick/event-retry recovers | fail-safe skip per FR-NTF-012c | HD-NTF-03 |
| Identity `GET /v1/users/{id}` | timeout/error; cache expired | ≤60 s cache absorbs blips; beyond TTL, email-dependent sends + orphan-purge batches skipped + Sentry; push sends + feed rows unaffected | cache-absorbed degrade per baseline | HD-NTF-03 |
| Resend API | timeout/5xx/429 daily-quota | 10 s + 2 retries exp. backoff → fail-open: log + Sentry, feed rows still recorded, no queue, no crash | fail-open per baseline | HD-NTF-06 |
| Browser push endpoint | 404/410/403-VapidPkHashMismatch | subscription pruned inline — never retried | inline prune per FR-NTF-010 | HD-NTF-05 |
| Browser push endpoint | 429/5xx | bounded retry honoring `Retry-After` → drop + metric; other recipients unaffected | bounded retry + isolation | HD-NTF-05 |
| `broker_db` event transport | consumer failure / poison payload | sequential retry → `dead_letters` after 5 attempts; zod validation failure counts as failed attempt; manual replay only; `broker-watchdog` alerts | `@medo/eventing` per baseline | HD-NTF-07 |
| `reminder-email-tick` | tick overlap / crash mid-tick / restart | stateless retry next tick; ledger dedup prevents double-send; doses still inside windows reappear in next poll; ≤60 s end-to-end precision bound | ledger-guarded stateless tick | HD-NTF-02 |
| `feed-retention` / `push-orphan-purge` / `broker-watchdog` | job failure | stateless tick — log + Sentry + next-run retry; retention lag self-corrects next run | stateless tick per `scheduled-jobs.md` | — |
| Duplicate/redelivered event (any of 9) | at-least-once delivery | per-`eventId` dedup → one feed row set, one email max, one push cycle | idempotent consumer | HD-NTF-07 |
| `AccountDeleted` while tick in flight | purge races in-flight sends | purge wins; subs deleted → subsequent sends fail/prune; no resurrection; in-flight send may complete once (accepted ≤60 s bound) | purge precedence + prune-on-send | HD-NTF-07 |
| Caregiver link ends between ticks | `links` returns active only | next tick excludes ended caregiver; in-flight tick may complete (≤60 s grace, consistent with instant-revoke) | freshness-per-tick | HD-NTF-03 |
| Dose marked between due-poll and push send | snapshot ≤ ~60 s stale | one stale push possible — accepted v1 race; ledger prevents repeats; email fallback re-checks via fresh poll state | accepted bound per PRD §8 | HD-NTF-02 |
| Snoozed dose reappears | `snoozedUntil` passes | exactly one re-ping under its current window class; hourly rhythm resumes | ledger window-class keys | HD-NTF-02 |
| Midnight missed-lock | missed dose enters due set | missed push (patient+caregiver) + final fallback email; locked = no further windows | upstream state + ledger bounds | HD-NTF-02/06 |
| Outcome edited after reminders sent | dose leaves/re-enters due set | corrected state gets correct remaining pings only — ledger keys on window-class | ledger window-class keys | HD-NTF-02 |
| `AccountDeleted` redelivery | duplicate event | already-purged stores → nothing to delete | idempotent consumer | HD-NTF-07 |
| Subscribe POST for endpoint owned by another userId | device changed hands | upsert keyed (userId, endpoint) reassigns row to new owner — decided HD-NTF-08 | ownership-transfer rule | HD-NTF-08 |
| VAPID key rotation | old-key subscriptions | 403-VapidPkHashMismatch → inline prune; clients refetch `vapid-key` on app open; resubscribe under new key | prune + client refetch | HD-NTF-05 |
| Push payload oversize / non-ASCII medicine names | > ~4 KB plaintext | fixed compact payload schema; truncation rule = LLD if needed | schema bound | §11.3 |
| User with zero push subscriptions | no devices registered | push fan-out skips silently; email fallback unaffected | natural empty fan-out | — |
| Malformed/forged push endpoint | SSRF attempt | host allowlist rejects at write AND send — double guard | business guard | HD-NTF-05 |
| `broker_db` consumer lag | sequential offsets | `broker-watchdog` counts lag → Sentry; consumers retry → `dead_letters` after 5 | watchdog + retry | HD-NTF-07 |
| Any route | malformed input/DTO violation | 4xx JSON; never crash | Zod validation at WebAPI | — |

### 14.1 Degraded modes & user-visible behavior

- `notification_db` down: all routes + all jobs + all consumers return clean 503/pause — feed/prefs/push-subscription surfaces empty; frontend degrades per its own contract (frontend-map degraded states; frontend HLD owns UX detail).
- Schedule & Dose down: `reminder-email-tick` aborts each minute — **reminders pause entirely** (the only dose-state input); doses still inside windows reappear when the poll recovers — self-healing, no catch-up job needed because the poll is the truth source; feed/prefs/subscription routes and event consumers unaffected.
- Care down: reminder sends for patients needing caregiver resolution skip that tick (patient-only partial sets are deliberately NOT sent — FR-NTF-012c fail-safe); event reactions needing links retry per `@medo/eventing`; feed rows not needing links still write.
- Identity down: directory cache (≤60 s) absorbs blips; beyond TTL, email fallback + auth/invite emails + orphan-purge batches skip + Sentry; **push reminders and feed rows unaffected** (they need no directory).
- Resend down: transactional + fallback emails fail open — log + Sentry; feed rows still recorded; invite emails recoverable via Care resend path; dose reminders (push) unaffected.
- Push-provider outage (all endpoints): reminders degrade to in-app feed + Today screen + email fallback; no crash; per-endpoint failures isolated.
- `broker_db` down: consumers pause (offset not advanced); reactions resume on recovery — at-least-once preserved; `broker-watchdog` itself pauses (it reads `broker_db`).
- No cheap degrade for correctness: due-poll answers are never defaulted, links answers are never partial, ledger dedup is never bypassed — correctness over availability throughout (DG-NTF-1/2/3).

### 14.2 Recovery semantics

- Restart/deploy: fully safe — all durable state in `notification_db`; sessions are Identity-owned and unaffected; in-memory rate-limit windows + directory cache reset (self-heal within TTL — accepted, ticket 09); all four jobs resume on next tick; consumers resume from `last_event_id`.
- Event redelivery: `last_event_id` advances only after successful reaction → at-least-once; processed-event markers + ledger keys make replays no-ops (`inherited:ticket-07`).
- Dead letters: manual replay per `@medo/eventing`; **Notification `broker-watchdog` is the sole platform dead-letter purger** (>30d) — no other service owns that duty (`scheduled-jobs.md#platform-level`).
- Reminder catch-up: no catch-up job exists or is needed — `/v1/doses/due` is re-polled fresh every minute; doses still inside their windows (hourly class covers gaps) reappear naturally; missed-locked doses appear under the midnight window on the next healthy tick.
- Ledger catch-up: ledger entries are written per send; a crash between send and ledger-write can produce at most one duplicate within the window — bounded and accepted (HD-NTF-02); the next tick's dedup check prevents recurrence.
- Orphan subscriptions: weekly `push-orphan-purge` heals subscriptions whose users vanished outside `AccountDeleted` flow; directory failures skip (not delete) batches — self-correcting next week.

### 14.3 Idempotency bindings per retryable command group

| Command group | Idempotency mechanism class |
|---|---|
| `GET /v1/notifications*` reads | natural — read-only; cursor is opaque, malformed → rejected/empty |
| `POST /v1/notifications/{id}/read`, `POST /v1/notifications/read-all` | natural — repeat calls are no-ops (`readAt` already set) |
| `GET/PUT /v1/notification-preferences` | natural — GET lazy-creates defaults; PUT upserts the same two fields |
| `POST /v1/push-subscriptions` | natural — upsert keyed (userId, endpoint); repeat POST updates, never duplicates; cross-user endpoint reassigns ownership (HD-NTF-08) |
| `DELETE /v1/push-subscriptions/{id}` | natural — repeat → not-found/no-op; own-rows only |
| `reminder-email-tick` job | natural — ledger dedup per (doseId, windowClass, recipientUserId, channel); fresh poll each tick; stateless retry |
| `feed-retention` job | natural — purge predicates are set-deletions; re-run idempotent |
| `push-orphan-purge` job | natural — purge predicate re-evaluated per run; directory-failure batches skipped not deleted |
| `broker-watchdog` job | natural — count + threshold alert + >30d purge are all re-runnable; Sentry event may repeat (accepted) |
| Event consumers (all 9) | natural — per-`eventId` processed-marker dedup; reactions are set-writes/feed-inserts/emails bounded by ledger+dedup |
| `AccountDeleted` consumer | natural — purge is set-deletion across four stores; redelivery finds nothing |
| Push sends | natural — ledger records before/with send; endpoint prune makes dead subs unreachable; per-window dedup prevents repeats |
| Email sends (Resend) | natural — per-`eventId` dedup for event-driven; per-(dose,seq,recipient) ledger for fallback max-2; fail-open means no queue-replay duplicates |

## 15. Operations: scheduled jobs, health and maintenance

One `node-cron` scheduler, four named tasks — all rows verbatim from `scheduled-jobs.md#notification-service@2026-11-21` plus the PRD-noted delta:

| Job | Cadence | Purpose | Failure behavior |
|---|---|---|---|
| `reminder-email-tick` | Every minute | `GET /v1/doses/due` on Schedule & Dose → Web Push for T−30/T/T+1hr/hourly reminder windows; same fresh response evaluates email fallback (one email at T+1hr if unmarked + one at midnight missed, max 2/dose) | stateless tick — log + Sentry + next-tick retry; tick-abort on upstream failure; ledger dedup prevents double-send |
| `feed-retention` | Daily `04:00 UTC` | Purge feed rows: 90d unread / 30d after read **+ delivery-ledger rows > 30d (PRD delta FR-NTF-024)** | stateless tick — log + Sentry + next-run retry |
| `push-orphan-purge` | Weekly `Sun 04:30 UTC` | Purge push subscriptions whose userId no longer resolves via Identity directory; directory-failure batches skipped not deleted | stateless tick — log + Sentry + next-run retry |
| `broker-watchdog` | Daily `05:00 UTC` | Count `broker_db.dead_letters` + total outbox backlog → Sentry event on non-zero/threshold; **sole writer** purging dead letters > 30d | stateless tick — log + Sentry + next-run retry |

Zero jobs invented, zero omitted — the four rows match the inventory exactly; the ledger-retention delta lives inside `feed-retention` per PRD §6.1 (not a fifth job). Web Push 404/410 subscription pruning happens inline at send time, not in a job (`scheduled-jobs.md` note).

### 15.1 Health surface & readiness deps

`GET /health` public liveness; `GET /ready` internal readiness checking `notification_db` ping + `broker_db` ping (§12.5, §10.2). Metrics deltas listed in §10.2. External providers (Resend, push endpoints, upstream REST) are explicitly NOT readiness deps — they degrade per §10.3/§14.1.

### 15.2 Retention & maintenance duties owned

- `feed-retention` job: feed rows 90d-unread/30d-read + delivery-ledger rows >30d (daily `04:00 UTC`).
- `push-orphan-purge` job: subscriptions whose userId no longer resolves (weekly `Sun 04:30 UTC`).
- `broker-watchdog` job: `dead_letters` + outbox-backlog counts → Sentry; >30d dead-letter purge — **sole platform writer**.
- Inline (not jobs): push-subscription prune on 404/410/403 at send time; outbox-row deletion N/A (no publisher); processed-event marker expiry aligned to ledger horizon (LLD tunes).
- `AccountDeleted` consumer: purges subs + feed + prefs + ledger + dedup markers for the user (single tx).
- Backups: none in v1 — accepted risk, stated.

## 16. Design decisions register

### HD-NTF-01: Internal block decomposition (no internal surface)

- Status: accepted
- Context: §5 requires logical building blocks at responsibility granularity before LLD can place code (hld-standard §3.5; Architecture Standard layer model); the service's distinguishing shape is a pull-model reminder engine + 9 event consumers + zero exposed internal routes.
- Options: (a) single "notification module" block — rejected: mixes four Core stores, two Application orchestrators, five Infrastructure clients, one WebAPI surface; LLD would re-derive boundaries; (b) per-route blocks — rejected: fragments shared aggregates; (c) responsibility blocks aligned to Core stores + Application orchestrators + WebAPI/Infrastructure shells — chosen.
- Decision: fifteen blocks per §5 table — WebAPI (`webapi-public`, `rate-limit`), Core (`feed-core`, `prefs-core`, `push-subscription-core`, `delivery-ledger`), Application (`reminder-engine`, `event-consumer`, `account-deletion-consumer`), Infrastructure (`schedule-dose-client`, `care-client`, `identity-client`, `push-provider-client`, `email-provider-client`, `persistence`, `eventing`). No `webapi-internal` block exists because the catalog exposes zero internal routes.
- Rationale: mirrors Architecture Standard four-layer responsibilities; every contract/event traces to exactly one primary block; the pull-engine vs event-reactor split maps to the service's two off-request drivers; peer/provider I/O isolated in Infrastructure clients keeps Core transaction-free of network calls.
- Consequences: LLD maps blocks to modules/folders; adding a block later = HLD revision.
- Inherited: no
- Links: §4.3, §5, §7, FR-NTF-028, Architecture Standard layer responsibilities

### HD-NTF-02: Delivery-ledger idempotency model

- Status: accepted
- Context: FR-NTF-013/014/023 require at-most-once-per-window push, max-2-emails-per-dose, snooze re-ping as a new send opportunity, and per-`eventId` outward-action dedup — all durable across restarts and tick overlap; the ledger is operational (30-day retention), not history.
- Options: (a) in-memory send-set per tick — rejected: duplicates across restarts/overlaps, cannot enforce max-2 email across days; (b) derive dedup from `/doses/due` response flags — rejected: the poll carries no send-history; Schedule & Dose owns no reminder state by design (Map 2 t05); (c) persisted delivery ledger keyed (doseId, windowClass, recipientUserId, channel) + per-`eventId` processed markers — chosen.
- Decision: `delivery-ledger` records one row per outward send attempt keyed (doseId, windowClass, recipientUserId, channel) for reminder sends and (eventId) for event-driven sends; the send path checks-then-records inside the reaction; ledger rows purge at 30 days via `feed-retention` delta. Push dedup key = (doseId, windowClass, recipientUserId, channel=push); email fallback dedup = (doseId, emailSeq∈{1,2}, recipientUserId, channel=email) enforcing the max-2 bound structurally. A dose re-appearing under a NEW window class (snooze expiry, outcome-edit re-entry) is a new key → exactly one re-ping, never a duplicate.
- Rationale: satisfies all three idempotency requirements with one mechanism; durable across restarts (AC-NTF-014c); window-class keying makes snooze/edit semantics emerge naturally rather than via special cases; 30-day retention bounds table growth at envelope scale.
- Consequences: LLD defines exact key encoding + write ordering (record-before-send vs send-then-record — §6.3 documents the accepted at-most-one-duplicate bound); ledger is never user-visible.
- Inherited: partial — max-1-per-window + max-2-email requirements `inherited:PRD@1.0#FR-NTF-013/014`; mechanism is new.
- Links: FR-NTF-013/014/023, AC-NTF-013a-c, AC-NTF-014a-d, §6.1/§6.3, §14.3, HD-NTF-06

### HD-NTF-03: Reminder-engine recipient resolution & failure policy

- Status: accepted
- Context: FR-NTF-011/012/014/029 require per-minute `/doses/due` polling, Patient + all-linked-Caregiver recipient sets, per-window-class caregiver filtering (backup alarm T+1hr+), email fallback evaluated from the same fresh response, and fail-safe behavior on each dependency.
- Options: (a) cache recipient sets across ticks — rejected: stale links/emails violate instant-revoke semantics and the "fresh poll" correctness model; (b) resolve per due dose per tick — chosen: `care-client` links + `identity-client` directory (≤60 s cache only for directory, never for links) evaluated inside each tick; per-patient failure isolation — a links/directory failure skips THAT patient's sends entirely rather than sending partial recipient sets.
- Decision: `reminder-engine` polls `/doses/due` once per window class per tick; for each due dose it resolves the patient + active caregivers via `patients/{id}/links` (uncached — active-only answers keep ended links out automatically), resolves `{displayName, email?}` via `users/{id}` (≤60 s event-invalidated cache), applies window-class filtering (patient subscriptions receive all windows; caregiver subscriptions only T+1hr/hourly/missed backup-alarm classes), evaluates email fallback from the SAME poll response (no second upstream call — PRD §13 assumption), and records every send in the ledger. Dependency failures: `/doses/due` down ⇒ whole tick aborts; links down ⇒ that patient's sends skipped; directory expired+down ⇒ email sends skipped, push unaffected.
- Rationale: matches the pull-model boundary (zero dose state stored, DG-NTF-1); no-partial-recipient-sets prevents patient-only spam when caregivers should also be alerted (FR-NTF-012c); uncached links keep Care Link end semantics honest; single-poll email evaluation honors the PRD's freshness assumption.
- Consequences: LLD implements window-class → recipient-matrix mapping once the `/doses/due` enum lands (`OQ-HLD-SCH-01` on the Schedule & Dose side); tick duration bound <60 s drives send-concurrency design.
- Inherited: partial — pull model + recipient rules `inherited:PRD@1.0#FR-NTF-011/012/014` + Map 1 t06/Map 2 t05; resolution architecture is new.
- Links: FR-NTF-011/012/014/029, AC-NTF-012a-c, §8.4 FIG-NTF-04-1, §14 rows SCH-DUE/CARE-LINKS/ID-DIRECTORY

### HD-NTF-04: Preference enforcement point & non-mutable set

- Status: accepted
- Context: FR-NTF-005/006/015 require exactly two toggles, default ON, strict PUT validation, send-time evaluation, muted ⇒ no push/email/local but feed rows still recorded, and a fixed non-mutable set (dose reminders, auth emails, invite email).
- Options: (a) evaluate prefs at event-consume time and bake the decision into stored intent — rejected: a toggle flipped between consume and send would be ignored (FR-NTF-006b requires latest-wins); (b) evaluate at send time inside each reaction — chosen: `prefs-core` is consulted per recipient immediately before provider I/O; feed-row writes bypass the pref gate entirely (they are the record, not the ping).
- Decision: every outward send path — reminder pushes, refill pushes, post-link Care Link pushes, fallback/event emails — calls `prefs-core` at send time; the mutable categories are exactly `refillAlerts` (refill pushes) and `careLinkNotifications` (post-link Care Link pushes/feed-triggered sends); the non-mutable set is dose reminders, auth emails (verify/reset), and the Care Link invite email — these code paths never consult prefs. Muted ⇒ skip provider call, still write the feed row where the reaction produces one.
- Rationale: satisfies AC-NTF-006b (toggles take effect next send decision) and the Map 3 t10 mute semantics structurally; the non-mutable set is enforced by construction (those paths have no pref check to bypass) rather than by policy flag.
- Consequences: LLD ensures no send path omits the pref gate for mutable categories; the non-mutable set is documented in code review checklist.
- Inherited: yes — two-toggle scope + mute semantics + non-mutable rule `inherited:PRD@1.0#FR-NTF-005/006/015/017` + Map 3 t10 + user decision 2026-11-22 (OQ-NTF-02 resolved: invite email non-mutable/always-sent).
- Links: FR-NTF-005/006/015/017, AC-NTF-005a/006a-b/015a-c/017c, §5 `prefs-core`, OQ-NTF-02 → resolved-by PRD

### HD-NTF-05: Push delivery pipeline — pruning, retry, payload bounds

- Status: accepted
- Context: FR-NTF-007/008/010/016 require VAPID-signed sends per subscription with payload ≤ ~4 KB, bounded TTL/Urgency/Topic, inline pruning on 404/410/403-VapidPkHashMismatch, bounded retry on 429/5xx honoring `Retry-After`, per-subscription isolation, and SSRF guard on endpoints.
- Options: (a) hand-rolled Web Push — rejected upstream (Map 3 t01 locked `web-push` lib; RFC 8030/8291/8292 details error-prone); (b) send-then-prune async via job — rejected: dead endpoints would accumulate and retry budget would leak into jobs; inline prune at send is the cataloged mechanism (`scheduled-jobs.md` note); (c) `push-provider-client` owning the full send lifecycle — chosen.
- Decision: `push-provider-client` performs VAPID-signed POSTs via `web-push` per active subscription with the fixed payload schema (title/body/tag/data, ≤ ~4 KB plaintext); on 404/410/403-VapidPkHashMismatch it deletes the subscription row inline (never retried); on 429/5xx it retries with bounded attempts honoring `Retry-After` then drops + emits metric; each subscription send is isolated — one failure never blocks other recipients; endpoint host-allowlist is enforced at subscribe time AND re-checked before send (double SSRF guard). `vapid-key` route serves the current public key from config so rotation needs no redeploy contract change; rotation itself is env/SSM-managed (HD record §11.2).
- Rationale: satisfies FR-NTF-010a-d + AC-NTF-010a-d structurally; inline prune keeps subscription hygiene self-cleaning without a job; per-subscription isolation bounds blast radius; double host-check closes the forged-endpoint path even for rows written before a rule change.
- Consequences: LLD picks exact TTL/Urgency/Topic values per window class (OQ-NTF-05 → LLD, non-blocking) and payload truncation rule; VAPID rotation runbook = ops detail.
- Inherited: partial — web-push protocol + prune semantics `inherited:PRD@1.0#FR-NTF-007/008/010/016` + Map 2 t10 research + Map 3 t01 lib lock; pipeline architecture is new.
- Links: FR-NTF-007/008/010/016, AC-NTF-007a/008a-c/010a-d, §11.2/§11.3, OQ-NTF-05 → LLD

### HD-NTF-06: Transactional-email sender identity & Resend binding

- Status: accepted
- Context: FR-NTF-017/018/019 require Resend sends for invite/verify/reset/fallback emails with fail-open semantics; OQ-NTF-06 leaves template content + sending subdomain (`notify.<domain>`) open — domain selection is now resolved (`simmaps.com`, Map 5 ticket 01) but the Resend sender identity subdomain was never explicitly fixed.
- Options: (a) send from root `simmaps.com` — rejected: root-domain reputation risk + Resend recommends subdomain isolation for transactional streams; (b) `notify.simmaps.com` — chosen: follows the established `app.`/`api.`/`photos.` subdomain convention, isolates transactional-mail reputation, and is a DNS-only addition under the already-delegated Cloudflare zone; (c) defer to LLD — rejected: sender identity is a deploy prerequisite (DNS verification), not an implementation detail.
- Decision: Resend sending identity = `notify.simmaps.com` (verified sender domain/subdomain per Resend docs); `email-provider-client` uses `RESEND_API_KEY` from env/SSM with 10 s timeout + 2 retries exponential backoff → fail-open (log + Sentry, no queue). Email template content (React Email or plain templates, copy, expiry formatting) = LLD detail — **OQ-NTF-06 partially resolved**: domain fixed here, templates remain LLD.
- Rationale: consistent with the locked domain architecture; isolates mail reputation; fail-open binding matches the platform resilience matrix exactly; deploy checklist gains one DNS-verification step.
- Consequences: LLD designs templates; ops verifies `notify.simmaps.com` DNS records in Resend before first deploy needing email (§12.6 assumption).
- Inherited: partial — Resend provider choice `inherited:Map 2 ticket 09 research`; subdomain convention `inherited:.scratch/medo-hld/issues/01-domain-selection.md`; decision is new.
- Links: FR-NTF-017/018/019, AC-NTF-017a/018a/019a-b, OQ-NTF-06 → partially resolved-by HD-NTF-06, §12.3/§12.6

### HD-NTF-07: Event-consumption architecture & `AccountDeleted` purge boundary

- Status: accepted
- Context: FR-NTF-020/021/022/023 require all 9 subscribed events consumed idempotently per `eventId`, sequential in-order, with reactions spanning feed rows, pushes, emails, and a four-store purge; the service publishes nothing so no outbox exists.
- Options: (a) per-event-type consumer workers — rejected: multiplies offset bookkeeping for tens-of-events/day volume; (b) single consumer worker routing by type — chosen: one `eventing` consumer group polls `broker_db.events` sequentially, `event-consumer` routes each event to its reaction; `account-deletion-consumer` is a dedicated Application block because the purge crosses four stores in one tx (isolation + clarity, not a separate worker); (c) synchronous reaction inside the poll loop — rejected: provider I/O (Resend/push/links) inside the consumer path would stall offset advancement on vendor latency — reactions are orchestrated with bounded provider budgets, and event-consumer marks the offset only after the reaction completes or is recorded for retry.
- Decision: `eventing` runs the `@medo/eventing` sequential consumer (own-DB `last_event_id` offsets, `eventId` dedupe via processed-event markers, 5 attempts → `dead_letters`); `event-consumer` routes the 8 non-purge events to feed/push/email reactions; `account-deletion-consumer` performs the single-tx purge of push subscriptions + feed rows + prefs + ledger rows + processed-event markers for the `userId`. Provider calls inside reactions use the same bounded timeout/retry/fail-open rules as §14 — a Resend outage does not stall the consumer because fail-open completes the reaction (email skipped + Sentry) rather than erroring it.
- Rationale: at-least-once + idempotency is the platform contract (`inherited:ticket-07`); single consumer group matches event volume; dedicated purge block keeps the four-store transaction boundary explicit (mirrors sibling services' AccountDeleted consumers); fail-open provider semantics prevent vendor outages from becoming consumer lag.
- Consequences: LLD defines processed-event marker retention (aligned to ledger horizon); `broker-watchdog` observes this consumer's lag like all others.
- Inherited: partial — consumption pattern `inherited:ticket-07@2026-11-21`; routing/purge architecture is new.
- Links: FR-NTF-020/021/022/023, AC-NTF-020a-b/021a-b/022a-b/023a, §8.2/§8.4, §14.2

### HD-NTF-08: Push-subscription ownership & endpoint re-assignment rule

- Status: accepted
- Context: FR-NTF-008 upserts per (userId, endpoint) and the PRD edge-case table flags "endpoint already registered to another userId" for HLD confirmation — device changed hands (logout missed on old device, same browser profile) vs hostile re-registration.
- Options: (a) reject cross-user endpoint re-registration — rejected: strands legitimate device hand-me-downs and the old row would keep receiving the previous user's health-adjacent pushes (worse privacy outcome); (b) allow reassign — chosen: upsert keyed (userId, endpoint) moves the row to the new owner atomically; the previous owner simply loses that device (they can re-subscribe on their own devices); (c) duplicate rows per user — rejected: violates the per-(userId, endpoint) uniqueness the catalog implies and doubles sends.
- Decision: `POST /v1/push-subscriptions` upserts on (userId, endpoint) — if the endpoint exists under another userId, the row's userId is reassigned to the caller in the same write; response returns the caller's row. Combined with per-send `userId` scoping, the previous owner never receives another push on that endpoint after reassignment. `DELETE` remains own-rows-only.
- Rationale: privacy-correct (health-adjacent pushes follow the current device owner, not the stale one); matches "endpoint = bearer capability bound to a userId" model; resolves the PRD's flagged edge case at HLD level.
- Consequences: LLD implements the upsert as a single keyed write; documented in §14 row.
- Inherited: partial — upsert-per-endpoint requirement `inherited:PRD@1.0#FR-NTF-008`; reassignment rule is new.
- Links: FR-NTF-008, AC-NTF-008a, §14 row, §11.3

## 17. Traceability matrix

| PRD element (goal/FR/NFR-group) | Design element (§/block/HD) | Contract(s)/Event(s) | Verification surface |
|---|---|---|---|
| G-1 reminder push coverage (pull engine) | §5 `reminder-engine`; HD-NTF-02/03/05; §15 `reminder-email-tick` | `/v1/doses/due` consume; push endpoints; Care links + Identity directory | integration tests (fake clock) + job counter |
| G-2 email fallback max-2 correctness | §5 `reminder-engine`+`delivery-ledger`+`email-provider-client`; HD-NTF-02/06 | Resend; `/v1/doses/due`; ledger | integration tests + ledger checks |
| G-3 push subscription hygiene + VAPID | §5 `push-subscription-core`+`push-provider-client`; HD-NTF-05/08; §15 `push-orphan-purge` | push routes + endpoints; `vapid-key` | contract + integration tests (stubbed endpoints) |
| G-4 feed correctness + retention | §5 `feed-core`; §15 `feed-retention`; HD-NTF-07 | 4 feed routes; `AccountDeleted` | contract + integration tests |
| G-5 transactional email via Resend | §5 `email-provider-client`+`event-consumer`; HD-NTF-04/06/07 | 3 Identity/Care email events; Resend | integration tests (Resend stubbed) |
| G-6 two-toggle prefs + mute semantics | §5 `prefs-core`; HD-NTF-04 | 2 prefs routes; send-time gates | contract + integration tests |
| G-7 9-event idempotent consumption + 4 jobs | §5 `event-consumer`/`eventing`; HD-NTF-07; §15 all four jobs | 9 consumed events; `broker_db` | integration tests + job counters |
| FR-NTF-001…004 feed routes | §5 `feed-core` via `webapi-public`; HD-NTF-01 | 4 feed public rows | contract tests |
| FR-NTF-005/006 prefs routes | §5 `prefs-core`; HD-NTF-04 | 2 prefs public rows | contract tests |
| FR-NTF-007…010 push subs + VAPID | §5 `push-subscription-core`+`push-provider-client`; HD-NTF-05/08 | 3 push public rows; push endpoints | contract + integration tests |
| FR-NTF-011…014 reminder engine | §5 `reminder-engine`; HD-NTF-02/03 | `/v1/doses/due`, links, directory, ledger | integration tests (fake clock, duplicate tick) |
| FR-NTF-015…016 pref enforcement + payload | §5 `prefs-core`+`push-provider-client`; HD-NTF-04/05 | send paths | integration + payload-schema tests |
| FR-NTF-017…019 Resend flows | §5 `email-provider-client`; HD-NTF-04/06 | invite/verify/reset events; Resend | integration tests |
| FR-NTF-020…023 event reactions + dedup | §5 `event-consumer`+`delivery-ledger`; HD-NTF-02/07 | `RefillThresholdCrossed`, 4 Care events | integration tests per event |
| FR-NTF-024…026 retention + watchdog jobs | §15; HD-NTF-02/07 | `feed-retention`, `push-orphan-purge`, `broker-watchdog` | integration tests (fake clock) |
| FR-NTF-027 stateless ticks | §12.5, §14.2, §15 | all four jobs | job success/fail counters |
| FR-NTF-028/029 authz + service JWTs | §10.1, §11, HD-NTF-03 | token rules, `aud`-scoped outbound | contract tests on claims/token/authz |
| NFR-NTF-01/03 latency/scale | §12.4, §13 | all §7.1 rows; tick <60 s bound | `/metrics` RED + route-class checks |
| NFR-NTF-02 availability | §10.3, §14, §14.1 | `notification_db`, 3 upstreams, `broker_db`, Resend, push | `/ready` deps + failover check |
| NFR-NTF-04 security/authz | §10.1, §11, HD-NTF-05/08 | token rules, SSRF guard, endpoint secrecy | contract tests + abuse checks |
| NFR-NTF-05 data/privacy | §6.4, §10.6, HD-NTF-07 | retention + `AccountDeleted` purge + secret handling | consumer-run metrics + audit |
| NFR-NTF-06 observability | §10.2, §15.1 | `/metrics`, `/health`, `/ready` | metric checks + smoke tests |
| Platform jobs baseline | §15 | 4 owned verbatim + ledger delta — zero invented | job success/fail counters |
| Every §5 block | — | traced via §7/§8 tables above | — |
| Every §7/§8 contract/event | — | all rows carried in §17 groups above | — |

## 18. Glossary, assumptions, risks and open questions

### 18.1 Glossary deltas

Terms used → `GLOSSARY.md` anchors: **Patient**, **Caregiver**, **Care Link**, **Care Link Invite**, **Dose**, **Reminder**, **Refill alert**, **Email fallback**, **Notification preferences**. PRD-flagged technical terms confirmed in use here: **Feed row**, **Delivery ledger**, **Due-poll**, **Window class**, **Backup alarm**, **Push subscription**, **VAPID key**, **Orphan subscription**, **Non-mutable notification** — carried as `proposed-glossary-entry` for promotion (unchanged from PRD §14; HLD adds **Processed-event marker** as a new technical term, flagged `proposed-glossary-entry`). Avoid-list compliance: "notification" used for the service/feed/push generically per catalog naming; no "alarm" outside the established "backup alarm" concept name; no "score/points/health" for Harmony Points (not referenced); no "drug/medication/prescription" for Medicine; "account" used only for the Identity-owned aggregate.

### 18.2 Assumptions

| Assumption | Owner | Revisit trigger |
|---|---|---|
| Single instance per service holds for Notification's deploy lifetime — required for tick exclusivity and in-memory caches | user/ops | first horizontal-scaling need (job leader-election + cache/limit store swap per ticket 09) |
| `notification_db` logical DB + dedicated DB user provisioned by compose/migration tooling | LLD | LLD persistence design |
| SSM Parameter Store reachable from EC2 instance role for secrets (service key, DB creds, Sentry DSN, VAPID private key, `RESEND_API_KEY`) | user/ops | AWS deploy (`inherited:ticket-02`) |
| Schedule & Dose, Care, Identity reachable on Docker network for sync calls | ops | compose topology change |
| Resend account + `notify.simmaps.com` sending-domain DNS verification completed before first deploy needing email | user/ops | deploy checklist (HD-NTF-06) |
| VAPID keypair provisioned once in SSM/`.env`; no auto-rotation in v1 | user/ops | first rotation need |
| `/v1/doses/due` window-class enum + response DTO stable — Schedule & Dose contract is load-bearing for the reminder engine | Schedule & Dose HLD/LLD (`OQ-HLD-SCH-01`) | contract change (additive-only protects consumers) |
| Care `patients/{id}/links` returns active links only — ended links excluded automatically | Care HLD/contract | contract change |
| Identity directory exposes `{displayName, email?, role}` per `GET /v1/users/{id}` | Identity HLD/contract | contract change |
| Push send snapshot staleness ≤ ~60 s accepted — dose marked between poll and send may get one stale push | user (PRD §8 accepted) | product complaint / precision requirement |
| iOS users without installed PWA simply have zero subscriptions — email fallback + feed cover them | user (Map 1 t09) | iOS web-push support change |

### 18.3 Risks

| Risk | Mitigation / accepted-risk citation |
|---|---|
| Single-instance ceiling / single Postgres container blast radius | accepted at envelope scale — `platform-quality-baseline.md` sizing; scale-up path §13 |
| Schedule & Dose outage pauses ALL reminders (sole dose-state input) | self-healing next healthy tick; hourly window covers gaps; documented §14.1 — no alternative dose source exists by design (pull model, Map 2 t05) |
| Reminder sends are best-effort snapshots — stale push possible in poll→send gap | ≤60 s bound + ledger prevents repeats; email fallback re-checks via fresh poll (PRD §8 accepted) |
| Push payloads expose medicine name/dosage on lock screens | accepted v1 constraint (FR-NTF-016); payload minimized to required fields |
| Resend daily quota (100/day free tier) could cap fallback+auth emails at scale | fail-open + Sentry visibility; quota resets UTC day; invite resend path via Care; upgrade trigger = sustained quota hits (NFR envelope <5k dose events/day makes exhaustion unlikely but possible on heavy days — accepted, monitored) |
| Care Link ends mid-tick → one in-flight send to ended caregiver | ≤60 s grace consistent with instant-revoke semantics (PRD §8); links uncached so next tick is clean |
| `broker_db` consumer lag delays event reactions (invite emails, feed rows) | sequential offsets + watchdog alerting; tens-of-events/day volume makes lag improbable; dead_letters manual replay (baseline) |
| Endpoint bearer-capability leak via logs/DTO | never logged (NFR-NTF-04); own-session-only echo; host-allowlist; treated as secret at rest |
| No backups v1 — feed/prefs/subs/ledger loss on host failure | accepted risk — `platform-quality-baseline.md` retention table |
| VAPID key compromise | private key in SSM/`.env` only; rotation = config change + client resubscribe via prune cycle; no auto-rotation v1 (assumption §18.2) |

### 18.4 Open questions

- OQ-NTF-04 (carried from PRD): `/v1/doses/due` window-class enum + per-window DTO fields — **re-flagged consistent with sibling**: Schedule & Dose HLD carries it as `OQ-HLD-SCH-01` (owner: LLD; blocks-LLD: **no** — bounded by FR-SD-018/FR-NTF-011; this service consumes whatever enum ships).
- OQ-NTF-05 (carried from PRD): push `Topic`/TTL/Urgency exact values per window class + payload truncation rule — owner: LLD; blocks-LLD: **no** (bounded by FR-NTF-010/016; HD-NTF-05 fixes the pipeline, values are tuning).
- OQ-NTF-06 (carried from PRD): email template content + sending subdomain — **partially resolved-by: HD-NTF-06** (`notify.simmaps.com` sender identity fixed); template content owner: LLD; blocks-LLD: **no**.
- OQ-HLD-NTF-01: processed-event dedup marker retention period — owner: LLD; blocks-LLD: **no** (aligned to 30-day ledger horizon; exact TTL is storage tuning).
- No `OQ-HLD-SYS` items — no cross-HLD inconsistency surfaced. Sibling consistency checked: Schedule & Dose HLD exposes `/v1/doses/due` + names Notification as its per-minute caller and sole `CareLinkEnded` consumer — consistent with this HLD's consuming side; Care HLD provides `patients/{id}/links` + publishes the 5 Care events consumed here — consistent; Identity HLD provides `users/{id}` directory + publishes `AccountDeleted`/auth events — consistent; Medicine HLD publishes `RefillThresholdCrossed` — consistent; all sibling HLDs agree Notification is the sole `broker-watchdog` dead-letter owner — consistent with §15.

### 18.5 TBD register

None — `TBD-hld:` items: zero. All structural choices resolved via §16 `HD` records or cited upstream.

## Appendix A. LLD-readiness checklist result

- Result: **pass**
- Date: 23-11-26 09-08-22 UTC
- Checker: Devin (self-check)
- Conditions: none — all §7 items verified: header complete (approval fields pending user approval per ticket 05 mechanics); zero open `blocks-LLD` items; all `HD-` records `accepted`; 100% catalog contract/event coverage (§7.1 = 9 public rows verbatim, §7.2 = 3 consumed internal rows, §8.2 = 9 consumed events, §8.1 = explicit none); every consumed contract + external provider has a §14 failure row; every multi-service workflow has FIG + coordination model; jobs diffed vs `scheduled-jobs.md` (4 owned verbatim + documented ledger-retention delta inside `feed-retention`, zero invented); §17 covers all PRD goal/FR/NFR groups; zero LLD-leakage identifiers (window enum, TTL/topic values, template content, dedup-marker TTL explicitly deferred as non-blocking OQs); all FIGs referenced and consistent with tables.

## Appendix B. Revision history

None — initial version
