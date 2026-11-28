---
prd_id: PRD-MEDO-NOTIFICATION-001
title: Notification Service — outbound messaging, in-app feed, and reminder engine
application: Medo
component: "Notification"
profile: backend-microservice
version: "1.0"
status: approved
author: Devin
approver: Sir Asim
approval_date: 22-11-26 05-35-52 UTC
upstream:
  feature_list: docs/features/feature-list.md@2026-11-20
  service_catalog: docs/contracts/service-catalog.md@2026-11-22
  glossary: GLOSSARY.md@2026-11-21
  architecture_standard: docs/architecture/MicroservicesApps-Architecture-Standard.md
downstream: [HLD, LLD, tasks]
hld_readiness: pass
supersedes: none
superseded_by: null
---

# PRD-MEDO-NOTIFICATION-001: Notification Service — outbound messaging, in-app feed, and reminder engine

## 1. Problem statement

Notification is Medo's only outbound voice: it fires dose Reminders (Web Push backup + Email fallback), sends every transactional email (verify, password reset, Care Link invite), delivers refill and Care Link alerts, and stores the in-app feed the frontend renders. It owns no domain truth — it pulls due-dose state from Schedule & Dose and learns everything else from events.

Current state: none — greenfield build; there is no workaround in production. The cost of failure is asymmetric and health-adjacent: a missed reminder ping can mean a missed dose; a duplicate or stale ping erodes trust in the Monster Defense theme; a lost invite or auth email blocks onboarding entirely; a feed that records muted categories violates the prefs contract.

Quantification: dose events <5,000/day and <50 concurrent users (`platform-quality-baseline.md`). The binding constraint is timing correctness — per-minute reminder windows, max-2-emails-per-dose, snooze re-ping semantics, and at-least-once event redelivery — not throughput.

Trace: `docs/features/feature-list.md` §§3, 6, 7, 8, 9 (authorization reminders scope, reminders, care-link notifications, refill alerts, channels), Map 1 tickets 06/07/09, Map 2 ticket 05 (+research: Resend, web-push), Map 3 tickets 07/08/09/10, Map 4 tickets 01/02.

## 2. Goals and non-goals

### 2.1 Goals

- G-1: The `reminder-email-tick` job polls Schedule & Dose `GET /v1/doses/due` every minute and fires Web Push reminders per dose window (T−30/T/T+1hr/hourly for the Patient; T+1hr onward backup alarm for linked Caregivers), so reminders arrive even when the app is closed. [§1]
- G-2: Email fallback sends at most 2 emails per dose — one at T+1hr if still unmarked, one at the midnight missed-lock — to the Patient and all linked Caregivers, with state re-check at send time. [§1]
- G-3: Web Push delivery is reliable at the edges: subscriptions register per device, dead subscriptions (404/410/VAPID-mismatch) prune inline, orphans purge weekly, and every send honors TTL/urgency/topic bounds. [§1]
- G-4: The in-app feed stores read/unread rows per user, serves cursor-paginated reads + unread count + mark-read, and enforces 90d-unread/30d-read retention. [§1]
- G-5: All transactional email flows through Resend — Care Link invite (only Care Link email), email verification, password reset — fail-open with Sentry visibility. [§1]
- G-6: Notification preferences expose exactly two per-user toggles (`refillAlerts`, `careLinkNotifications`, default ON); muting suppresses push/email/local for that user only while feed rows are still recorded; dose reminders, auth emails, and the Care Link invite email are non-mutable. [§1]
- G-7: All 9 subscribed events are consumed idempotently (feed rows, invite/auth/refill emails, recipient mapping, `AccountDeleted` purge), and the 4 scheduled jobs run as stateless ticks per `scheduled-jobs.md`. [§1]

### 2.2 Non-goals

- NG-1: Dose state, schedules, outcome classification, missed-lock — owned by Schedule & Dose Service (Map 2 ticket 04); this service only polls `/doses/due` and never stores dose truth.
- NG-2: On-device local notification scheduling (Dexie + service worker rich notifications) — owned by the combined frontend per `frontend-map.md`; server push is the backup channel, no handoff logic exists.
- NG-3: Medicine records, Doses Remaining arithmetic — owned by Medicine Service; this service only reacts to `RefillThresholdCrossed`.
- NG-4: Care Link lifecycle, invites, check-link authz — owned by Care Service; this service consumes its events and reads `patients/{id}/links` for recipient mapping only.
- NG-5: User accounts, profiles, credentials — owned by Identity Service; this service consumes its events and directory lookups for email/displayName resolution only.
- NG-6: Harmony Points / theme state — owned by Gamification Service; this service never computes or displays scores.
- NG-7: Quiet hours, per-patient/per-category granularity beyond the two toggles — deferred additive (Map 3 ticket 10).
- NG-8: Per-user channel choice (push vs email vs SMS) — rejected Map 1 ticket 09; push subscription is per-device, email fallback is automatic.
- NG-9: SMS/WhatsApp/any channel beyond Web Push + email + in-app feed — out of v1 scope.
- NG-10: HLD/LLD/implementation — downstream artifacts per Architecture Standard.

## 3. Users, actors, and roles

| Actor | Role (glossary term) | Acts on behalf of | Authz requirement summary |
|---|---|---|---|
| Patient | Patient | self | Own feed/prefs/push-subscriptions only (`userId` = session `sub`) |
| Caregiver | Caregiver | self (account); receives patient-scoped notifications via links | Same own-account surface; no patient-scoped routes exist here |
| Schedule & Dose service | Medo service | Medo platform | Upstream provider of `GET /v1/doses/due` consumed by `reminder-email-tick` |
| Care service | Medo service | Medo platform | Publishes 5 Care events consumed here; provides `GET /v1/care/patients/{id}/links` for recipient mapping |
| Medicine service | Medo service | Medo platform | Publishes `RefillThresholdCrossed` consumed here |
| Identity service | Medo service | Medo platform | Publishes `AccountDeleted` + `EmailVerificationRequested` + `PasswordResetRequested`; provides `GET /v1/users/{id}` directory for email/displayName resolution + orphan-subscription checks |
| Browser push services | external | device vendors (Apple/Google/Mozilla push endpoints) | Receives VAPID-signed pushes at subscription endpoints; never trusted, endpoint validated before send |
| Resend | external | Medo platform | Transactional email API — invite/verify/reset/fallback emails |
| System | embedded jobs | Medo platform | `reminder-email-tick` (per minute), `feed-retention` (daily 04:00 UTC), `push-orphan-purge` (weekly Sun 04:30 UTC), `broker-watchdog` (daily 05:00 UTC) per `scheduled-jobs.md` |

## 4. User stories / capability inventory

Service-scoped stories (backend profile §4):

- US-NTF-01: As a Patient or Caregiver, I want a persistent in-app feed of Medo events so that I see what happened even when I missed a push. [FR-NTF-001…004]
- US-NTF-02: As a Patient or Caregiver, I want two simple notification toggles so that non-essential alerts don't interrupt me while critical ones still arrive. [FR-NTF-005, 006, 015]
- US-NTF-03: As a Patient, I want server Web Push dose reminders at T−30/T/T+1hr then hourly so that I am reminded even when the app is closed. [FR-NTF-011…013]
- US-NTF-04: As a linked Caregiver, I want a backup alarm starting at T+1hr only while the dose is unmarked so that I can step in without being spammed during the patient's own window. [FR-NTF-012, 015]
- US-NTF-05: As a Patient or Caregiver, I want at most two fallback emails per unmarked/missed dose so that I am reached when push fails, without email spam. [FR-NTF-014]
- US-NTF-06: As the platform, I want transactional emails (verify, reset, invite) delivered via Resend so that onboarding and Care Links work end-to-end. [FR-NTF-017…019]
- US-NTF-07: As the platform, I want refill and Care Link events turned into pushes + feed rows for the right recipients so that every stakeholder stays informed. [FR-NTF-020, 021]
- US-NTF-08: As the platform, I want account deletion to purge all notification data and dead subscriptions to self-clean so that no health-adjacent data or dead endpoints linger. [FR-NTF-009, 022, 026, 027]

## 5. Functional requirements

### 5.1 In-app feed & notification preferences

- FR-NTF-001: WHEN `GET /v1/notifications?cursor=` is called under session authz, the service SHALL return the caller's (`userId` = session `sub`) feed rows newest-first with cursor pagination; each row SHALL be a DTO carrying `{id, type, title, body, createdAt, readAt}` and SHALL never expose another user's rows. [US-NTF-01]
  - AC-NTF-001a: empty feed returns an empty page, not an error — verification: contract test.
  - AC-NTF-001b: (negative) cursor from another user's feed or malformed cursor → rejected/empty per pagination contract — verification: contract test.
- FR-NTF-002: WHEN `GET /v1/notifications/unread-count` is called under session authz, the service SHALL return the count of the caller's rows where `readAt` is null. [US-NTF-01]
  - AC-NTF-002a: count reflects mark-read mutations immediately — verification: integration test.
- FR-NTF-003: WHEN `POST /v1/notifications/{id}/read` is called under session authz, the service SHALL set `readAt` on that row iff it belongs to the caller; repeat calls SHALL be idempotent no-ops. [US-NTF-01]
  - AC-NTF-003a: (negative) marking another user's row → not-found/denied — verification: contract test.
- FR-NTF-004: WHEN `POST /v1/notifications/read-all` is called under session authz, the service SHALL set `readAt` on all the caller's unread rows; repeat calls SHALL be idempotent no-ops. [US-NTF-01]
  - AC-NTF-004a: only caller's rows affected — verification: integration test.
- FR-NTF-005: WHEN `GET /v1/notification-preferences` is called under session authz, the service SHALL return the caller's two toggles — `refillAlerts` and `careLinkNotifications` — each defaulting to ON when never set. [US-NTF-02]
  - AC-NTF-005a: first-ever GET returns both toggles ON — verification: contract test.
- FR-NTF-006: WHEN `PUT /v1/notification-preferences` is called under session authz, the service SHALL upsert only the `refillAlerts` and `careLinkNotifications` fields for the caller; any other preference category SHALL be rejected as invalid — dose reminders, auth emails, and the Care Link invite email are non-mutable by design (Map 3 ticket 10 + user decision 2026-11-22). [US-NTF-02]
  - AC-NTF-006a: (negative) PUT containing a non-toggle field (e.g. `doseReminders`, `quietHours`) → rejected — verification: contract test.
  - AC-NTF-006b: toggles take effect on the next send decision, not retroactively — verification: integration test.

### 5.2 Push subscriptions & VAPID

- FR-NTF-007: WHEN `GET /v1/push/vapid-key` is called (public route), the service SHALL return the current VAPID public key for use as `applicationServerKey`; key rotation SHALL be served by the same route so clients refetch without redeploy. [US-NTF-03]
  - AC-NTF-007a: response is the non-secret public key only — verification: contract test.
- FR-NTF-008: WHEN `POST /v1/push-subscriptions` is called under session authz with `{endpoint, keys: {p256dh, auth}}`, the service SHALL upsert one subscription row per (caller `userId`, endpoint) — repeat posts for the same endpoint update, never duplicate; the service SHALL validate the endpoint is a well-formed HTTPS URL on a known push-service host before storing (SSRF guard — the endpoint is a bearer capability). [US-NTF-03, US-NTF-08]
  - AC-NTF-008a: repeat POST with same endpoint → single row updated — verification: integration test.
  - AC-NTF-008b: (negative) malformed endpoint, non-HTTPS endpoint, or unrecognized push-service host → rejected — verification: contract test.
  - AC-NTF-008c: (negative) missing `p256dh`/`auth` keys → rejected — verification: contract test.
- FR-NTF-009: WHEN `DELETE /v1/push-subscriptions/{id}` is called under session authz, the service SHALL remove that subscription iff it belongs to the caller; repeat deletes SHALL be idempotent no-ops. [US-NTF-08]
  - AC-NTF-009a: (negative) deleting another user's subscription → not-found/denied — verification: contract test.
- FR-NTF-010: WHEN the service sends Web Push, it SHALL POST to each active subscription endpoint of every resolved recipient device with: payload ≤ ~4 KB plaintext (reminder JSON: title/body/tag + `data` for the service worker), `TTL` bounded to the reminder's usefulness window (minutes-scale, never days), `Urgency: high` for dose-time reminders, and a per-dose+window `Topic` so duplicate sends coalesce; on `404`/`410`/`403`-VAPID-mismatch the subscription SHALL be pruned inline, and on `429`/`5xx` the service SHALL retry with bounded backoff honoring `Retry-After` before dropping the send. [US-NTF-03, 04]
  - AC-NTF-010a: 404/410 response → subscription row deleted, excluded from future sends — verification: integration test (stubbed push endpoint).
  - AC-NTF-010b: 429 response → retry honors `Retry-After`, bounded attempts then drop + metric — verification: integration test.
  - AC-NTF-010c: `403` VapidPkHashMismatch (subscription created under a rotated-out VAPID key) → pruned like 410 — verification: unit test.
  - AC-NTF-010d: send failures never block other recipients' sends (per-subscription isolation) — verification: integration test.

### 5.3 Reminder engine (pull model)

- FR-NTF-011: The `reminder-email-tick` job SHALL run every minute and SHALL call `GET /v1/doses/due` on Schedule & Dose for each active reminder window class (T−30 / T / T+1hr / hourly / midnight missed-lock — exact enum per Schedule & Dose contract, OQ-SD-03); the service SHALL store no dose state — every tick works from fresh poll responses only. [US-NTF-03, 04, 05]
  - AC-NTF-011a: job failure (timeout/5xx on `/doses/due`) → tick aborted, log + Sentry, next tick retries — verification: integration test (stubbed upstream).
  - AC-NTF-011b: empty due response → no sends, no error — verification: unit test.
- FR-NTF-012: For each due dose returned, the service SHALL resolve recipients as: the Patient (`patientId`) + all active linked Caregivers via Care `GET /v1/care/patients/{id}/links`; Web Push SHALL fan out to every active subscription of each resolved recipient, with window-class filtering — Patient subscriptions receive all reminder windows, Caregiver subscriptions receive only T+1hr/hourly/missed windows (the backup-alarm rule, Map 1 ticket 06). [US-NTF-03, 04]
  - AC-NTF-012a: patient with 2 devices + 2 linked caregivers with 1 device each → up to 4 push sends per window — verification: integration test.
  - AC-NTF-012b: caregiver subscription receives nothing during T−30/T windows — verification: integration test.
  - AC-NTF-012c: Care `links` lookup failure → that patient's sends skipped this tick (fail-safe, no partial recipient sets) + log + Sentry — verification: integration test.
- FR-NTF-013: The service SHALL maintain a delivery ledger recording each (dose, window-class, recipient, channel) send so that: each reminder window fires at most once per recipient per dose; a dose re-appearing in `/doses/due` after snooze expiry or an outcome edit constitutes a new send opportunity (the single snooze re-ping + resumed hourly rhythm, Map 1 ticket 06); and no dose ever produces more pushes than its window count allows. [US-NTF-03, 04]
  - AC-NTF-013a: tick re-run / overlapping ticks never double-send the same (dose, window, recipient) — verification: integration test (fake clock, duplicate tick).
  - AC-NTF-013b: snoozed dose excluded upstream by `/doses/due`; after `snoozedUntil` passes the dose reappears and fires exactly one re-ping — verification: integration test.
  - AC-NTF-013c: outcome-marked dose disappears from due response → no further sends — verification: integration test.
- FR-NTF-014: Email fallback SHALL be evaluated inside the same per-minute tick from fresh `/doses/due` state: one email at T+1hr while the dose remains unmarked, and one email at the midnight missed-lock; maximum 2 emails per dose per recipient, ledger-enforced across restarts; recipients = Patient + all linked Caregivers resolved to email addresses via Identity `GET /v1/users/{id}`; email fallback is non-mutable (never suppressed by prefs). [US-NTF-05]
  - AC-NTF-014a: dose marked before T+1hr → zero fallback emails — verification: integration test.
  - AC-NTF-014b: dose missed-locked at midnight → exactly the second (final) email — verification: integration test.
  - AC-NTF-014c: ledger survives service restart — no third email ever — verification: integration test.
  - AC-NTF-014d: (negative) recipient with no resolvable email → skipped, others still sent — verification: integration test.
- FR-NTF-015: Every outbound notification SHALL enforce per-recipient prefs at send time: `refillAlerts` governs refill pushes + feed-triggered pushes; `careLinkNotifications` governs POST-LINK Care Link pushes/feed-triggered sends (created/ended) — the invite email itself is non-mutable per FR-NTF-017; muted categories produce NO push/email/local for that user but feed rows are STILL recorded (Map 3 ticket 10); dose reminders and auth emails ignore prefs entirely. [US-NTF-02, 04, 05]
  - AC-NTF-015a: user with `refillAlerts` OFF still receives the refill feed row but no push — verification: integration test.
  - AC-NTF-015b: user with `careLinkNotifications` OFF receives no post-link Care Link push but feed rows still record; invite email unaffected — verification: integration test.
  - AC-NTF-015c: dose reminder and auth emails sent regardless of toggle state — verification: integration test.
- FR-NTF-016: Reminder push payloads SHALL carry Monster Defense themed content (medicine name, dosage, scheduled time) per Map 1 ticket 06, delivered to the service worker for rich display with Taken/Snooze actions; the payload SHALL stay well under the ~4 KB push cap and SHALL be treated as sensitive (medicine names visible on lock screens — accepted v1 constraint). [US-NTF-03]
  - AC-NTF-016a: payload contains no PHI beyond medicine name/dosage/time and opaque IDs — verification: contract test on payload schema.

### 5.4 Transactional email (Resend)

- FR-NTF-017: WHEN the service consumes `CareLinkInviteCreated` `{inviteId, patientId, caregiverEmail, inviteLink, expiresAt}`, it SHALL send the Care Link invite email via Resend to `caregiverEmail` — the ONLY Care Link email in the system (accept/decline/link-ended are in-app only, Map 1 ticket 07); the invite email is NON-MUTABLE — always sent regardless of prefs, treated as critical transactional mail like auth emails (user decision 2026-11-22, OQ-NTF-02 resolved: it is the mechanism that creates the link; post-link Care Link notifications remain governed by `careLinkNotifications`). [US-NTF-06]
  - AC-NTF-017a: invite email contains the inviteLink + expiry per template — verification: contract test (Resend stubbed).
  - AC-NTF-017b: redelivery of the same `eventId` never sends a second invite email — verification: integration test.
  - AC-NTF-017c: invite email sent even when the addressed caregiver's `careLinkNotifications` is OFF — verification: integration test.
- FR-NTF-018: WHEN the service consumes `EmailVerificationRequested` or `PasswordResetRequested` `{userId, email, verifyLink|resetLink}`, it SHALL send the corresponding auth email via Resend; auth emails are non-mutable and SHALL NOT be suppressible by prefs; there is NO welcome email by design (Map 2 ticket 05). [US-NTF-06]
  - AC-NTF-018a: both event types produce exactly one email each per eventId — verification: integration test.
  - AC-NTF-018b: `UserRegistered`/`ProfileChanged` produce NO email — verification: unit test (not subscribed).
- FR-NTF-019: Resend sends SHALL use a 10 s timeout with 2 retries at exponential backoff; on exhaustion or `429 daily_quota_exceeded` the service SHALL fail open — log + Sentry event, no queue, no crash (baseline resilience matrix); invite emails remain recoverable via the Care resend path. [US-NTF-06]
  - AC-NTF-019a: Resend 500 → retried twice then dropped + Sentry — verification: integration test.
  - AC-NTF-019b: Resend unreachable → consumer/event flow unaffected, Sentry event emitted — verification: integration test.

### 5.5 Event consumption, purge & jobs

- FR-NTF-020: WHEN the service consumes `RefillThresholdCrossed` `{medicineId, patientId, dosesRemaining, threshold}`, it SHALL send a refill push + create feed rows for the Patient and all linked Caregivers (resolved via Care `patients/{id}/links` + Identity directory), honoring each recipient's `refillAlerts` pref; redelivery SHALL be idempotent per `eventId`. [US-NTF-07]
  - AC-NTF-020a: a medicine's `refillThreshold` value and threshold=0 each produce one notification cycle per eventId — verification: integration test.
  - AC-NTF-020b: muted recipient gets feed row only — verification: integration test.
- FR-NTF-021: WHEN the service consumes `CareLinkInviteDeclined`, `CareLinkInviteExpired`, `CareLinkCreated`, or `CareLinkEnded`, it SHALL create in-app feed rows for the relevant parties (patient + caregiver per event payload) — invite *creation* produces email only, never a feed row (Map 1 ticket 07); `CareLinkEnded` feed rows preserve the "link ended" visibility contract including the next-open banner source. [US-NTF-07]
  - AC-NTF-021a: each event type maps to the correct recipient set — verification: contract test per event.
  - AC-NTF-021b: `CareLinkInviteCreated` produces zero feed rows — verification: unit test.
- FR-NTF-022: WHEN the service consumes `AccountDeleted` `{userId}`, it SHALL purge that user's push subscriptions, feed rows, notification preferences, and delivery-ledger rows, and SHALL emit no further sends to them; redelivery SHALL be a no-op. [US-NTF-08]
  - AC-NTF-022a: post-purge, all user routes return empty/defaults; sends to the user impossible — verification: integration test.
  - AC-NTF-022b: consumption idempotent — verification: integration test.
- FR-NTF-023: Every event-triggered outward action — feed row creation, push send, email send — SHALL be idempotent per `eventId` (processed-event dedup), because event delivery is at-least-once via `@medo/eventing`; consumers SHALL process events sequentially in order per `last_event_id` offsets. [US-NTF-07, 08]
  - AC-NTF-023a: same `eventId` delivered twice → exactly one feed row, one email max — verification: integration test.
- FR-NTF-024: The `feed-retention` job SHALL run daily `04:00 UTC` and SHALL purge feed rows unread > 90 days and read > 30 days; as a per-service delta it SHALL also purge delivery-ledger rows older than 30 days (ledger is operational, not history). [US-NTF-01, 08]
  - AC-NTF-024a: rows past retention absent from reads and DB — verification: integration test (fake clock).
- FR-NTF-025: The `push-orphan-purge` job SHALL run weekly `Sun 04:30 UTC` and SHALL purge push subscriptions whose `userId` no longer resolves via Identity `GET /v1/users/{id}`; directory lookup failures SHALL skip (not delete) that batch. [US-NTF-08]
  - AC-NTF-025a: subscription for deleted/unknown user removed; resolvable users untouched — verification: integration test.
- FR-NTF-026: The `broker-watchdog` job SHALL run daily `05:00 UTC`, count `broker_db.dead_letters` + total outbox backlog, emit a Sentry event on non-zero/threshold, and SHALL be the sole writer purging dead letters older than 30 days. [US-NTF-08]
  - AC-NTF-026a: non-zero dead letters → Sentry event; >30d dead letters purged — verification: integration test.
- FR-NTF-027: All four jobs SHALL be stateless ticks — failure = log + Sentry event + next-tick retry, never crash-loop or partial committed state; `reminder-email-tick` precision SHALL be ≤ ~90 s end-to-end (1-min cadence + poll + fan-out). [US-NTF-03, 08]
  - AC-NTF-027a: job exception → logged, Sentry event, process continues — verification: unit test.
- FR-NTF-028: The service SHALL authorize every route server-side: session routes (`/v1/notifications*`, `/v1/notification-preferences`, `/v1/push-subscriptions*`) act only on the caller's `userId` (= session `sub`); `GET /v1/push/vapid-key` is public; the service exposes NO internal routes; the frontend is never trusted for authz, and no Care `check-link` is needed because no patient-scoped routes exist. [US-NTF-01, 02, 08]
  - AC-NTF-028a: (negative) any attempt to read/mutate another user's feed/prefs/subs → denied — verification: contract test.
  - AC-NTF-028b: internal service-JWT minted per Map 3 t06 for outbound calls (Schedule & Dose, Care, Identity) — verification: contract test.
- FR-NTF-029: Outbound service calls SHALL use per-service asymmetric JWTs (`aud`-scoped, 5-min, minted per call) per Map 3 t06: `GET /v1/doses/due` (`aud` Schedule & Dose), `GET /v1/care/patients/{id}/links` (`aud` Care), `GET /v1/users/{id}` (`aud` Identity); directory responses SHALL be cached ≤ 60 s per Map 3 t09. [US-NTF-03, 05, 07]
  - AC-NTF-029a: directory cache hit avoids repeat Identity calls within TTL — verification: integration test.
  - AC-NTF-029b: (negative) missing/invalid service JWT on consumed routes → upstream rejects; this service treats as dependency failure per §8.1 — verification: contract test.

## 6. Non-functional requirements

| NFR-ID | Category | Metric + threshold + condition | Source/justification |
|---|---|---|---|
| NFR-NTF-01 | performance/latency | Public reads (`GET /v1/notifications`, `/unread-count`, `/notification-preferences`, `/push/vapid-key`) p95 < 300 ms; public writes (mark-read, read-all, prefs PUT, push-sub POST/DELETE) p95 < 500 ms; `reminder-email-tick` full fan-out for one tick completes < 60 s so the next minute's tick is never skipped | `platform-quality-baseline.md` route classes + tick cadence |
| NFR-NTF-02 | availability/reliability | ~99% during hackathon period; dependency failure returns clean 4xx/5xx JSON, never crash/hang; own-DB failure → 503; upstream/event/external failures degrade per §8.1 — reminder sends may lag ≤1 tick, never silently lost beyond ledger bounds | `platform-quality-baseline.md` |
| NFR-NTF-03 | scalability | < 50 concurrent users; < 5,000 dose events/day → worst-case push fan-out ≈ doses × windows × recipients ≈ low hundreds of thousands sends/day — trivial for web-push endpoints; feed rows bounded by care/refill event rate (tens/day); ledger rows bounded by doses × recipients, purged at 30d; single instance on EC2 `t3.micro` | `platform-quality-baseline.md` load envelope |
| NFR-NTF-04 | security/authz | Session routes own-data only (`userId` = `sub`); `vapid-key` public non-secret; push `endpoint` treated as bearer secret — validated host + never logged; per-route rate limits per Map 3 t09 (public 30/min/IP, auth'd writes 60/min/userId, reads 300/min/user); outbound calls service-JWT `aud`-scoped | Map 2 t05, Map 3 t06/09 |
| NFR-NTF-05 | data/privacy | Emails, display names, medicine names in push payloads, and push endpoints (bearer capability) = PII/secrets; all user rows purged on `AccountDeleted`; feed 90d/30d retention; ledger 30d; no backups in v1 (accepted risk) | `platform-quality-baseline.md` retention table |
| NFR-NTF-06 | observability | Pino JSON logs + `X-Request-Id`/`eventId` correlation; `GET /metrics` RED + custom counters (push sent/failed/pruned, emails sent/failed per type, feed rows written/read, prefs updates, push-subs registered/pruned, `/doses/due` poll count+latency, per-job run success/fail ×4, dead_letters count, events consumed per type); Sentry project `medo-notification`; `/health` public, `/ready` checks own DB + `broker_db` | `platform-observability.md` + PRD deltas |

† Offline/resilience and accessibility NFR categories are frontend-profile only — not applicable to this backend PRD.

### 6.1 Scaling & operational needs

- Load profile: `reminder-email-tick` is the only hot loop — one `/doses/due` poll set per minute plus fan-out sends; feed/prefs/subscription routes are ordinary session traffic. Event consumption is sequential per `@medo/eventing` offsets; volume is tens of events/day.
- Scheduled jobs (cite `scheduled-jobs.md`): this service owns all four Notification tasks — `reminder-email-tick` every minute, `feed-retention` daily `04:00 UTC`, `push-orphan-purge` weekly `Sun 04:30 UTC`, `broker-watchdog` daily `05:00 UTC`. **Delta:** `feed-retention` additionally purges delivery-ledger rows > 30 days (FR-NTF-024). All stateless ticks: failure = log + Sentry + next-tick retry.
- Statefulness: feed rows, push subscriptions, prefs, delivery ledger, and consumer offsets live in own `notification_db`; rate-limit counters in-memory per Map 3 t09; Identity directory cache ≤ 60 s per Map 3 t09.
- Health: `GET /health` public liveness; `GET /ready` internal readiness checking own Postgres DB + `broker_db` reachability (event consumer + watchdog). External providers (Resend, push endpoints, upstream REST) are NOT readiness deps — they degrade per §8.1.
- Deployment independence: independently containerized per Architecture Standard; runtime couplings are Schedule & Dose `/doses/due`, Care `patients/{id}/links`, Identity `users/{id}`, `broker_db` event transport, Resend, and browser push endpoints — all declared in §10/§11.

## 7. Scope boundaries

### 7.1 In scope

- In-app feed: stored per-user rows, cursor pagination, unread count, mark-one/mark-all read, 90d/30d retention.
- Notification preferences: exactly two toggles (`refillAlerts`, `careLinkNotifications`), default ON, per-recipient mute semantics with feed rows still recorded.
- Push subscriptions: register/upsert per device, unregister, VAPID public key route, inline 404/410/403 pruning, weekly orphan purge.
- Reminder engine: per-minute `/doses/due` pull, per-window Web Push fan-out (patient all windows / caregiver T+1hr+), delivery ledger dedup + snooze re-ping, email fallback max 2/dose with send-time state freshness.
- Transactional email via Resend: Care Link invite (only Care Link email), verify, reset — fail-open.
- Event consumption: `RefillThresholdCrossed`, 5 Care events, `AccountDeleted`, `EmailVerificationRequested`, `PasswordResetRequested` — idempotent per `eventId`, ordered per `@medo/eventing`.
- `AccountDeleted` purge of all user notification data; 4 embedded jobs per `scheduled-jobs.md` (+ ledger-retention delta).

### 7.2 Out of scope

- Dose/schedule/outcome state and missed-lock — Schedule & Dose Service.
- On-device local notification scheduling, Dexie cache, SW rich-notification rendering — combined frontend PRD + `frontend-map.md`.
- Medicine records, Doses Remaining, refill threshold detection — Medicine Service (this service only delivers `RefillThresholdCrossed`).
- Care Link lifecycle/invites/check-link — Care Service.
- User accounts/profiles/credentials — Identity Service.
- Harmony Points/theme — Gamification Service.
- Quiet hours, per-patient granularity, more than two toggles — deferred additive (Map 3 ticket 10).
- Per-user channel choice, SMS/WhatsApp — rejected Map 1 ticket 09 / out of v1.
- Welcome email — explicitly none (Map 2 ticket 05).
- HLD/LLD/implementation → downstream artifacts per Architecture Standard.

### 7.3 Dependencies on locked decisions

- `docs/features/feature-list.md` §§3, 6, 7, 8, 9 — reminder windows + caregiver backup alarm, invite-email-only rule, refill alert recipients, channel model, iOS PWA requirement, non-mutable critical notifications.
- `docs/contracts/service-catalog.md` — Notification public REST surface (9 routes), "publishes none / consumes 9 event types" contract, `/doses/due` + `patients/{id}/links` + `users/{id}` internal consumptions, event-catalog payloads.
- `docs/contracts/frontend-map.md` — Today screen feed/unread calls, push lifecycle rows (vapid-key → subscribe on grant → unsubscribe on logout), feed API-only (never Dexie-cached).
- `docs/architecture/platform-quality-baseline.md` — latency/availability/retention/resilience defaults; Resend + Web Push fail-open rows; idempotency rule.
- `docs/architecture/platform-observability.md` — logging/metrics/health/Sentry defaults + push-send counters.
- `docs/architecture/scheduled-jobs.md` — this service's four jobs and cadences (+ ledger-retention delta noted §6.1).
- `GLOSSARY.md` — Patient, Caregiver, Care Link, Care Link Invite, Dose, Reminder, Refill alert, Email fallback, Notification preferences.
- Map 2 ticket 05 + research tickets 09/10 — pull-model firing, feed/push-sub ownership, Resend pick, web-push mechanics (VAPID, aes128gcm, TTL/urgency/topic, iOS constraints, 404/410 pruning).
- Map 3 tickets 03/06/07/08/09/10 — self-hosted Postgres + Drizzle, per-service JWTs, Postgres outbox consumption, observability deltas, rate limits + directory cache, two-toggle prefs decision.
- `.scratch/medo-services/research/web-push.md` + `transactional-email.md` — protocol + provider facts.

### 7.4 Open questions

- OQ-NTF-01: ~~`GET/PUT /v1/notification-prefs` vs `/v1/notification-preferences`~~ — RESOLVED 2026-11-22: user approved Option A — `service-catalog.md` + `frontend-map.md` amended to `/v1/notification-preferences` (Map 3 t10 name wins); amendment noted under Contract gaps closed.
- OQ-NTF-02: ~~How `CareLinkInviteCreated` resolves `caregiverEmail` → `userId` for pref lookup~~ — RESOLVED 2026-11-22: user approved Option A — invite email is non-mutable/always-sent (no email→userId resolution needed); `careLinkNotifications` governs post-link Care Link notifications only. Narrows Map 3 t10's "toggle governs invite emails" wording — recorded here as the controlling decision.
- OQ-NTF-03: ~~Whether dose Reminder pushes should also write feed rows~~ — RESOLVED 2026-11-22: user approved Option A — NO feed rows for reminders; feed = persistent record of events (Care Link, refill), reminders are ephemeral push/email/local pings.
- OQ-NTF-04: `/v1/doses/due` window-class enum + per-window DTO fields — defined by Schedule & Dose (its OQ-SD-03); this PRD consumes whatever enum ships. Owner: Schedule & Dose HLD; blocks-HLD: no.
- OQ-NTF-05: Push `Topic`/TTL/Urgency exact values per window class — bounded by FR-NTF-010, tuned at LLD. Owner: LLD; blocks-HLD: no.
- OQ-NTF-06: Invite/auth email template content + sending subdomain (`notify.<domain>`) — domain is map fog; Resend templates are HLD detail. Owner: HLD; blocks-HLD: no.

### 7.5 Service boundary statement

The Notification Service solely owns all outbound messaging and the in-app feed: stored per-user feed rows, the two-toggle preference store, per-device push subscriptions, the delivery ledger, the pull-model reminder engine (`reminder-email-tick`), Resend transactional email, the remaining three embedded jobs, and consumption of 9 event types. It does NOT own dose/schedule state (Schedule & Dose), medicine/refill detection (Medicine), links/invites (Care), users/emails-directory ownership (Identity — directory is read-only consumption), or points/theme (Gamification). It publishes NO events. This matches the Notification heading in `service-catalog.md`.

## 8. Edge cases and failure modes

| Edge case | Requirement/NFR mapping | Notes |
|---|---|---|
| iOS user without installed PWA | FR-NTF-008, §13 | `pushManager.subscribe` impossible in Safari tab → zero subscriptions; email fallback + Today screen still cover; install prompt is frontend scope |
| Push endpoint returns 404/410 | FR-NTF-010a | Subscription pruned inline; never retried |
| Push endpoint returns 403 VapidPkHashMismatch | FR-NTF-010c | Subscription created under rotated VAPID key → pruned; client resubscribes under new key |
| VAPID key rotation | FR-NTF-007, 010c | `vapid-key` route serves new key; old subs die on next send → prune; clients refetch on app open |
| Dose marked between due-poll and push send | FR-NTF-011, 013 | Send is a best-effort snapshot ≤ ~60 s stale; ledger prevents repeats; accepted v1 race (no send-time re-check for push — email fallback DOES re-check per Map 2 t05) |
| Snooze then re-ping | FR-NTF-013b | Dose leaves due set while `now < snoozedUntil`, reappears after → exactly one re-ping; hourly rhythm resumes via subsequent windows |
| Midnight missed-lock | FR-NTF-014b, 011 | Missed dose appears under midnight window → missed push (patient+caregiver) + final fallback email; locked = no further windows |
| Outcome edited after reminders sent | FR-NTF-013c | Dose leaves/re-enters due set per new state; ledger keys on window-class so corrected state gets correct remaining pings only |
| `AccountDeleted` while tick in flight | FR-NTF-022, §8.1 | Purge wins; subscriptions deleted → subsequent sends fail/prune; no resurrection |
| Duplicate event redelivery | FR-NTF-023 | Per-`eventId` dedup → one feed row, one email max; pushes from events (refill) also deduped |
| Prefs toggled between event and send | FR-NTF-015, 006b | Pref checked at send time → latest value wins |
| Caregiver link ends between ticks | FR-NTF-012 | `patients/{id}/links` returns active only → next tick excludes ended caregiver; in-flight tick may complete (≤60 s grace, consistent with instant-revoke semantics) |
| User with zero push subscriptions | FR-NTF-012, 014 | Push fan-out skips silently; email fallback unaffected |
| Multiple devices per user | FR-NTF-012a | Every active subscription receives the push (per-device model) |
| Resend daily quota (100/day) exceeded | FR-NTF-019b | `429 daily_quota_exceeded` → fail-open + Sentry; quota resets UTC day; invite resend path exists via Care |
| Resend/web-push total outage during dose window | NFR-NTF-02, §8.1 | Fail-open per baseline; reminders degrade to in-app feed + Today screen; no crash |
| `/doses/due` upstream down > 1 tick | FR-NTF-011a | Tick aborted; reminders resume next healthy tick — doses still inside their windows reappear (hourly window covers gaps) |
| Care `links` lookup down during tick | FR-NTF-012c | Patient's sends skipped entirely that tick (no partial recipient sets — avoids patient-only spam when caregivers should also be alerted); next tick retries |
| Identity directory down during tick | FR-NTF-029, §8.1 | ≤60 s cache absorbs blips; on expiry sends needing emails skipped + Sentry (push sends unaffected — they don't need directory) |
| Push payload > 4 KB / non-ASCII medicine names | FR-NTF-016, 010 | Payload schema fixed + compact; truncation rule at LLD if needed |
| `read-all` during active feed use | FR-NTF-004 | Idempotent; frontend refetches — last-write-wins on `readAt` |
| Feed grows unbounded between retention runs | FR-NTF-024 | Daily job bounds growth; cursor pagination keeps reads cheap regardless |
| Subscribe POST for endpoint already registered to another userId | FR-NTF-008 | Upsert keyed (userId, endpoint) — endpoint re-assignment moves the row to the new owner (device changed hands); flagged for HLD confirmation |
| Malformed/forged push endpoint (SSRF) | FR-NTF-008b | Host allowlist validation before store AND before send — double guard |
| `broker_db` consumer lag | FR-NTF-026 | `broker-watchdog` counts lag → Sentry; consumers retry 5× → dead_letters manual replay |

## 8.1 Dependency failure behavior

| Dependency | Failure mode | Required behavior |
|---|---|---|
| Own Postgres `notification_db` | unavailable/timeout (5 s) | fail-closed → 503 on routes; jobs abort tick, retry next run (baseline matrix) |
| Schedule & Dose `GET /v1/doses/due` | timeout/unavailable (3 s + 1 retry) | tick aborted + log + Sentry; next minute retries; no partial sends for that poll cycle (FR-NTF-011a) |
| Care `GET /v1/care/patients/{id}/links` | timeout/unavailable | per-patient sends skipped that tick (FR-NTF-012c); event consumers retry per `@medo/eventing` → dead_letters after 5 attempts |
| Identity `GET /v1/users/{id}` | timeout/unavailable | ≤60 s consumer cache absorbs; beyond TTL, email-dependent sends skipped + Sentry; push sends unaffected; orphan-purge skips unresolvable batches (FR-NTF-025) |
| `broker_db` event transport | consumer failure | sequential retry → `dead_letters` after 5 attempts; `broker-watchdog` alerts daily; manual replay only (Map 3 t07) |
| Resend API | timeout/5xx/429 | 10 s + 2 retries exp. backoff → fail-open: log + Sentry, feed rows still recorded, no queue (baseline matrix) |
| Browser push endpoints | 404/410/403-mismatch | prune subscription inline; 429/5xx → bounded retry honoring `Retry-After` then drop + metric (baseline matrix) |
| Duplicate/redelivered events | at-least-once delivery | per-`eventId` dedup on every outward action (FR-NTF-023); consumers idempotent |
| Poison/malformed event payload | schema validation failure | `@medo/eventing` zod validation → counts as failed attempt → dead_letters after 5; no partial feed rows/emails |

## 9. Data requirements

### 9.1 Owned data

| Entity | Lifecycle | Ownership | Notes |
|---|---|---|---|
| Feed row (userId, type, title, body, createdAt, readAt) | create on event → read/mark → purge at retention (90d unread / 30d read) or `AccountDeleted` | owned solely per user; never shared | Stored rows — the in-app feed is the durable record; muted categories still recorded (Map 3 t10) |
| Notification preferences (userId, refillAlerts, careLinkNotifications) | lazy-create on first GET/PUT → update → purge on `AccountDeleted` | owned solely per user | Exactly two toggles; absent row = both ON |
| Push subscription (userId, endpoint, p256dh, auth, createdAt, lastSeen) | register/upsert → prune on 404/410/403-mismatch → delete on unsubscribe → purge on `AccountDeleted`/weekly orphan-purge | owned solely per user+device | Endpoint = bearer capability — stored like a secret, never logged, host-validated (research web-push.md) |
| Delivery ledger (doseId, windowClass, recipientUserId, channel, sentAt, eventId?) | insert on send → purge > 30d via `feed-retention` delta or `AccountDeleted` | owned solely | Enforces max-1-per-window push + max-2-per-dose email + eventId dedup; operational, not history |
| Consumer offsets (`last_event_id`) | advance per consumed event | owned solely | `@medo/eventing` pattern (Map 3 t07) |

### 9.2 Consumed/read data

- Schedule & Dose `GET /v1/doses/due?window=` — provider: Schedule & Dose, contract: internal REST. The sole dose-state input for the reminder engine (FR-NTF-011); no other dose data is read or stored.
- Care `GET /v1/care/patients/{id}/links` — provider: Care, contract: internal REST. Recipient mapping for reminders, refill alerts, and Care Link feed rows (FR-NTF-012, 020, 021); active links only.
- Identity `GET /v1/users/{id}` — provider: Identity, contract: internal REST directory. Resolves `{displayName, role, email?}` for email sends, feed-row text, and orphan-subscription checks; ≤60 s cache per Map 3 t09.

### 9.3 Shared/community data

None — all owned data is per-user private. No shared/community entities exist in this service.

### 9.4 Retention & deletion

- Feed rows: 90 days unread / 30 days after read — `feed-retention` job daily `04:00 UTC` (FR-NTF-024); also purged on `AccountDeleted` (FR-NTF-022).
- Push subscriptions: until unsubscribe / 404-410-403 prune / `AccountDeleted` / weekly orphan purge `Sun 04:30 UTC` (FR-NTF-025) — per baseline retention table.
- Notification preferences: account lifetime; purged on `AccountDeleted`.
- Delivery ledger: 30 days — `feed-retention` delta (FR-NTF-024); purged on `AccountDeleted`.
- Consumer offsets: advance continuously; reset-safe per `@medo/eventing`.
- Dead letters: platform-wide retention (>30d purge by this service's `broker-watchdog` — sole writer per `scheduled-jobs.md`).
- No backups in v1 — accepted risk (`platform-quality-baseline.md`).

### 9.5 Sensitive data

- User email addresses (from Identity directory + event payloads), display names — PII used for email sends and feed text.
- Push `endpoint` URLs = bearer capabilities (anyone holding one can push to that device) — stored as secrets, never logged, host-allowlisted.
- Push payloads contain medicine name/dosage/scheduled time — health-adjacent content visible on device lock screens; accepted v1 constraint (FR-NTF-016).
- VAPID private key — secret in env/SSM per Map 3 t06-adjacent secrets rule; never stored in DB.
- `RESEND_API_KEY` — secret in env/SSM; never logged.

## 10. External contracts touched

| Contract ID (verbatim) | Direction | Sync/Async | Public/Internal | Authz | Idempotent? | Catalog ref |
|---|---|---|---|---|---|---|
| `GET /v1/notifications?cursor=` | exposes | REST | public | session (own userId) | n-a | catalog §Notification public REST |
| `GET /v1/notifications/unread-count` | exposes | REST | public | session (own userId) | n-a | catalog §Notification public REST |
| `POST /v1/notifications/{id}/read` | exposes | REST | public | session (own userId) | yes (repeat no-op) | catalog §Notification public REST |
| `POST /v1/notifications/read-all` | exposes | REST | public | session (own userId) | yes | catalog §Notification public REST |
| `GET /v1/notification-preferences` | exposes | REST | public | session (own userId) | n-a | catalog §Notification public REST (renamed per Map 4 t09 amendment, 2026-11-22) |
| `PUT /v1/notification-preferences` | exposes | REST | public | session (own userId) | yes (upsert) | catalog §Notification public REST (renamed per Map 4 t09 amendment, 2026-11-22) |
| `GET /v1/push/vapid-key` | exposes | REST | public | public (non-secret key) | n-a | catalog §Notification public REST |
| `POST /v1/push-subscriptions` | exposes | REST | public | session (own userId) | yes (upsert by endpoint) | catalog §Notification public REST |
| `DELETE /v1/push-subscriptions/{id}` | exposes | REST | public | session (own userId) | yes (repeat no-op) | catalog §Notification public REST |
| `GET /v1/doses/due?window=` | consumes | REST | internal | service-JWT (`aud` Schedule & Dose) | n-a (read-only poll) | catalog §Schedule & Dose internal REST |
| `GET /v1/care/patients/{id}/links` | consumes | REST | internal | service-JWT (`aud` Care) | n-a | catalog §Care internal REST |
| `GET /v1/users/{id}` | consumes | REST | internal | service-JWT (`aud` Identity) | n-a | catalog §Identity internal REST |
| `RefillThresholdCrossed` | consumes | event | internal | n-a | idempotent per eventId (FR-NTF-023) | catalog §Event catalog |
| `CareLinkInviteCreated` | consumes | event | internal | n-a | idempotent per eventId | catalog §Event catalog |
| `CareLinkInviteDeclined` | consumes | event | internal | n-a | idempotent per eventId | catalog §Event catalog |
| `CareLinkInviteExpired` | consumes | event | internal | n-a | idempotent per eventId | catalog §Event catalog |
| `CareLinkCreated` | consumes | event | internal | n-a | idempotent per eventId | catalog §Event catalog |
| `CareLinkEnded` | consumes | event | internal | n-a | idempotent per eventId | catalog §Event catalog |
| `AccountDeleted` | consumes | event | internal | n-a | idempotent consumer (FR-NTF-022b) | catalog §Event catalog |
| `EmailVerificationRequested` | consumes | event | internal | n-a | idempotent per eventId | catalog §Event catalog |
| `PasswordResetRequested` | consumes | event | internal | n-a | idempotent per eventId | catalog §Event catalog |
| Resend send API | consumes | REST | external | API key | n-a (fail-open, no queue) | external provider — Map 2 t09 research |
| Browser push endpoints (POST) | consumes | REST | external | VAPID JWT | n-a (per-send retry bounds) | external — web-push protocol |

Publishes: **none** — explicit per catalog.

### 10.1 Exposed contracts — detail

- Feed routes: cursor-paginated list, unread count, mark-one-read, mark-all-read — sync REST under `/v1`, session authz scoped to caller `userId`; all idempotent reads/marks.
- Prefs routes: GET returns both toggles (default ON); PUT upserts only `refillAlerts`/`careLinkNotifications` — all other fields rejected (FR-NTF-006). Route name `/v1/notification-preferences` per amended catalog (OQ-NTF-01 resolved).
- Push routes: `GET /v1/push/vapid-key` public; `POST /v1/push-subscriptions` upserts `{endpoint, keys.{p256dh,auth}}` per device after endpoint validation; `DELETE /v1/push-subscriptions/{id}` removes own rows only.
- DTO rule: all responses are boundary DTOs; feed rows never leak internal fields (ledger keys, eventIds beyond dedup need).

### 10.2 Consumed contracts — detail

- `GET /v1/doses/due?window=` (Schedule & Dose): the reminder engine's only dose-state input, polled per window class every minute; response freshness is the correctness bound — the service trusts it absolutely and stores nothing (FR-NTF-011). Unavailable → tick aborts (FR-NTF-011a, §8.1).
- `GET /v1/care/patients/{id}/links` (Care): active-link recipient mapping for reminders/refill/Care-Link feed rows; returns active links only so ended links stop future sends automatically. Unavailable → per-patient skip that tick (FR-NTF-012c).
- `GET /v1/users/{id}` (Identity): directory resolution for `{displayName, email?}` — email sends, feed-row text, orphan-subscription checks; ≤60 s cache per Map 3 t09 with `ProfileChanged`/`AccountDeleted` invalidation.
- Resend API: transactional sends for invite/verify/reset/fallback emails; templates + sending subdomain are HLD detail (OQ-NTF-06); fail-open per baseline.
- Browser push endpoints: VAPID-signed POSTs per RFC 8030/8291/8292 via `web-push` library (Map 3 t01); endpoint host allowlist + payload/TTL/urgency/topic bounds per FR-NTF-010/016.

### 10.3 Events published & subscribed

- Published: **none** — explicit per catalog ("Publishes: none").
- Subscribed (9 types, all via `@medo/eventing` sequential in-order consumption with own-DB `last_event_id` offsets):
  - `RefillThresholdCrossed` (Medicine) → refill push + feed rows to patient + linked caregivers (FR-NTF-020).
  - `CareLinkInviteCreated` (Care) → invite email only, no feed row (FR-NTF-017, 021b).
  - `CareLinkInviteDeclined` / `CareLinkInviteExpired` / `CareLinkCreated` / `CareLinkEnded` (Care) → in-app feed rows for relevant parties (FR-NTF-021).
  - `AccountDeleted` (Identity) → purge all user notification data (FR-NTF-022).
  - `EmailVerificationRequested` / `PasswordResetRequested` (Identity) → auth emails via Resend (FR-NTF-018).
- Required reaction + idempotency: every consumer path dedupes per `eventId` (FR-NTF-023); 5 attempts → `broker_db.dead_letters`, manual replay only.
- `UserRegistered`/`ProfileChanged`/`MedicineArchived`/`DoseOutcomeChanged` are NOT subscribed — `UserRegistered`/`ProfileChanged` have no consumer by design (no welcome email), `MedicineArchived`/`DoseOutcomeChanged` belong to other services.

### 10.4 Authorization requirements

- Session routes: caller acts only on own `userId` (= session `sub`) — feed, prefs, subscriptions are per-account, NOT patient-scoped; there is no `/patients/{id}/` surface in this service.
- `GET /v1/push/vapid-key`: public — returns only the non-secret VAPID public key.
- No internal REST routes are exposed (catalog: "Internal REST — None").
- Outbound calls carry per-service asymmetric JWTs (`aud`-scoped, 5-min, minted per call, Map 3 t06): `aud` = Schedule & Dose / Care / Identity respectively.
- Caregiver notification delivery is NOT request-authz — it is recipient resolution from Care links + event payloads; no `check-link` call exists in this service.
- Frontend is never trusted: all authz server-side per request; push `endpoint` ownership verified by session `userId` binding at subscribe time.
- `patientId` = Identity `userId` for Patient accounts (no separate Patient entity — `frontend-map.md`).

### 10.5 Versioning & compatibility

- All exposed REST contracts under `/v1`; feed `cursor` and subscription `{id}` are opaque — format may evolve without contract change.
- Evolution rule: additive-only within `/v1`; breaking changes require a new version prefix + migration note per Architecture Standard.
- Known consumers constraining evolution: the combined frontend (all 9 public routes + Dexie-free feed reads + push lifecycle); Schedule & Dose is constrained BY this service's `/doses/due` consumption (its response shape is load-bearing for FR-NTF-011/014 correctness — OQ-NTF-04).
- Event schema evolution: additive-only unless versioned; consumed payloads (`{eventId, occurredAt}` envelope + minimal fields) may gain fields, never lose/rename without versioning — this service's zod schemas must tolerate additive fields.
- VAPID key rotation is a runtime concern, not a contract change: clients refetch `vapid-key` (FR-NTF-007); subscription rows survive rotation but die on next send → prune (FR-NTF-010c).

## 11. Dependencies and integrations

### 11.1 Upstream dependencies

- Own Postgres `notification_db` — feed, subs, prefs, ledger, offsets. Failure → fail closed, 503 (baseline matrix).
- Schedule & Dose `GET /v1/doses/due` — per-minute reminder-engine input; 3 s + 1 retry; tick aborts on failure (FR-NTF-011a).
- Care `GET /v1/care/patients/{id}/links` — recipient mapping; same retry/fail-skip semantics (FR-NTF-012c); plus 5 consumed events.
- Identity `GET /v1/users/{id}` — directory for emails/names/orphan checks; ≤60 s cache; plus 3 consumed events (`AccountDeleted`, `EmailVerificationRequested`, `PasswordResetRequested`).
- Medicine — `RefillThresholdCrossed` event only (no REST).
- `broker_db` event transport via `@medo/eventing` — 9 event subscriptions; consumer offsets in own DB.
- Resend — transactional email; API key via env/SSM; fail-open (FR-NTF-019).
- Browser push services (Apple/Google/Mozilla endpoints) — VAPID-signed sends; per-subscription failure isolation.

### 11.2 Downstream dependents

- Combined frontend — all 9 public routes via gateway: Today-screen feed + unread badge, prefs screen, push subscribe/unsubscribe lifecycle, `vapid-key` fetch.
- Schedule & Dose — this service is its heaviest internal caller (`/doses/due` every minute); its NFR-SD-01 already budgets the poll.
- API gateway (Caddy/nginx) — pass-through proxy; public-route table must list all 9 Notification routes (Map 3 t05); `vapid-key` is the only public-unauthenticated route.
- Care / Medicine / Identity — event producers whose payloads this service consumes; no synchronous dependency on them beyond the listed reads.
- UptimeRobot — `GET /health` liveness target (platform-observability.md).

### 11.3 Ordering constraints

- `POST /v1/push-subscriptions` must precede any push reaching that device — clients subscribe after `vapid-key` fetch + permission grant (frontend-map push rows).
- `AccountDeleted` consumption should complete before dependent cleanup expectations; late sends for the deleted user are impossible once subs are purged (subscriptions are the send target).
- `CareLinkEnded`/`AccountDeleted`-driven link removal takes effect on the NEXT `patients/{id}/links` fetch — in-flight ticks may complete (≤60 s grace, consistent with instant-revoke semantics).
- Consumers must treat all 9 events as at-least-once and per-`eventId` idempotent; sequential ordering per `last_event_id` offsets preserved.
- Deploy order unconstrained: service tolerates upstream/external outages via fail-open/fail-skip paths; reminder correctness self-heals next tick because `/doses/due` is re-polled fresh every minute.
- Resend domain verification (`notify.<domain>` DNS records) is a deploy-time prerequisite for email flows — domain selection is map fog (OQ-NTF-06).

## 12. Success metrics

| Goal | Metric | Instrumentation | Guardrails |
|---|---|---|---|
| G-1 | Reminder push coverage: due-window doses with ≥1 successful push / total due doses; tick success rate | `/metrics` push counters + `reminder-email-tick` run counter | Zero sends to snoozed/marked doses (upstream exclusion invariant); tick completes < 60 s |
| G-2 | Email fallback correctness: fallback emails per dose ≤ 2; T+1hr/midnight triggers fired on schedule | ledger query + email-sent counters | Zero third emails per dose (invariant); zero emails for marked-on-time doses |
| G-3 | Push subscription hygiene: prune rate on 404/410/403; orphan-purge removals; send success ratio | `/metrics` prune + send counters | Endpoint allowlist blocks 100% of non-push hosts (invariant) |
| G-4 | Feed correctness: rows written per event vs expected; unread-count accuracy; retention purge counts | feed counters + `feed-retention` run counter | Zero cross-user feed visibility (invariant); muted categories still recorded (invariant) |
| G-5 | Email delivery: sends per type (invite/verify/reset/fallback), failure rate | Resend response counters + Sentry events | Zero duplicate emails per eventId (invariant); fail-open never crashes consumer |
| G-6 | Pref enforcement: muted-category sends = 0; non-mutable sends unaffected | pref-check counters in send path | Zero muted pushes/emails (invariant); zero suppressed dose reminders/auth emails |
| G-7 | Event consumption: per-type consumed counts, dedup hit rate, dead_letters | consumer offsets + `/metrics` + watchdog counts | Zero unprocessed events after replay; idempotent re-delivery = no duplicates |
| G-8 | Purge completeness: `AccountDeleted` → zero surviving rows; orphan purge removes dead subs | post-purge verification queries + job counters | Zero surviving user data post-deletion (invariant) |

## 13. Assumptions and constraints

- Locked decisions cited, not re-decided: pull-model reminder firing on `/doses/due` + timer/state re-check for email fallback, zero reminder events (Map 2 t05); feed stored rows + retention + push-sub ownership + prefs ownership (Map 2 t05, Map 3 t10); two-toggle prefs with feed-rows-still-recorded mute semantics (Map 3 t10); reminder windows + caregiver backup alarm + snooze re-ping + iOS PWA requirement (Map 1 t06/09); invite-email-only + in-app for the rest (Map 1 t07); refill alert recipients + channel (Map 1 t08/09); no welcome email (Map 2 t05); Resend provider (Map 2 t09 research); web-push protocol mechanics (Map 2 t10 research); Postgres outbox consumption + dead_letters (Map 3 t07); observability/rate-limit/directory-cache baselines (Map 3 t08/09).
- Technical constraints already decided: Node.js + TypeScript + Fastify + Drizzle (Map 3 t01); `web-push` + `resend` + `jose` libraries already in the locked stack (Map 3 t01); self-hosted PostgreSQL `notification_db` (Map 3 t03); per-service asymmetric JWTs for outbound calls (Map 3 t06); embedded node-cron jobs (Map 3 t01 + `scheduled-jobs.md`).
- This PRD assumes the Architecture Standard's four-layer backend structure and one-combined-frontend topology; it does not re-decide them.
- Dose Reminder pushes do NOT write feed rows — user-approved 2026-11-22 (OQ-NTF-03 resolved): feed = persistent event record; reminders are ephemeral pings.
- Push sends are best-effort snapshots: a dose marked in the seconds between poll and send may still produce one stale push — bounded by the per-minute cadence and accepted at hackathon scale (no send-time re-check for push; email fallback re-checks via fresh poll state per Map 2 t05).
- Email fallback "state re-check" = the same fresh `/doses/due` response evaluated at send time within the tick — no second upstream call per dose.
- Caregiver email fallback requires Identity directory resolution per caregiver — directory cache (≤60 s) bounds lookup volume.
- `notification-preferences` route name adopted per Map 3 t10 and now canonical — catalog + frontend-map amended 2026-11-22 (OQ-NTF-01 resolved).
- Domain selection (`app.<domain>`/`api.<domain>`/`notify.<domain>`) remains map fog — non-blocking; affects only email template links + Resend DNS setup, not service logic.

## 14. Glossary and terminology

Terms used → `GLOSSARY.md` anchors: **Patient**, **Caregiver**, **Care Link**, **Care Link Invite**, **Dose**, **Reminder**, **Refill alert**, **Email fallback**, **Notification preferences**.

Avoid-list compliance: "Reminder"/"alert" used only in glossary sense; "notification" used for the service/feed/push generically per catalog naming; no "alarm" for Schedule; no "score/points/health" for Harmony Points (not referenced); no "drug/medication/prescription" for Medicine.

New technical terms (flagged `proposed-glossary-entry` for HLD/LLD clarity):

- **Feed row** — a stored per-user in-app notification record `{type, title, body, createdAt, readAt}`; the durable counterpart to ephemeral pushes/emails.
- **Delivery ledger** — operational per-(dose, window-class, recipient, channel) send record enforcing reminder dedup + max-2 email fallback + eventId idempotency; purged at 30 days.
- **Due-poll** — the per-minute `GET /v1/doses/due` pull that drives the reminder engine; the service's only dose-state input.
- **Window class** — the reminder window a due dose belongs to (T−30 / T / T+1hr / hourly / midnight missed-lock); enum owned by Schedule & Dose contract.
- **Backup alarm** — the caregiver-facing reminder subset (T+1hr onward while unmarked), distinct from the patient's full window set.
- **Push subscription** — per-device `{endpoint, p256dh, auth}` triple bound to a userId; endpoint is a bearer capability.
- **VAPID key** — ECDSA P-256 keypair authenticating push sends; public key served via `GET /v1/push/vapid-key`, private key in secrets.
- **Orphan subscription** — a push subscription whose userId no longer resolves in Identity; purged weekly.
- **Non-mutable notification** — dose reminders + auth emails, which prefs can never suppress (Map 3 t10).

## 15. Traceability matrix

| Need (feature-list §) | Goal | Story | FR/NFR | Contract(s) | Verification |
|---|---|---|---|---|---|
| §6 reminders (3 pings + hourly, missed ping) | G-1 | US-NTF-03 | FR-NTF-011…013, 016 | `/doses/due`, push endpoints | integration tests (fake clock) + payload schema test |
| §6 caregiver backup alarm (T+1hr+, hourly, stops on taken/midnight) | G-1 | US-NTF-04 | FR-NTF-012, 013 | `/doses/due`, Care links | integration tests |
| §6 missed = locked + midnight ping | G-1, G-2 | US-NTF-03, 05 | FR-NTF-011, 013, 014b | `/doses/due`, email | integration tests |
| §6 snooze = one re-ping | G-1 | US-NTF-03 | FR-NTF-013b | `/doses/due` exclusion window | integration test |
| §9 channels (server Web Push backup, no handoff) | G-1, G-3 | US-NTF-03, 04 | FR-NTF-007…010, 016 | push routes, push endpoints | contract + integration tests |
| §9 email fallback (T+1hr unmarked + midnight, max 2/dose) | G-2 | US-NTF-05 | FR-NTF-014, 019 | Resend, `/doses/due` | integration tests + ledger checks |
| §9 iOS PWA requirement | G-3 | US-NTF-03 | FR-NTF-008, §13 | push-subscriptions | contract tests + edge-case doc |
| §7 care-link notifications (email invite only, in-app rest) | G-4, G-5 | US-NTF-06, 07 | FR-NTF-017, 018, 021 | Care events, Resend | contract + integration tests |
| §8 refill alerts (push + in-app, refillThreshold/0, patient+caregivers) | G-4, G-6 | US-NTF-07 | FR-NTF-020, 015 | `RefillThresholdCrossed`, Care links | integration tests |
| §3 authorization reminders scope (patient + ALL linked caregivers) | G-1, G-7 | US-NTF-04, 07 | FR-NTF-012, 020, 021, 028 | Care links, session authz | contract tests |
| Map 3 t10 prefs (2 toggles, mute semantics, non-mutable) | G-4, G-6 | US-NTF-02 | FR-NTF-005, 006, 015, 028 | prefs routes | contract + integration tests |
| Auth emails (verify/reset, no welcome) | G-5 | US-NTF-06 | FR-NTF-018, 019 | Identity events, Resend | integration tests |
| Account deletion safety | G-4, G-8 | US-NTF-08 | FR-NTF-022, 024…027 | `AccountDeleted`, jobs | integration tests |
| Platform NFRs | — | — | NFR-NTF-01…06 | `/metrics`, `/health`, `/ready` | metric checks + smoke tests |

## Appendix A. Alternatives considered

- **Push-event model vs pull `/doses/due`** — pull chosen Map 2 t05: Notification owns all reminder policy; zero reminder-state events; Schedule & Dose stays policy-free. Rejected `DoseReminderDue` push events.
- **Per-user channel choice vs fixed channels** — fixed channels chosen Map 1 t09: local (frontend) + server push backup + automatic email fallback; no user-facing channel settings in v1.
- **Quiet hours / richer prefs v1** — deferred Map 3 t10: two toggles only; quiet hours + per-patient granularity are additive later.
- **Resend vs Brevo/Postmark/SES/SendGrid** — Resend chosen Map 2 t09 research: 3,000/mo free (100/day), best TS SDK + React Email, simple DNS auth; SendGrid disqualified (no permanent free tier), SES friction, Postmark too small, Brevo runner-up.
- **Hand-rolled Web Push vs `web-push` library** — library chosen implicitly via Map 3 t01 locked libs (`web-push` npm); RFC 8030/8291/8292 hand-rolling rejected per research (HKDF/AES-GCM/VAPID details easy to get wrong).
- **Feed rows for dose reminders** — rejected (OQ-NTF-03): reminders are ephemeral pings; feed = persistent event record (care-link, refill); avoids feed spam.
- **Send-time state re-check for push** — rejected: per-minute poll freshness ≤60 s is sufficient; email fallback re-checks via fresh poll state (Map 2 t05 requirement); push race accepted (edge-case table).
- **Store dose snapshot vs pull-only** — pull-only chosen Map 2 t05: zero dose-state duplication; `/doses/due` is the single truth each tick.
- **Separate worker service for jobs** — rejected Map 2/Map 3: embedded node-cron per service (Map 3 t01), no scheduler service.
- **SMS/WhatsApp channels** — out of v1 scope (NG-9); email+push cover the requirement at zero marginal cost.

## Appendix B. HLD-readiness checklist result

- Result: **pass**
- Date: 22-11-26 (draft self-check vs `prd-standard.md` §7 + `prd.schema.json`)
- Checker: Devin (self-check; `D:\Temp\validate_prd.py` run at draft time)
- Conditions: none — OQ-NTF-01/02/03 resolved via user decisions 2026-11-22 (route amendment applied; invite email non-mutable; no reminder feed rows); remaining OQs are HLD/LLD detail. `hld_readiness` mirrors this verdict pending user approval.
