# Gotify for Dopame OS

Migration of [Gotify](https://github.com/gotify/server) (MIT, version
3.1.1, commit `e6361ca`, released 2026-09-15) into a Dopame OS app, for the
Star Hunter competition (0x00 Community).

Gotify is a self-hosted push-notification server: applications get a token,
send messages through a small API, and the messages show up live on the web
UI. That fits the local-app model directly — the server, its SQLite database
and the UI are all bundled into the package, and everything runs inside the
app with no external service.

Original license: MIT (see `upstream/LICENSE`).

## Install

Install the package built from this repo on Dopame OS — the CI
`package-<sha>` artifact, or build it locally with acdev 1.2.3
(`acdev check` then `acdev build`; the workflow pins 1.2.3, the stable
version the competition FAQ asks everyone to use). A local build also needs
Go 1.26.0 (the workflow installs it; it builds the server binary). Nothing
else to install or configure: the backend is bundled into the package, and
the app data directory (`data/`) is created on first run. No accounts, no
network access, no manual commands.

First login: the server creates its default admin user on first run with
username `admin` and password `admin`. Change the password in Settings
after the first login.

## What changed and why

The upstream project is kept unmodified in `upstream/` (git submodule, pinned
to tag `v3.1.1`). Every change to it is a patch in `patches/`, applied at
build time by `scripts/apply-patches.mjs` (invoked from `vite.config.ts`, so
it also runs in CI). One patch per change:

| Patch | Change | Why |
| --- | --- | --- |
| `001-manager-operable-aria-labels.patch` | `aria-label` on the icon-only controls: the header navigation buttons (menu, users, apps, clients, plugins), the navigation drawer close button, the message delete buttons, and the application row buttons (upload image, regenerate token, edit, delete). | Manager-operable bonus (+10): the manager AI reads page semantics (roles/names), not pixels. Icon-only buttons had no accessible name. |
| `002-message-search.patch` | Search box on the Messages page: filters the loaded messages by title, body or application name (case-insensitive). | New-feature bonus (+5). |
| `003-unread-badge.patch` | Unread-count badges in the navigation: messages that arrive live while a view is not open count up per application and on "All Messages"; opening a view clears its badge. Counts are per session. | New-feature bonus (+5). |
| `004-copy-message.patch` | Copy button on every message card: copies the title and body to the clipboard; the icon briefly turns into a check. | New-feature bonus (+5). |
| `005-manager-actions.patch` | Registers manager-callable action handlers (`src/managerActions.ts`, called once from `index.tsx`) and adds `MessagesStore.removeFromLoaded` so a deleted message leaves the loaded lists at once. | Manager-callable bonus (+15); see the 总管 section. |

Other migration work (in this repo, not patches):

- `vite.config.ts` — builds the upstream frontend (`upstream/ui`) with the
  React plugin and the decorator Babel preset, with **no PWA plugin** and no
  Service Worker registration: Service Workers are banned in Dopame apps.
  The entry point is the repo-root `index.html`, which loads the upstream UI
  sources and sets `window.config = {}` (the Go server normally injects its
  config here; the UI derives the server URL from the page URL itself, so it
  needs no server address). `acdev` invokes the Vite build with the project
  root, so the root config does not set `root`.
- `src/server.ts` — backend entry, a thin Bun wrapper around the bundled Go
  server binary. It picks a free localhost port, spawns `bin/gotify-server`
  with its working directory set to the app data directory (`ACDE_APP_DATA`,
  so `data/gotify.db`, `data/images` and `data/plugins` live there and
  survive restarts), waits for the Go server's `/health` endpoint, then
  serves the app port, proxying every HTTP request and the `/stream`
  WebSocket to Go (forwarding the session cookie, so the login the page
  made is the session the Go server sees). The Go server listens on
  `GOTIFY_SERVER_PORT`; the wrapper sets it to the free port it picked.
- `package.json` — one install for the whole repo: the upstream UI
  dependencies (exact versions from `upstream/ui/package.json`), hoisted to
  the root so the same install serves the web-root build and the UI build
  for the Go binary embed. The UI's `tsc` prebuild is skipped in CI (its
  test-only dependencies are not installed); the embed build runs plain
  `vite build`.
- `acde.config.jsonc` — backend `{entry: "src/server.ts", port: 3000,
  files: ["bin/gotify-server"]}`: `files` copies the Go binary into the
  package at the same relative path, so the wrapper finds it at
  `../bin/gotify-server` in both the repo and the packaged layout. The four
  manager actions are declared here.
- The upstream UI is built twice from the same patched sources: once for the
  Dopame web root (`dist/`, via the root `vite.config.ts`) and once for the
  Go binary embed (`upstream/ui/build/`, via the upstream `vite.config.ts` —
  `ui/serve.go` embeds it with `//go:embed`). The Go build must run after
  the UI build; the workflow runs them in that order.
- No `confirm()` / `alert()` / `prompt()` calls exist in the upstream UI,
  so no dialog patch was needed.

## Services

No external services are bundled or installed on site: the only service is
the app's own backend (below), which is bundled into the package and runs
inside the app.

- **Go server** (`bin/gotify-server`, built from `upstream/` in CI): the
  Gotify server — user accounts, applications, messages, the live stream —
  with its SQLite database at `data/gotify.db` under the app data directory.
  It is started by the Bun wrapper (`src/server.ts`) on first launch and
  stopped with the app. No network access beyond the app itself: the UI
  talks to it through the wrapper on the same origin, and the live stream
  is the same-origin `/stream` WebSocket.

## Core functions — how to verify

Log in as `admin` / `admin` (first run), then:

1. **管理员登录 (admin login).** Log in with the admin account. The header
   shows the admin user and the Users page is available (admin-only).
   Verify: after login the Messages page opens and the header shows the
   user menu; a wrong password is rejected with an error.
2. **新建应用拿到令牌 (create an application and get its token).** Open
   Applications, click Create Application, give it a name. Verify: the new
   application appears in the table and its token is shown in the dialog
   (the token is only shown once — copy it).
3. **用令牌调用接口发消息，页面实时出现 (send a message with the token;
   it appears on the page in real time).** With the token from step 2, call
   the API (`POST /message` with the `X-Gotify-Key: <token>` header and a
   `message` body) — or use the in-page Push Message button on the
   application. Verify: the message appears at the top of the Messages
   page without reloading (the live stream pushes it), and `GET /message`
   returns it.
4. **删除消息、删除应用 (delete a message, delete an application).** On a
   message card click the delete (trash) button; on the Applications page
   click the delete button on an application row and confirm. Verify: the
   message disappears from the list (and `GET /message` no longer returns
   it); the application disappears from the table (its messages go with
   it).

## New features

- **Message search** — a search box on the Messages page filters the
  loaded messages by title, body or application name as you type. Only
  messages already loaded in the current view are searched; scroll down
  to load more.
- **Unread-count badges** — the navigation shows a badge on each
  application and on "All Messages" counting messages that arrived live
  while that view was not open. Opening a view clears its badge. Counts
  are per session (they reset when the app restarts).
- **Copy message** — every message card has a copy button that copies the
  title and body to the clipboard; the icon briefly turns into a check.

## 总管 (manager)

### 能操作 (operable)

The main interactive controls carry accessible names (patch 001), so the
manager can operate the app by role/name:

- Header: menu, users (admin), apps, clients, plugins, user menu, logout.
- Messages page: search box, Push Message, Refresh, Delete All, and each
  message's copy and delete buttons.
- Applications page: Create Application, and per row upload image,
  regenerate token, edit, delete.
- Login page: username and password fields (labelled) and the Login button.

### 能调用 (callable)

Four actions are declared in `acde.config.jsonc` and handled in
`upstream/ui/src/managerActions.ts` (registered once at startup via a
dynamic `acde:actions` import, which exists on acdev 1.2.3):

| Action | Input | Output | What it does |
| --- | --- | --- | --- |
| `create_application` | `name` (required), `description`, `defaultPriority` | `id`, `name`, `token` | Creates the application and returns its token. |
| `send_message` | `token` (required), `message` (required), `title`, `priority` | `id` | Sends a message with the application token; it appears on the page live. |
| `delete_message` | `id` (required) | `id` | Deletes one message (and drops it from the loaded lists at once). |
| `delete_application` | `id` (required) | `id` | Deletes an application and its messages. |

## Known issues

- The Go server binary is dynamically linked against glibc (CGO sqlite).
  It runs on the Dopame OS (Linux x86_64) environment the competition
  uses; it would not run on a system without glibc.
- The wrapper spawns the Go binary and proxies HTTP and the `/stream`
  WebSocket to it. The spawn/proxy path is verified at the Bun level and
  through the wrapper at API level (see below), but the packaged app has
  not yet been run in a real desktop session; that run is still pending.
- The default admin password is `admin` / `admin` (Gotify's own default).
  Change it in Settings after the first login; the server only creates the
  default user when the data directory is empty, so a changed password is
  kept across restarts.
- The unread badges count live arrivals only, per session; messages loaded
  from history do not count, and the counts reset when the app restarts.
- The message search covers only messages already loaded in the current
  view; scroll down to load more before searching older messages.

## AI tools used

Built with Muse (Meta's personal AI agent): the migration, the patches and
the backend wrapper were written with it, and the backend was verified
against the live API by hand (see below). The upstream Gotify code is
unchanged apart from the patches listed above.

## Verification (local, acdev 1.2.3)

- `acdev check --platform linux` and `acdev build` pass; the built
  manifest keeps the backend entry (`src/server.ts`, port 3000) and all
  four actions; the web side is a real bundle (not a skeleton).
- The four core items were verified at API level through the wrapper
  (Bun wrapper + Go binary, fresh data dir): admin login succeeds;
  creating an application returns a token; posting a message with the
  token returns 200 and `GET /message` returns it; deleting the message
  leaves 0 messages; deleting the application leaves no applications.
  The live stream was verified too: a message posted with a token arrived
  on the `/stream` WebSocket through the wrapper.
