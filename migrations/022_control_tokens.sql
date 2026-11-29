-- ── Migration 022: external control tokens (issue #8) ───────────────────────
-- Companion / Stream Deck buttons call a narrow /api/control/v1 API with a
-- bearer token issued by a console admin. The token is bound to ONE directory
-- user (the desk's intercom client): the backend only queues a command on that
-- user's existing SSE stream; the browser makes the actual SIP/WebRTC call.
-- Nothing here grants console access and no mute/bulk action is representable.
--
-- Only a SHA-256 digest of the random secret is stored. The token itself is
-- shown once at issue time; verification looks the row up by its id, then
-- compares digests with timingSafeEqual (see services/controlTokens.ts).
CREATE TABLE intercom_control_tokens (
    id                  TEXT PRIMARY KEY,
    name                TEXT NOT NULL,
    directory_user_id   TEXT NOT NULL REFERENCES intercom_directory_users(id) ON DELETE CASCADE,
    token_hash          TEXT NOT NULL UNIQUE,
    scopes              TEXT[] NOT NULL,
    allowed_groups      TEXT[] NOT NULL,
    allowed_presets     TEXT[] NOT NULL,
    created_by          TEXT NOT NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at          TIMESTAMPTZ NOT NULL,
    revoked_at          TIMESTAMPTZ,
    last_used_at        TIMESTAMPTZ
);

CREATE INDEX idx_control_tokens_user ON intercom_control_tokens (directory_user_id);
