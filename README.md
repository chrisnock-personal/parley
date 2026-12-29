<img src="brand/public/icon-512.png" width="72" alt="Parley logo">

# Parley

**An IP intercom for crews who talk while they work: talk groups and direct
calls in a web browser, with live transcripts, group chat and call
recording.** It runs as a handful of containers on one server, and the
people using it need nothing but a browser.

Each person logs in from any browser (a desk PC, a laptop, an iPad, a
phone), sees the groups they belong to and the people they can call, and
joins as many groups at once as their job needs. What's said in a group is
written down as it's said, typed messages sit beside it, and calls can be
recorded to a SIP-REC compliance recorder. Administrators run it from a
separate console.

![Parley in use: the Floor Manager is in the Production group while the Director talks; its conversation mixes what was said with what was typed](docs/images/01-hero.png)

*The Floor Manager (2007) during a countdown: Production is joined and
recorded, the Director is talking (the ring round the avatar), and the
conversation mixes said and typed lines. Studio Floor and All Call are
starred, so they stay open as full cards without being joined.*

A fuller tour is on the [project overview page](https://github.com/chrisnock-personal/project-overviews/tree/main/parley).

Parley (called Open Intercom until 2026-10-18) continues **ip-intercom**
(`chrisnock-personal/ip-intercom`) in a fresh repo, without its git
history. Trading-turret features (handsets, speaker, external PBX lines)
live in a sister project, **Open Turret** (`chrisnock-personal/open-turret`).

## Contents
- [Features](#features): [talk groups](#talk-groups), [direct intercom](#direct-intercom),
  [conversation](#conversation-transcripts-chat-read-aloud), [recording](#recording-sip-rec),
  [devices and themes](#devices-and-themes), [admin console](#admin-console),
  [external control](#external-control-companion--stream-deck)
- [Architecture](#architecture)
- [Run it](#run-it-podman-compose), [TLS](#tls), [setting up a client](#setting-up-an-intercom-client)
- [Repo layout](#repo-layout), [notes](#notes--knobs), [roadmap](#roadmap), [license](#license)

## Features

### Talk groups
A group is a party line: everyone in it hears everyone else who's talking.
Groups are **open mic**, **push to talk** or **listen only**. A user can be
in any number at once, and each joined group has its own mic toggle, wide
**Push To Talk** button, listen mute and volume. Muting and PTT happen in the
browser (gating the local mic track), so they take effect at once with no
signalling round trip.

A **listen-only** group is a paging zone. On the group's console page, the
people marked **Talks** can talk (push to talk); everyone else listens. A
listener's client joins by itself, receive-only (no microphone, nothing
sent), while a talker is in the group, and leaves when they've all gone. A
listener who leaves during a page isn't brought back until the next one;
one who joins by hand (**Listen now**) stays until they leave. If an
automatic join fails or drops, the client tries again (2, 4, then 8 s
later) while a talker is still there. The server enforces it too: pbx-core
blocks a listener's audio in rtpengine, so a client that sends audio
anyway still isn't heard.

- **Who's in it and who's talking**, shown on every group card whether or
  not you've joined (from pbx-core's live call list, pushed to the client
  within about half a second of a change; see Notes).
  The talking ring ignores music and held tones (a pitch check in the
  transcriber).
- **Favourites**: star a group to keep it as a full card. Cards are joined
  groups, then favourites, then groups opened from a tile; the rest fold
  into tiles under "Other groups".
- **Person card**: click any avatar to see the person's name, extension,
  whether they're online or talking, which of your groups they're in, and
  call them.

![A person card opened from the Production group: the Director, online and talking, with a button to call them](docs/images/02-person-card.png)

Under the hood a group call (`*8<dial_code>`) is B2BUA'd by pbx-core to
FreeSWITCH, which joins it into a `mod_conference` room of the same name,
used purely as a mixer.

**Presets** (per device, under the profile menu's *Presets*): save the groups
you're in as a named preset, such as "Show", and apply it to join those groups
in one go. Applying only joins: groups you're in that the preset doesn't name
are left alone, so a live call is never dropped. A preset group that's no longer
on your buttons is skipped. Presets are kept in this browser, not on the server.
Stream Deck / Bitfocus Companion control is not in this change (see the PR).

### Direct intercom
The **Intercom** card holds a user's ICM keys, one per person they call
often. Press one and the other side answers by itself (pbx-core adds
`Call-Info: answer-after=0` / `Alert-Info` auto-answer headers), so you're
talking straight away. Either side can **hold and resume** (a real
re-INVITE through rtpengine, not a local mute), and auto-answer can be
switched off per session for a manual Answer/Reject banner.

![A direct call from the Director, answered automatically and recorded, with mic, hold and hang-up controls](docs/images/03-direct-call.png)

### Conversation: transcripts, chat, read aloud
Switched on per group in the console:
- **Transcribe**: the `transcriber` service taps each member's own voice
  from rtpengine, cuts it into utterances at pauses, sends them to a
  whisper.cpp `whisper-server` (`WHISPER_URL`) and stores each line against
  the speaker, so two people talking over each other are still attributed
  correctly. Silence, muted members and music are never sent.
- **Chat**: members type to the group (1-1000 characters).

With both on, spoken and typed lines share one **Conversation** timeline,
marked *said* or *typed*, with an Everything / Spoken / Typed filter. Anyone
with a button for the group can read it, joined or not, and a *new* badge
marks unread lines.

Transcripts and chat are a **working aid** for catching up, not the record
(SIP-REC recording is). They're kept for the days set under Settings, or a
group's own setting: a set number of days, or **Don't keep** (lines still
show live but are deleted after 15 minutes). Deletion is checked every 5
minutes. With **Archive before deleting** on, lines are first written to a
dated JSONL file per group per day, on the `parley-archives` volume or by
SCP to another server, and nothing is deleted until the archive is written. An
SCP server's host key is pinned the first time Parley connects and a
different key is refused after that (Settings shows it, with Forget).

**Shift summaries**: when a shift ends (start times, optional names such
as "Day", and the time zone under Settings), each group that had anything said or typed gets a short AI
summary from the server's own Ollama (`OLLAMA_URL`, `OLLAMA_MODEL`;
nothing leaves the server). The newest sits at the top of the group's
conversation with the earlier ones a click away, and summaries are kept for
a year, after the lines are gone. Each summary has a **Source lines** disclosure
so you can check the still-kept lines it was made from; after retention deletes
those lines there is nothing to show. Groups set to Don't keep aren't summarised.

![The Production conversation with spoken and typed lines, and Studio Floor's transcript read without joining](docs/images/04-conversation.png)

**Read aloud** (per user, per group) speaks a joined group's incoming chat
messages with the browser's own voice: queued so they don't overlap, the
group's audio ducked to 30% while one is read, and held back while you hold
Push To Talk. Voice, speed and volume are per device.

**Feed groups** (per device, under the profile menu's *Feed groups*): tick a
group, such as programme sound or a commentary feed, and its audio drops to 30%
while anyone in another joined group or on a direct call is talking. It comes
back up 1.5 s after they stop, so it doesn't flap between words. Tick more than
one feed: feeds don't duck each other, and a slot turned down to zero isn't
counted as talking. Only incoming audio counts, so your own talking doesn't
duck a feed. This is in the client only: the mix on the server is unchanged,
and nothing is sent to the server.

![Read aloud on in Production: one message being read, one waiting, and the read-aloud settings in the profile menu](docs/images/04b-read-aloud.png)

### Recording (SIP-REC)
Turn on **Record calls** for a person and set the recording server URI
under Settings. pbx-core then acts as an RFC 7866 recording client for that
person's direct calls and group legs: it takes a copy of the media from
rtpengine (`subscribe request`, so nothing is added to the audio path),
sends the recorder one labelled stream per party plus RFC 7865 participant
metadata, and ends the session with the call. Recording fails open: if the
recorder can't be reached the call goes ahead unrecorded (logged). A
**REC** tag shows in the client's top bar when your calls are recorded, on
a direct call while it's recorded, and on a group while any member's leg
is.

![A Parley group call as received by CallNest, a SIP-REC recorder: the Director's leg into Production, complete with no packet loss](docs/images/05-recording.png)

### Devices and themes
The client is a web page served at `/intercom-client/`, so there's nothing
to install, and a user's groups, keys, favourites and read-aloud choices
follow them to whichever device they log in on (a hot-desk login:
extension + password). Two themes: a graphite **Panel** and a warmer
**Warm**. On a phone the cards stack into one column and a group's
conversation opens full screen.

**Keyboard shortcuts**: each group has a key (1-9, 0, in the order of your
groups): tap it to join, hold it to talk, Shift+key to leave. Intercom keys
are F1-F12, Enter answers or hangs up, H holds, Space talks to all joined
groups and M mutes you everywhere. Keys show as keycaps on the cards, are
changed in the profile menu's Keyboard section (saved per device), and
never act while you're typing or with Ctrl/Alt/Cmd held.

**Group moderators** (set on the console's Groups page) get a Mute/Unmute
button beside each person in a joined group's Participants list. They can't
mute themselves (their own mic controls stay theirs), and every change is
audited. Any group moderator can unmute anyone in that group, including a
Director mute. A moderator's Mute never replaces a mute someone else already
set. The muted person sees
*Muted by the Director* for a console mute, or the moderator's name for a
client mute, and Push To Talk is off until they are unmuted. A console
"mute everyone but…" is undone from Live; only one can be active in a group
at a time, so undo it before starting another. Undo
restores the mute state captured when the action started, so manual changes
to those people while it is active are overwritten.

**Microphone and speakers** are chosen per browser in the profile menu,
with a live level bar and a test sound. A change applies at once, to calls
already up as well (the microphone is swapped without renegotiating). If the
chosen microphone is unplugged, calls use the default. Safari on iPad and
iPhone can't choose an output from a web page, so there the menu points to
Control Centre instead.

<p>
<img src="docs/images/06-warm-theme.png" width="58%" alt="The client in the Warm theme">
<img src="docs/images/10-phone.png" width="38%" alt="The client on a phone: keys and groups, a joined group with push to talk, and the conversation full screen">
</p>

### Admin console
A separate console at `/` with a sidebar: **Live**, **People**, **Groups**,
**Conversations** (editors and admins), and for admins **Settings**, **Health**, **Audit** and **Backups**. Console
users are viewers, editors or admins (JWT roles); actions a role can't take
are greyed out with the reason.

- **Live**: who's online, each group in use with who's in it and who's
  talking, direct calls, and what's being recorded, straight from
  pbx-core's in-memory state (pbx-core's admin `/status`, enriched with
  names by the controller).
  **Remote mute:** open a group's people and **Mute** anyone in it
  (editors and admins, audited). pbx-core has rtpengine stop forwarding
  their audio, so nobody hears it and it isn't transcribed; they still hear
  the group, their client says the console has muted them, and Push To
  Talk is off. A mute stays if they leave and rejoin, and across a
  pbx-core restart, until someone unmutes them (saved in
  `intercom_group_mutes`; pbx-core loads them at start and every minute).
  **Mute everyone but…**: in one action, mute every member of a group except
  the people you tick, then **Undo bulk mute** to put the old mute state
  back in one step (including people who were already muted). Audited.
- **People**: everyone with a client login. Name, extension, login on/off,
  Record calls (admin only), their groups and ICM keys, password reset.
- **Groups**: talk mode, Transcribe and Chat, how long its transcripts and
  chat are kept, who has the group (give it to several people in one
  place) and who's in it now. Editors and admins can mark a member
  **Moderator**: that person gets Mute/Unmute beside each name in their own
  client's Participants list. The client can never grant this itself.
- **Conversations**: search what's still kept of every group's transcripts
  and chat by group, person, time and words; export the results as text or
  CSV (audited); and read the shift summaries, or **Summarise now** for the
  current shift so far.
- **Settings**: the SIP-REC recording server, how long transcripts and chat
  are kept, archiving them before deletion, and shift summaries.
- **Health**: host CPU/memory/disk, database size and table sizes,
  pbx-core reachability, and each container's logs (over the podman API
  socket; see below).
- **Audit**: a plain-language history ("Floor Manager: record calls turned
  on") filtered by time, person, kind and subject, exportable as CSV.
- **Backups**: `pg_dump` download and restore, `VACUUM ANALYZE`, purge and
  gzip archive (local or SCP) of old audit and session rows.

<p>
<img src="docs/images/07-console-live.png" width="49%" alt="The console's Live page: people online, Production in use with the Director talking, a direct call, one call recorded">
<img src="docs/images/08-console-people.png" width="49%" alt="The People page with the Floor Manager selected">
</p>
<p>
<img src="docs/images/09-console-group.png" width="49%" alt="The Groups page with Production selected: open mic, transcribed, with chat">
<img src="docs/images/09b-console-health.png" width="49%" alt="The Health page: host load, database, SIP core up, table sizes and logs">
</p>

The screenshots come from the demo crew (see [Demo data](#demo-data)),
with four scripted crew members talking and recording going to CallNest,
a SIP-REC recorder from another of my projects.

### External control (Companion / Stream Deck)

An admin can issue a **named control token** under **Settings → External
control**. It belongs to one desk user, has only the actions and groups/preset
names ticked there, expires after 90 days by default, and can be revoked at
any time. The token is shown once; Companion's HTTP Request action config
holds it, so treat that config as a secret. Control tokens are *not* console
logins, and console sessions do not work on the control API.

Buttons may only **join a group**, **leave a group**, **apply a named preset**
already saved in that browser, or **push to talk** (press and release).
There is no remote mute/unmute, bulk mute, membership change, call placement
or free-form payload: every code/name comes from the token's server-side
allow-list. The backend queues a small command on that user's existing
intercom-client SSE stream; the browser's own SIP/WebRTC code does the work,
so the desk client must be logged in and its stream connected. Each call is
audited (client id, action, result, never the token) and limited to ten
requests per client per second; refused attempts are capped at five per IP
per minute, after which they are rejected before any database lookup or audit
row.

**Push to talk has a dead-man's switch.** A control-initiated `ptt/down` opens
the mic for at most **45 seconds**. Fresh `down` requests act as keep-alives and
restart that window; a lost `up` (Companion crash, button box reboot, network
drop) therefore cannot leave the desk hot-mic'd for ever. While a control hold
is active the group card shows a prominent **"Talking via control panel"**
banner with the seconds remaining, and releasing with `ptt/up` (or a window
blur) closes it. Keyboard/pointer PTT on the desk is unaffected.

Example Companion **Generic HTTP Request** action (URL-encoded preset names):

```
POST http://<parley-host>:8445/api/control/v1/groups/floor-a/join
POST http://<parley-host>:8445/api/control/v1/groups/floor-a/leave
POST http://<parley-host>:8445/api/control/v1/groups/floor-a/ptt/down
POST http://<parley-host>:8445/api/control/v1/groups/floor-a/ptt/up
POST http://<parley-host>:8445/api/control/v1/presets/Desk%20Show/trigger
Authorization: Bearer pc_<id>.<secret>
```

The controller itself is published only on `127.0.0.1:3100`; nginx passes
only `/api/control/v1/*` from the LAN. **Use HTTPS**: `https://<parley-host>:8445/...`
(default; a self-signed local CA is installed as described under [TLS](#tls)).
Plain HTTP `:8080` redirects the control API to HTTPS by default, and the
backend also refuses any control command without an HTTPS `X-Forwarded-Proto`,
so a token cannot be sniffed off the LAN by mistake.

If a button box cannot do HTTPS, set `CONTROL_ALLOW_PLAIN_HTTP=true` in `.env`
so BOTH nginx (stops redirecting this one prefix) and the backend (accepts
plain HTTP) allow it. This is a **trusted-LAN-only opt-in**: the bearer token
then travels in clear text and anyone who captures it can hot-mic that desk.
Never expose `:8080` to the internet or enable the flag on an untrusted
network. Do not forward this prefix from the internet either way. Companion's
own REST API and Remote Access can stay off -it only needs an outgoing HTTP
Request action.

## Architecture
```
intercom-client (browser: getUserMedia/RTCPeerConnection, wss:// via nginx /ws)
      │ SIP/WS (WebRTC media, DTLS-SRTP)
      ▼
   pbx-core (drachtio + TS)  ◀─ ng ─▶  rtpengine (media anchor; DTLS-SRTP ↔ plain RTP)
      │ group calls (*8<code>) B2BUA'd to ▼              │ subscribe (copies of media)
   freeswitch (mod_conference open-mic mixer)            ├─▶ transcriber ─▶ whisper-server
                                                         └─▶ SIP-REC recorder (via pbx-core)
controller-frontend (nginx: console + /intercom-client/ + /ws proxy, HTTP+HTTPS)
                                                  ──/api/v1──▶ controller-backend
                                                                (Express+TS, Postgres)
```

Eight compose services: `postgres`, `controller-backend`,
`controller-frontend` (also serves the intercom client at
`/intercom-client/`), `pbx-core`, `rtpengine`, `freeswitch`, `transcriber`,
and `log-reader` (the Health page's container logs).

- **pbx-core is our own SIP code** in TypeScript on drachtio (registrar,
  direct and group routing, re-INVITE handling, SIP-REC), not a
  general-purpose PBX. It authenticates every REGISTER and INVITE with SIP
  digest auth and checks the caller is who the `From` says.
  It also notices a browser or phone that has gone without hanging up (a
  crash, a closed lid, lost Wi-Fi or power): every 15 s it sends each
  caller's leg an OPTIONS inside the call, and ends the call when that can't
  be delivered or goes unanswered twice (`LIVENESS_MS`, `LIVENESS_TIMEOUT_MS`,
  `LIVENESS_MISSES`; `LIVENESS_MS=0` turns it off, `LIVENESS_PLAIN=0` limits
  it to browsers for a phone that doesn't answer OPTIONS during a call).
- **rtpengine anchors all media**, so calls work across routed networks
  where devices can't reach each other, and bridges the browsers' WebRTC
  (DTLS-SRTP, ICE-lite) to plain RTP for FreeSWITCH, including two WebRTC
  legs bridged to each other.
- **The client is a genuine WebRTC endpoint** (real `getUserMedia`/
  `RTCPeerConnection`), laid out after Eyevinn's open intercom
  ([intercom-frontend](https://github.com/Eyevinn/intercom-frontend)): one
  direct-intercom slot plus any number of joined groups on one JsSIP UA.
- Controller conventions (`pg` pool, numbered migrations, JWT roles,
  append-only `audit_log`, background health polling) follow the author's
  Walk the Nxt Floor project.

### Media images are built locally, not pulled
Both media components are built from Dockerfiles under `images/` rather
than pulled as pre-built images, because the obvious public images don't
work: SignalWire's FreeSWITCH image is behind an auth-gated registry, and
the only `:latest` rtpengine on Docker Hub is ~5 years old.

- **`images/rtpengine`** installs `rtpengine-daemon` from the Debian
  bookworm package and runs it **userspace-only** (`--table=-1`) so it
  needs no kernel module in the container.
- **`images/freeswitch`** builds `FROM drachtio/drachtio-freeswitch-base`,
  overlaying a minimal `modules.conf`, a `sofia.conf` including our SIP
  profile, the intercom SIP profile + dialplan, and an open-mic conference
  profile. The profile's bind IP is set explicitly via `FREESWITCH_BIND_IP`
  (see `entrypoint.sh`) rather than FreeSWITCH's own `$${local_ip_v4}`
  auto-detection -on a multi-homed host, that auto-detection can pick a
  different interface than the one pbx-core is configured to dial, which
  silently breaks every group call.

  The event socket (`mod_event_socket`, control port 8021) is ours too: it
  listens on `127.0.0.1` only, with the loopback ACL, and needs
  `FREESWITCH_ESL_PASSWORD` in `.env` (letters, digits, `-`, `_`). The container
  refuses to start without it, so the group-call mixer stays down until it is
  set. Nothing off this host uses port 8021. To check from the host:
  `podman exec -ti parley-freeswitch sh -c 'fs_cli -p "$FREESWITCH_ESL_PASSWORD" -x "sofia status"'`.

## Run it (podman-compose)
```bash
cp .env.example .env
# edit .env: set RTPENGINE_PUBLIC_IP to this host's routed/LAN IP, and
# fill in JWT_SECRET, ADMIN_PASSWORD, PGPASSWORD, DRACHTIO_SECRET and
# INTERNAL_API_TOKEN (`openssl rand -hex 24` each). There are no defaults:
# the stack refuses to start without them.

# Once per host, first: log-reader's socket directory (see "The Health page's log viewer").
podman-compose up -d --build
```
- Ports: the console's host ports come from `PARLEY_HTTP_PORT` and `PARLEY_HTTPS_PORT` in `.env` (defaults 8080 and 8445). The URLs below assume the defaults.
- Controller UI: `https://<host>:8445` (plain `http://<host>:8080` serves
  `localhost` only and redirects everyone else to HTTPS) -sign in
  with `ADMIN_EMAIL` / `ADMIN_PASSWORD` from `.env`. That's only the first
  password: the console asks for your own (12+ characters) before anything
  else, and the server refuses every other request until then. A forgotten
  one: start once with `ADMIN_PASSWORD_RESET=true`. (Host `8445`, not the
  usual `8443` -see `docker-compose.yml`'s comment: `8443`/`8444` collide
  with other projects on the reference lab host.)
- Intercom Client: `http://localhost:8080/intercom-client/` (`getUserMedia`
  needs a secure context, and `localhost` is browser-exempted) or `https://<host>:8445/intercom-client/` (works from a
  genuinely separate machine too, once you click through the self-signed
  cert warning once per browser -see "TLS" below).
- Controller API: `https://<host>:8445/api/v1/...` through nginx. The
  backend's own `:3100` is bound to `127.0.0.1` only.
- pbx-core SIP/WS: `<host>:8188`, SIP UDP/TCP on `:5063` (neither is the
  standard `:8088`/`:5060` -see `pbx-core/entrypoint.sh`'s comment: this
  host also runs another SIP stack, `asterisk-ci`, that already holds both).
- Postgres: `127.0.0.1:5433` on the host, for direct inspection.
- Internal only: drachtio's control port `127.0.0.1:9022`; pbx-core's
  `/status` (`:9080`) and the transcriber's `/talking`/`/poke` (`:9081`)
  need `Authorization: Bearer $INTERNAL_API_TOKEN` (bind address configurable
  with `INTERNAL_API_HOST`, default `0.0.0.0` -see "TLS" below); FreeSWITCH's
  `:5080` accepts INVITEs only from this host's own address (ACL `pbx_core`).

`pbx-core`, `rtpengine`, and `freeswitch` run with `network_mode: host` —
required so rtpengine can anchor media reachably for endpoints on other
subnets in a routed deployment.

### Upgrading past migration 022
If you created `intercom_control_tokens` by hand to work around the old #74
migration error, drop that table before upgrading, then reissue the control
tokens from the console:
```sql
DROP TABLE intercom_control_tokens;
```
Migration 022 deliberately does not skip an existing table: a hand-made one
may lack the directory-user foreign key, so its tokens could outlive that user.

### Demo data
Set `SEED_DEMO=true` in `.env` before `podman-compose up` to get a
ready-to-use demo: a broadcast control-room crew on extensions **2001-2008**
(Director, Producer, Vision Mixer, Audio Engineer, Camera 1/2, Floor
Manager, Graphics), all with password `DEMO_PASSWORD` (default
`demo1234`). There are five talk groups: Production and Engineering (open
mic), and Cameras, Studio Floor and All Call (PTT). Each crew member gets
ICM keys to the people they'd talk to and buttons for their groups.
Seeding is additive and idempotent: existing extensions and group dial
codes are never touched, so it's safe to leave on. Production is created with
live transcription on, so the demo shows it straight away.

### The Health page's log viewer
The console's Health page shows recent logs from Parley's own containers.
They come from `log-reader`, a small service that is the only container with
the podman API socket. It answers one request, the last N lines of one of
Parley's seven containers, for callers with `INTERNAL_API_TOKEN`; it isn't
published on any host port, and it builds the podman request itself, so
nothing can reach the rest of the podman API through it. The backend has no
socket. It needs one host-level prerequisite (rootless podman):
```bash
systemctl --user enable --now podman.socket
```
On SELinux-enforcing hosts (Fedora/RHEL), `log-reader` runs with
`security_opt: label:disable`: SELinux denies a confined container from
connecting to the podman socket whatever the file permissions, and no stock
boolean covers it. Every other container stays confined. Without the socket,
the log viewer shows an error and everything else works. The error says what
is missing and gives the `systemctl` command above (#106).

The stack can start before the socket is enabled: `log-reader` mounts the
socket's directory, not the socket file, so enabling the socket later works
without restarting the stack or deleting anything (#107). The directory has to
exist when the stack starts, and it lives under `/run`, which is emptied at
every reboot. Run this once, as the user who runs the stack, and systemd makes
the directory now and after each reboot, whether or not `podman.socket` is
enabled:
```bash
mkdir -p ~/.config/user-tmpfiles.d
echo 'd %t/podman 0755 - - -' > ~/.config/user-tmpfiles.d/parley-podman.conf
systemctl --user enable systemd-tmpfiles-setup.service   # usually on already
systemd-tmpfiles --user --create
```

### TLS
`controller-frontend` creates a small **local CA** on first start, and that
CA signs the server certificate nginx presents. Both are kept in a volume,
so they survive redeploys. HTTPS is on `:8445` (see `docker-compose.yml`).
Plain HTTP (`:8080`) serves `localhost` and `/ca.crt` only; any other visit
redirects to HTTPS, so passwords never cross the LAN in clear text and the
browser allows the microphone (it needs a secure context). The one opt-in
exception is `CONTROL_ALLOW_PLAIN_HTTP=true` for Companion boxes on a trusted
LAN (see [External control](#external-control-companion--stream-deck)); it
never exempts console or client pages.
Nothing else needs configuring beyond `RTPENGINE_PUBLIC_IP` in `.env`, which
is used as the certificate's IP entry. The client's SIP/WS signaling is
proxied through the same nginx at `/ws`.

**Postgres TLS** (`controller-backend`): `PGSSL=true` encrypts the DB
connection *and* verifies the server certificate (previously verification was
silently disabled). With no `PGSSL_CA`, Node's system CA store is used. For a
private CA, set `PGSSL_CA` to a PEM path mounted into the backend container
(see the commented volume in `docker-compose.yml`); a missing or unreadable
file is a hard error, never a downgrade. Self-signed lab databases with no CA
file can set `PGSSL_INSECURE=1` to skip verification explicitly -this logs a
loud warning on startup and must not be used on an untrusted network. This is
only one piece of [issue #35](https://github.com/chrisnock-personal/parley/issues/35);
SIP/RTP for desk phones is covered by the SIP/TLS + SRTP section below, and
the internal HTTP APIs stay plain unless you turn on TLS for them.

**log-reader TLS** (`log-reader` ↔ `controller-backend`, [issue #35](https://github.com/chrisnock-personal/parley/issues/35)):
the Health page's log requests carry `INTERNAL_API_TOKEN` over the compose
network. It is optional and off by default. To turn it on:

1. Make the certificate with `scripts/generate-internal-tls-cert.sh` (see the
   internal APIs section below). Its name list includes `log-reader`.
2. The compose file mounts the certificate folder into `log-reader` read-only.
   Set `LOG_READER_TLS_CERT=/etc/parley/internal-tls/cert.pem` and
   `LOG_READER_TLS_KEY=/etc/parley/internal-tls/key.pem` in `.env`.
3. Set `LOG_READER_URL=https://log-reader:9300` in `.env`, and
   `NODE_EXTRA_CA_CERTS=/etc/parley/internal-tls/ca.pem`, so the backend trusts
   the certificate.

Setting only one of the two TLS variables stops `log-reader` at start-up. The
backend picks HTTP or HTTPS from the URL scheme, so a mismatch fails the log
viewer and does not downgrade anything.

**Internal API bind address**: pbx-core's `/status` (`:9080`) and the
transcriber's `/talking`/`/poke` (`:9081`) still use plain HTTP with
`INTERNAL_API_TOKEN`. They keep binding `0.0.0.0` by default, because a
bridge-networked controller-backend cannot reach a loopback-bound host
service under WSL. Set `INTERNAL_API_HOST` in `.env` to narrow the bind to one
address (e.g. `127.0.0.1` when the caller shares that network namespace, or
the host address the caller can actually reach). Default and WSL behaviour
are unchanged.

**Internal APIs over TLS** (opt-in): set `INTERNAL_API_TLS_CERT` and
`INTERNAL_API_TLS_KEY` on pbx-core and the transcriber, and both serve HTTPS
on the same ports, so the token is no longer sent in clear. Both services
take the same pair, and every caller must switch with them: a plain-HTTP
caller of an HTTPS server (or the reverse) fails, with no fallback.
1. Make the certificate with `RTPENGINE_PUBLIC_IP=<this host's LAN IP> scripts/generate-internal-tls-cert.sh`. It writes `cert.pem`, `key.pem` (mode 600) and `ca.pem` to `certs/internal/` (or `INTERNAL_TLS_DIR`). One certificate covers `127.0.0.1`, the LAN IP, `log-reader` and `parley-internal`, so pbx-core, the transcriber, controller-backend and log-reader all use the same files. Give the key the owner the container user needs (an unreadable key stops the service at start). Refuses to replace an existing key unless `FORCE=1`.
2. The compose file already mounts that folder read-only into pbx-core, the transcriber, controller-backend and log-reader. Nothing is switched on until `.env` sets the variables (see `.env.example`): `INTERNAL_API_TLS_CERT`, `INTERNAL_API_TLS_KEY`, `NODE_EXTRA_CA_CERTS`, `LOG_READER_TLS_CERT`, `LOG_READER_TLS_KEY`.
3. Switch the URLs to `https://` in the same `.env`: `LOG_READER_URL`, `PBX_BASE_URL` and `TRANSCRIBER_URL` (controller-backend), `PBX_STATUS_URL` (transcriber), `TRANSCRIBER_POKE_URL` (pbx-core).
4. Every caller must switch together with its server: a plain-HTTP caller of an HTTPS server (or the reverse) fails, with no fallback. Restart all of them after the change, since each reads the pair only at start-up.

The helper that reads the pair is in `pbx-core/src/internalAuth.ts`
and `transcriber/src/internalAuth.ts`, which are kept identical. Not yet
verified in the running stack (see the PR).

**SIP/TLS and SRTP for desk phones** ([issue #35](https://github.com/chrisnock-personal/parley/issues/35)):
pbx-core's drachtio SIP stack can listen on TCP **5061** with `sips:` when
`SIP_TLS=on` is set in `.env`. It is **off by default**: without that flag
existing installs keep their UDP/TCP 5063 and WS 8188 listeners and need no
certificate. Where enabled, SDES SRTP is **mandatory**: an INVITE (or
re-INVITE) with plain `RTP/AVP` is rejected with 488. rtpengine terminates the
SRTP at that edge and offers plain RTP to FreeSWITCH, so the existing UDP
`intercom` profile and browser/WebRTC clients are unchanged. A `sips:` SIP-REC
destination also gets SDES from rtpengine. No second model/media server is
involved.

1. Generate an internal CA and server certificate once per installation:
   `RTPENGINE_PUBLIC_IP=<host LAN IP> scripts/generate-sip-tls-cert.sh ./certs/sip`
   (`SIP_TLS_DNS` sets the certificate's DNS name, default `parley.local`).
   The script writes `ca.pem`, `cert.pem` and a `0600` `key.pem` into the
   mounted directory, and keeps the CA's private key in `./certs/sip-ca/ca.key`
   (`SIP_TLS_CA_DIR` overrides that). `certs/sip/.gitkeep` is tracked, so a
   fresh checkout already has a valid bind source and podman-compose starts
   with TLS off even before any certificate is generated.
2. Set `SIP_TLS=on` and `SIP_TLS_DIR=<that directory>` in `.env` (optional:
   `SIP_TLS_PORT` if 5061 is already used, and `SIP_TLS_CHAIN_FILE` for the
   drachtio chain path inside the container). `docker-compose.yml` mounts the
   directory read-only into pbx-core; with `SIP_TLS=on`, drachtio refuses to
   start if the files are missing or unreadable, and logs one line at every
   start saying whether the listener is on or off. Leave `SIP_TLS` unset to
   keep the old, non-TLS start-up path.
3. Trust `ca.pem` on each SIP/TLS phone and configure it for `sips:`,
   TLS 1.2+ and SRTP — SDES (`RTP/SAVP` with `a=crypto`) is the expected
   shape; a DTLS-SRTP offer is also accepted and terminated by rtpengine.
   Signalling to the browser remains WSS through nginx; no browser change is
   needed.
4. Verify after restart: `ss -ltnp | grep 5061`, TLS handshake with
   `openssl s_client -connect <host>:5061 -tls1_2 -CAfile ca.pem`, and a
   test INVITE with and without `a=crypto`. A plain UDP INVITE to 5061 is not
   accepted. Not verified in a live PBX here.

**Trust the CA on each device** (once per device):
- **iPad / iPhone**: open `http://<host>:8080/ca.crt` in Safari and allow
  the profile download. Install it in Settings → *Profile Downloaded*, then
  turn it on under Settings → General → About → *Certificate Trust
  Settings*. Tapping through Safari's certificate warning is **not
  enough**: WebKit doesn't extend that exception to WebSocket connections,
  so the client's SIP line never connects ("connecting…" forever).
- **Desktop browsers**: import `ca.crt` as a trusted authority, or click
  through the warning (desktop Chrome/Firefox do allow the WebSocket after
  that).

The CA has **no** name constraints: iOS rejected a name-constrained version
(see `controller/frontend/entrypoint.sh`). Its private key never leaves the
`parley-tls-certs` volume, but anyone holding that key could mint
certificates that trusting devices would accept for any site, so protect
the volume, and remove the profile from devices you no longer use. The server certificate follows Apple's rules (825-day validity,
server-auth usage) and is re-issued automatically within 30 days of expiry.
If `RTPENGINE_PUBLIC_IP` changes, a new CA is generated and every device
must install it again.

**Your own certificate** (Settings → *HTTPS certificate*, admins): upload a
server certificate with its chain and the private key (PEM, no passphrase),
for example from your company's CA that devices already trust. The backend
checks the key matches, the dates and the chain order, and writes them to
the `parley-tls-custom` volume (the backend never sees the local CA's key);
`controller-frontend` switches to them within about 10 seconds, without a
restart, and back to its own if they're removed or expire. The card shows
the certificate actually being served.

### Speech and summary model links

The transcriber reaches whisper at `WHISPER_URL`, and controller-backend reaches Ollama at `OLLAMA_URL`. Both default to the same machine. Setting `PARLEY_REQUIRE_ENCRYPTED_MODEL_LINKS=on` makes each service refuse to start when one of these is a plain `http://` address to another machine. Loopback, `localhost` and `host.containers.internal` always pass, and `https://` addresses pass. The setting is off by default, so existing setups do not change. The check runs at startup only. It does not verify the server's certificate or any sign-in: a remote model server still needs its own token or allow list.

### Encrypted backups and archives
Settings → *Encrypt backups and archives* takes an [age](https://age-encryption.org)
public key. With one set, database backups (downloaded as `.sql.age`),
Backups archives (`.sql.gz.age`) and transcript/chat archives
(`.jsonl.age`) are encrypted before they're downloaded or written anywhere.
Parley only has the public key, so whoever takes over the server or copies
the files can't read them; keep the private key elsewhere:
```bash
age-keygen -o parley-backup.key              # prints the public key to paste in
age -d -i parley-backup.key parley-backup-2026-11-24.sql.age > backup.sql
```
Restore takes the decrypted `.sql`. The live database itself isn't
encrypted by Parley: use disk encryption on the host for that.

### Setting up an intercom client
1. Console → **People** → add a person (name, extension, client login
   password), then give them groups and ICM keys (the people they can call
   with one press).
2. Open `https://<host>:8445/intercom-client/` (or
   `http://localhost:8080/intercom-client/` on the host itself), log in with the extension
   + password.
3. Press an ICM key -direct calls auto-connect instantly (pbx-core's
   auto-answer headers) on the Intercom panel; press the same key again to
   hang up. Press **Join** on a group to enter its FreeSWITCH
   conference; join as many groups as you like, and **Leave** each one
   separately. A group with `ptt_default` set starts muted: hold
   **Hold to talk**, or click the mute toggle to latch the mic open.
4. Testing two intercom clients on **one machine**: use genuinely separate
   browser contexts (an Incognito window, or a different browser)
   -duplicated tabs share `sessionStorage` and will fight over the same
   login.

### Testing a group (open-mic)
1. Console → **Groups** → add a group (talk mode *Open mic*, *Push to
   talk* or *Listen only*; for listen only, mark who **Talks** once people
   have it). The dial code defaults to a slug of the name. Tick
   *Transcribe* and/or *Chat* if wanted.
2. Give it to people, either on the group's own page or on each person's
   page under **People**.
3. Have a client press **Join** on the group: pbx-core routes
   `*8<dial_code>` to FreeSWITCH, which joins every talking member into the
   same conference. Everyone unmuted hears everyone else.

### Browser tests (console)

The console's browser tests (Playwright, Chromium) mock the controller API in
the browser, so they need no backend, database or phone system. One command,
from the repo root:

```sh
(cd intercom-client && npm ci)
cd controller/frontend && npm ci && npx playwright install --with-deps chromium && npm run test:e2e
```

They run in CI as the `console-browser` job in `.github/workflows/checks.yml`.

One more test runs against the real controller and database (first sign-in,
forced password change, then every page). It needs an empty, throwaway
PostgreSQL 16 database, given by the usual `PG*` variables:

```sh
(cd controller/backend && npm ci && npm run build)
(cd controller/frontend && npm run test:e2e:real)
```

CI runs it as the `console-real-server` job.

## Repo layout
```
docker-compose.yml          -full stack (this is what you run)
.env.example                -copy to .env and fill in
pod.yaml                    -alternative: podman play kube (pbx-core+rtpengine only)
migrations/                 -controller's numbered SQL migrations
controller/
  backend/                  -Express API: auth, endpoints, groups, intercom,
                               directory users, intercom client login, system
                               health/audit/logs, admin db backup/restore
  frontend/                 -console (Vite/React, built + served by nginx) —
                               its Containerfile also builds intercom-client/
                               as a second stage, served at /intercom-client/;
                               entrypoint.sh generates a self-signed TLS
                               cert on first start
intercom-client/            -real-browser intercom client (Vite/React/TS):
                               genuine getUserMedia/RTCPeerConnection, an
                               Intercom (direct) slot + N groups,     
                               directory-user login
pbx-core/                   -drachtio SIP core: registrar, direct/group
                               routing, rtpengine wrapper, admin status API
log-reader/                 -the only container with the podman socket: the
                               Health page's container logs, nothing else
images/
  rtpengine/                -rtpengine media relay image (Debian package, userspace mode)
  freeswitch/                -group open-mic mixer image (FROM drachtio FS base + conf overlay)
patches/
  endpoint-auto-answer.md   -reference notes for the separate, unrelated
                               container-sip-endpoint sibling project
```

## Notes / knobs
- **Live updates are pushed, not polled** (issue #12). controller-backend
  runs one loop that reads pbx-core's status and the transcriber's
  who's-talking every 500 ms for everybody, and streams each client's view
  (`GET /api/v1/intercom-client/stream`) and the console's Live page
  (`GET /api/v1/live/stream`) as server-sent events, only when it changes.
  The browsers read them with `fetch()`, so the token stays in the
  `Authorization` header. If a stream drops they poll the matching REST
  route (every 1 s / 3 s) and reconnect on their own.
- **SIP digest auth is on** for pbx-core's REGISTER/INVITE (RFC 2617/3261) —
  each directory user's intercom-client login password doubles as their SIP
  credential (pbx-core stores/checks a precomputed HA1 hash of it, never the
  plaintext -see `migrations/011_directory_user_sip_auth.sql`). A directory
  user created or password-reset before this migration, or whose extension
  was changed since, needs a password reset (People -> **Reset password**) before they can register again.
  pbx-core caches each HA1 for 15 s; when a REGISTER fails against the
  cached copy it re-reads it once from the database before counting the
  failure (issue #72), so a new password (or realm) works straight away and
  the first try does not count toward the lockout. A cached "no such user"
  is re-read once per 15 s window, and repeat tries for that name are answered
  from the cache, so guessing names costs at most two database reads per window.
- **Direct WebSocket clients**: browsers share nginx's address, so failed
  sign-ins over WebSocket are not counted per source by default. Set
  `SIP_WS_PROXY_ADDRESSES` (see `.env.example`) to count every other address.
  Setup (issue #72):
  1. Find nginx's address on the Docker network: `docker inspect parley-controller-frontend`, then `NetworkSettings.Networks`.
  2. Set `SIP_WS_PROXY_ADDRESSES` to that address in `.env` and restart pbx-core.
  3. Check: a browser sign-in through nginx is not counted per source, and a direct client on `:8188` is.
  pbx-core does not log the source address, so step 1 is the way to find it. Not yet verified on a running stack.
- **Directory passwords have an 8-character minimum for new passwords only**
  (issue #64): the People page and the API refuse to save a shorter one, but
  a user who already had 1-7 characters when the check landed keeps it, on
  the intercom-client login and on SIP. Ask them to reset it (People ->
  **Reset password**); a reset enforces the minimum.
- **Endpoint REST API tokens**: `controller-backend` sends `Authorization:
  Bearer <token>` on every call to an endpoint's `rest_url` when one is set
  (`POST /endpoints/:id/regenerate-token`, admin-only, returns the token
  once -no other route ever exposes it again). Optional, not required: an
  endpoint with no token configured gets no `Authorization` header at all.
  Whether this is actually enforced depends entirely on that endpoint's own
  implementation -nothing built into this repo runs a real endpoint today
  (`intercom_endpoints` is empty by design; `intercom-client` doesn't use
  this REST path at all, it dials pbx-core directly over SIP).
  Still unauthenticated: FreeSWITCH's own `intercom` SIP profile (the
  pbx-core-to-FreeSWITCH leg, internal-only) -add FreeSWITCH auth before
  this leaves the lab.
- TLS is self-signed (see "TLS" above) -fine for a private LAN lab, but
  every browser/device needs its own one-time trust exception. Swap in a
  real cert by mounting it over `/etc/nginx/tls/{cert,key}.pem` if you
  ever have one (e.g. an internal CA).
- `HEALTH_INTERVAL_MS` / retention are env-configurable on
  `controller-backend`, same pattern as Walk the Nxt Floor's
  `sipHealthService`.
- Local dev without containers: `cd controller/backend && npm install &&
  npm run dev` needs `PGHOST`/`PGPORT` etc pointed at a reachable Postgres;
  note `migrate.ts`'s `MIGRATIONS_DIR` assumes the container layout —
  adjust the relative path if running straight from `src/`.

## Roadmap
Planned work, open questions and known bugs are tracked in
[GitHub issues](https://github.com/chrisnock-personal/parley/issues).

## License

MIT. See [LICENSE](LICENSE). The container images it builds pull in
third-party software under its own licences (FreeSWITCH, rtpengine,
drachtio, PostgreSQL, nginx and others).
