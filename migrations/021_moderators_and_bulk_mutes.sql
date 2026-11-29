-- ── Migration 021: group moderators + one-step "mute everyone but" ─────────
-- A moderator is a holder (someone with a button for the group) allowed to
-- mute the other people in that group from their own intercom client. Like
-- can_talk (issue #11), the flag is per button, set on the console's group
-- page by an editor/admin; the client has no way to grant it (issue #24).
ALTER TABLE intercom_directory_user_buttons
    ADD COLUMN can_moderate BOOLEAN NOT NULL DEFAULT FALSE;

-- One active bulk mute per group. It saves exactly who was muted and what
-- their mute state was before, so Undo restores that state rather than
-- unmuting people who were already muted. Both the individual mutes and this
-- record survive a pbx-core restart (mutes are reloaded from the DB).
CREATE TABLE intercom_group_bulk_mutes (
    group_id          UUID        PRIMARY KEY REFERENCES intercom_groups(id) ON DELETE CASCADE,
    extensions        TEXT[]      NOT NULL, -- everyone the action muted
    except_extensions TEXT[]      NOT NULL DEFAULT '{}', -- people kept talking
    previous_mutes    JSONB       NOT NULL, -- [{extension, by, at}] before the action
    muted_by          TEXT        NOT NULL, -- console actor (email), for the record
    muted_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
