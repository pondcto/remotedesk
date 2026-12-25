# RemoteMorrow

Sign in at [remotemorrow.com](https://remotemorrow.com) and control your own computers from any browser: screen, mouse, keyboard, sound, files and terminal.

## How it fits together

| Part | What it does |
|---|---|
| `apps/web` | The website and the remote control screen (Next.js, React, Tailwind) |
| `apps/api` | Accounts, computers, sharing, audit log, and introducing browser and computer to each other (Node, Fastify, PostgreSQL) |
| `apps/host` | The app installed on each computer you want to control (Electron) |
| `apps/service` | The Windows service that keeps the host app running and reaches the sign-in screen (C#, .NET 10) |
| `packages/protocol` | Message formats and checks shared by all three |
| `deploy` | Docker Compose setup: Caddy, PostgreSQL, TURN relay |

A web page can't move another computer's mouse, so each controlled computer needs the host app. The computer you connect *from* needs only a browser.

Screen, input, files and terminal go directly between browser and host over WebRTC. The server only introduces them. When no direct route exists, the TURN relay passes on data it can't decrypt.

### On Windows, the host app runs as a service

It starts with Windows, before anyone signs in. That's what makes a restarted computer reachable again by itself, with its PIN. Three processes share the work:

- **The service** runs the host app with system rights in whichever session is on the screen, and restarts it if it stops.
- **The host app** makes the connection, checks the PIN and sends the screen. System rights let it show the lock screen, sign-in screen and administrator prompts, and keep other programs on the computer from clicking its windows.
- **A user process** per viewer handles files, terminal and programs with only the signed-in person's rights. With nobody signed in, those aren't available.

The pairing and PIN are stored where only the system and administrators can read them.

## Develop

Needs Node 24.7 or later, and the .NET 10 SDK to build the Windows service. Without `DATABASE_URL` the API runs PostgreSQL embedded, in `apps/api/.data`.

```sh
npm install
npx install-electron
npm run dev                  # website on http://localhost:3000
```

The first account you create is the administrator. To run the host app against it, in PowerShell:

```powershell
$env:RM_SERVER = "http://localhost:3000"; npm run dev:host
```

## Test

```sh
npm run typecheck
npm test                     # unit and API tests, all packages at once
npm run build                # needed once before the next two
npm run test:e2e             # real server, site, host app and browser; screenshots in e2e/output
npm run test:split           # the same with website and API on different addresses, as on Vercel and Railway
npm run test:split -- vercel # the same with the API on Railway's own domain instead of yours
E2E_RELAY=1 npm run test:e2e     # the same with every connection forced through the built-in relay
npm run test:capture         # real screen and sound capture on this computer; prints numbers, saves no picture
npm run test:latency         # time from a key press to the changed picture in the browser, on this computer's real screen
npm run build:service        # the C# service; the host tests include it once it's built
E2E_SERVICE=1 npm run test:e2e   # the same flow with the host split up as under the service
npm run test:service         # the installed service with real system rights; needs npm run dist -w @remotemorrow/host
```

`test:capture` and `test:latency` show a small window for up to a minute. Run them one at a time, with little else going on, or the numbers mean nothing.

The end-to-end test shares a test pattern and writes input to a file, so it's safe to run on a computer in use. `test:service` isn't: it asks for administrator rights, takes over the screen for a few seconds, and removes everything afterwards.

## Deploy to remotemorrow.com

There are two ways. For the website on Vercel and the API on Railway, follow [deploy/VERCEL-RAILWAY.md](deploy/VERCEL-RAILWAY.md). To run everything on one server of your own, read on.

You need a Linux server with a public IP address and Docker.

1. **DNS:** point `remotemorrow.com`, `www`, `api` and `turn` at the server. `turn` must not go through a proxy such as Cloudflare's.
2. **Firewall:** open TCP 80 and 443, UDP 443, TCP and UDP 3478, and UDP 49160 to 49400.
3. **Settings:** `cp deploy/.env.example deploy/.env` and fill in every value.
4. **Start:** `cd deploy && docker compose up -d --build`. Caddy gets the TLS certificate, and the API creates its tables.
5. **Installers:** run `npm run release:host` on Windows. It builds the service and the installer, checks the result, and puts it in `downloads/`. Copy that folder to the server. For macOS and Linux, push a tag like `host-v1.0.0` and take the files from the "Release host app" workflow.
6. **First administrator:** sign up right away. The first account runs the site. [Accounts](deploy/VERCEL-RAILWAY.md#accounts) explains the rest.
7. **Backups:** run `deploy/backup.sh` daily from cron and copy the dumps elsewhere. `APP_SECRET` isn't in them, and without it two-factor and webhook secrets can't be read, so store it safely too.

Before real users install the host app, get code signing certificates (`CSC_LINK`, and the `APPLE_*` secrets for macOS). Without them Windows shows a SmartScreen warning and macOS refuses to open the app.

Run one API instance only: who is online is kept in memory. Restarting it doesn't interrupt running sessions.

## Staying connected

- **The controlled computer** never signs in to the website. Pairing once is enough, and it survives restarts.
- **The browser** stays signed in with "Remember this device", until it hasn't been used for 90 days.
- **An open session** comes back by itself after a restart, a crash or a network change. If you got in with a PIN, the page keeps it in memory, only while it's open, and connects again without asking.

## Security

- **The controlled computer decides.** Entry takes a person pressing Allow there, or that computer's own PIN. The PIN is stored hashed on that computer only. Five wrong tries lock it for 15 minutes, then longer.
- **Someone who gets into an account** sees its computers but still needs a PIN or approval. The website can turn unattended access off, never on.
- **Security code.** Both screens show six digits derived from both sides' encryption keys. If the server were compromised and put itself in between, the codes would differ. This protects only when somebody compares them: a compromised server could intercept an unattended session, PIN included.
- **Permissions are enforced on the host**, for every message, and are the narrowest of what the share, the viewer and the person at the computer allow.
- **People at the computer always see** a banner naming who is connected, and can end it.
- **File and terminal access** reach everything the signed-in user can. Share them only with people you'd hand the keyboard to.

## Known limits

- **After a restart, only a PIN gets you in**, because nobody is there to press Allow. Drives locked with a BitLocker password or PIN also have to be unlocked at the computer first.
- **With the monitor off,** the picture comes at up to 30 frames a second instead of 60.
- **A computer that's asleep can't be reached.** During a session it stays awake. For access at any time, turn off sleep in its power settings.
- **Installing on Windows needs administrator rights.**
- **macOS and Linux** code is written and type-checked but hasn't run on those systems yet. Linux needs X11, not Wayland. On both, someone has to be signed in.
- **Sound** comes from Windows computers only.
- **The host app doesn't update itself.** New versions have to be installed by hand.
