# Porting Parley features to sister projects (issue #14)

Prepared 2026-11-28 against `open-turret` `main` and `callraven` `main`.
**Nothing in this plan changes those repositories**: they are separate
deployables with their own migrations, ports and UI, so shipping any item
means a branch and a tested PR there. What Parley can do alone is keep the
source portable and document the mapping (this file). Parley-side modules
already are self-contained - `transcriber/` is a standalone Node service and
`pbx-core/src/{siprec,liveness,mutes}.ts` only depend on that repo's own
`config.ts`, `db.ts`, `rtpengine.ts` and `calls.ts`.

## Already done / no port needed

- **CallRaven noise and music filtering** is already in place:
  `callraven/backend/speechGate.js` says it was ported from Parley's
  `vad.ts`/`pitch.ts`/`segmenter.ts`, and
  `callraven/backend/test/speechGate.test.js` covers speech, noise and held
  notes. `callraven/backend/liveTranscribe.js` calls it before whisper. Its
  thresholds are deliberately *not* Parley's any more (voice band from
  200 Hz, minimum speech 250 ms), after measurements on Asterisk prompts in
  commit `3748839`; copy Parley's numbers over it only with new measurements.
  CallRaven's `backend/vad.js` is a different turn-taking VAD (adaptive noise
  floor for voicebot conversations) and should not be replaced.
- **Open Turret's nginx 502 fix** is already present:
  `open-turret/controller/frontend/nginx.conf` has `resolver ... valid=10s`
  plus `set $backend` in both `/api/v1` blocks (commit `a6e0767`). Confirm in
  the deployed container; no code change is needed.
- **External PBX lines / shared line appearances** remain explicitly out of
  scope, as the issue says; they belong to Open Turret's own design.

## Open Turret: file-level plan

Open Turret's layout matches Parley's older shape: `pbx-core/src/` (no
`siprec.ts`, `liveness.ts` or `mutes.ts`), `controller/backend/src/`
(`settings.ts`, `directoryUsers.ts`, `live.ts`, `intercomClient.ts`,
`services/settingsService.ts`, `directoryUserService.ts`, `groupService.ts`,
`pbxCoreService.ts`), a monolithic `controller/frontend/src/App.tsx` with a
`DirectoryUsersPanel`, `intercom-client/src/{App,api}.tsx/ts`, migrations
`001..012`, and one shared `controller/frontend/nginx.conf`. Use Open
Turret's *next* migration numbers, not Parley's.

### 1. SIP-REC recording

| Parley source | Open Turret destination / work |
| --- | --- |
| `migrations/013_recording_transcription.sql` (SIP-REC parts only) | `migrations/013_siprec.sql`: `system_settings.siprec_srs_uri`, `intercom_directory_users.siprec_enabled`. |
| `pbx-core/src/siprec.ts` | New `pbx-core/src/siprec.ts`; metadata/SDP are generic, but check Open Turret's call ids and leg labels. |
| `pbx-core/src/rtpengine.ts` (`subscribeRequest` flags/SIPREC answer) | Extend Open Turret's `pbx-core/src/rtpengine.ts` with the same subscribe helpers; recording media must not change the live call's SDP. |
| `pbx-core/src/db.ts` (`getSrsUri`, `getUserPolicy`) | Widen Open Turret's read-only `db.ts` (currently HA1 only) with the same short-TTL cached lookups; update its design note. |
| `pbx-core/src/calls.ts` (`recording` flag, `setRecording`) | Same in Open Turret's `calls.ts`, so `/status` can show a real recording indicator. |
| `pbx-core/src/groups.ts` and `intercom.ts` (`startRecordingIfEnabled`, teardown `recording.stop()`) | Same hook points in Open Turret's group/direct handlers. Fail-open: a failed recording session must never drop a call. |
| `controller/backend/src/services/settingsService.ts` (`siprec_srs_uri` validation), `routes/settings.ts` | Same additions; admin-only. |
| `controller/backend/src/services/directoryUserService.ts` and `routes/directoryUsers.ts` (`siprec_enabled`, admin-only changes) | Same additions. |
| `controller/frontend/src/{api.ts,SettingsPanel.tsx,PeoplePage.tsx,AuditPanel.tsx}` | Add SRS URI to Open Turret's settings view and a "Record calls" switch to `DirectoryUsersPanel` in `controller/frontend/src/App.tsx`; audit labels in `AuditPanel.tsx`. |
| `controller/backend/src/services/liveHub.ts` (`recordedByPolicy`), `intercom-client/src/App.tsx` (REC badge) | Same, so the client shows recording only when the policy *and* SRS are actually in force. |

### 2. Avatars

| Parley source | Open Turret destination / work |
| --- | --- |
| `migrations/014_directory_user_avatars.sql` | New migration with `avatar`, `avatar_mime`, `avatar_updated_at` on `intercom_directory_users`. |
| `controller/backend/src/services/directoryUserService.ts` (`avatarVersions`, `getAvatar`, `setAvatar`) | Same functions; cap bytes/MIME types as Parley does. |
| `controller/backend/src/routes/intercomClient.ts` (`PUT/DELETE /me/avatar`, `GET /avatars/:extension`) | Same routes; version numbers let cached images refresh. |
| `intercom-client/src/{api.ts,App.tsx,styles.css}` (Avatar component, upload in the profile card, `.avatar` styles) | Port to Open Turret's intercom client; keep the initials fallback. |
| `controller/frontend/src/ui.tsx` (console avatars) | Open Turret's console has no `ui.tsx`; either add that file or inline the same small component in its `App.tsx`. |

### 3. Live transcription

This is the largest item: a new host-network service plus schema, API and
two UIs. Port it as one slice, then add retention/export/summaries later if
wanted (Parley's `chatService.ts`, `retentionService.ts`, `conversations.ts`,
`summaryService.ts`, migrations `016`, `020`).

| Parley source | Open Turret destination / work |
| --- | --- |
| `transcriber/` (whole directory: `Containerfile`, `src/*.ts`, `test/`) | New `transcriber/` service in Open Turret. Keep Parley's `INTERNAL_API_TOKEN`, `TRANSCRIPT_DEBUG_DIR`, shared-whisper and one-request-at-a-time rules; do not start a second whisper server. |
| `docker-compose.yml` (`transcriber` service), `.env.example` | Add service and secrets; pick host ports that do not collide with Open Turret's own admin/talking ports (Parley uses `:9080`/`:9081`; Open Turret uses `:9180`). |
| `migrations/013_recording_transcription.sql` (transcript tables, group `transcribe_enabled`) | New migration (or share the SIP-REC one above); use Open Turret's next number. |
| `controller/backend/src/services/transcriptService.ts`, `routes/intercomClient.ts` (`/groups/:code/transcript`) | Same read-only API for client users. |
| `controller/backend/src/services/liveHub.ts` (`latestIds`), `intercom-client/src/liveStream.ts` | Same "new transcript line" markers; Open Turret already has its own poll loop to replace. |
| `intercom-client/src/App.tsx` (transcript panel), `controller/frontend/src/GroupsPage.tsx` (Transcribe toggle) | Open Turret's console has no `GroupsPage.tsx`; add the toggle to its `App.tsx` groups panel and the transcript UI to its intercom client. |

### 4. Ghost-participant cleanup

- `pbx-core/src/liveness.ts` -> new `pbx-core/src/liveness.ts` in Open
  Turret; keep in-dialog OPTIONS, 481/503/send-error = gone, two unanswered
  checks, and `LIVENESS_MS`/`LIVENESS_TIMEOUT_MS`/`LIVENESS_MISSES`/
  `LIVENESS_PLAIN` in `pbx-core/src/config.ts` (adapt to the existing env
  naming).
- Hook in `pbx-core/src/groups.ts` and `intercom.ts` exactly where Parley
  calls `watchLegs()` and includes `stopWatching()` in teardown. Open
  Turret's B2BUA shape is the same, so this is a copy with local variable
  names checked, not a redesign.
- Test with a killed browser tab: both the group and direct calls must end,
  and a receive-only (listen-only) leg must not be mistaken for a ghost.

### 5. Remote mute

| Parley source | Open Turret destination / work |
| --- | --- |
| `migrations/019_group_mutes.sql` | New migration for `intercom_group_mutes`. |
| `pbx-core/src/mutes.ts`, `pbx-core/src/db.ts` (`loadMutes`), `pbx-core/src/index.ts` (`startMuteSync`) | Same files/calls; mutes survive a pbx-core restart. |
| `pbx-core/src/admin.ts` (`POST /mute`, `muted` in `/status`), `pbx-core/src/groups.ts` (join/mute enforcement), `pbx-core/src/rtpengine.ts` (`setBlocked`) | Same; use the existing admin auth. |
| `controller/backend/src/routes/live.ts` (`POST /live/mute`), `intercom-client/src/App.tsx` ("Muted by console") | Same; auditors get `{member, muted}`. |

### 6. Live updates over SSE

- `controller/backend/src/services/liveHub.ts` and `stream.ts` -> new files
  in Open Turret's `services/`; wire `GET /api/v1/live/stream` in
  `routes/live.ts` and `GET /api/v1/intercom-client/stream` in
  `routes/intercomClient.ts`, using the existing auth middlewares.
- `intercom-client/src/liveStream.ts` and
  `controller/frontend/src/liveStream.ts` -> copy and switch both apps from
  their REST poll to the stream, keeping the poll as fallback.
- Keep `X-Accel-Buffering: no` and the heartbeat; verify a backend restart
  costs one reconnect rather than 502s (the nginx fix above is already
  there).

## Verification for any ported item

Build and type-check all touched packages, run their suites, then exercise
the feature on a running Open Turret stack (or a CallRaven call) before
opening the PR. Do not merge PRs in either repo; leave them for review as
with Parley. Nothing in this plan was implemented in the sister repos on
2026-11-28, and none of it was run there.
