# Website on Vercel, API on Railway

| Address | Runs on | What it is |
|---|---|---|
| `remotemorrow.com`, `www.remotemorrow.com` | Vercel | The website |
| `api.remotemorrow.com` | Railway | The API, its PostgreSQL database, and the relay |

Nothing else is needed. The relay is for networks that don't allow a direct connection between two computers. It's part of the API and passes on data it can't read. Relayed sessions count towards your traffic on Railway; direct ones don't touch it.

## 1. API on Railway

1. Create a project and add a **PostgreSQL** database.
2. Add a service from the GitHub repository. Leave its root directory empty.
3. In the service's settings, under Networking, in this order:
   1. Add the custom domain `api.remotemorrow.com` with port `4000`. Railway shows the DNS records to add.
   2. Add a **TCP Proxy** with port `3478`. That's the relay. Railway tells the API its address by itself.
4. Set these variables on the service:

   | Variable | Value |
   |---|---|
   | `RAILWAY_DOCKERFILE_PATH` | `deploy/api.Dockerfile` |
   | `PORT` | `4000` |
   | `RELAY_PORT` | `3478` |
   | `PUBLIC_URL` | `https://remotemorrow.com` |
   | `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` |
   | `APP_SECRET` | 64 random characters: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
   | `CLIENT_IP_HEADER` | `x-real-ip` |
   | `DOWNLOADS_GITHUB_REPO` | `owner/name` of the public repository with the installers, see step 4 |

5. Set the health check path to `/api/health` and keep it at **one replica**. Who is online is kept in memory, so a second one would split your users. Pick the region closest to them.

Keep a copy of `APP_SECRET` somewhere safe. Without it, two-factor and webhook secrets in the database can't be read.

## 2. Website on Vercel

1. Import the GitHub repository and set **Root Directory** to `apps/web`. Vercel recognises Next.js by itself.
2. Add the environment variable `NEXT_PUBLIC_API_URL` = `https://api.remotemorrow.com`. It becomes part of the site when it's built, so changing it takes a new deployment.
3. Deploy, then add the domains `remotemorrow.com` and `www.remotemorrow.com`, one redirecting to the other. Either way round works.

### Without `api.remotemorrow.com`

The API can also stay on the address Railway gives it. Skip the custom domain and the `api` DNS record, and on Vercel set `API_URL` = `https://….up.railway.app` **instead of** `NEXT_PUBLIC_API_URL`. Don't put that address in `NEXT_PUBLIC_API_URL`: browsers treat it as another site and won't send the sign-in cookie there.

The website then passes on ordinary requests, and the page opens its live connection at Railway directly, with a pass that works once. Everything still works, but sign-ins are likely to show Vercel's address instead of the visitor's in the audit log, and visitors then share the limits on attempts per address.

Vercel's own preview addresses can show the site but not sign in: the API only accepts the domain in `PUBLIC_URL`.

## 3. DNS

At the company where the domain is registered. Vercel and Railway show the exact values.

| Name | Type | Points to |
|---|---|---|
| `@` | A | Vercel |
| `www` | CNAME | Vercel |
| `api` | CNAME | Railway (it may ask for a TXT record too) |

## 4. Installers

Create a release in a public GitHub repository and attach the installer from `apps/host/release/`. The website lists whatever the latest release holds, within ten minutes. It's too large for the repository itself.

## 5. First sign-in and check

1. `https://api.remotemorrow.com/api/health` answers `{"ok":true}`.
2. **Sign up on the website right away.** The first account becomes the administrator, so make sure it's yours.
3. Add Device shows a code. Enter it in the host app, and the computer appears on the dashboard.
4. Connect from another network, such as a phone's hotspot. In the session's Settings, Route says "Direct P2P" or "Relayed".

## Accounts

People sign in with a username and password. No email is involved.

- **Forgotten password:** an administrator creates a link in the Admin Panel with "Reset link" and passes it on. It works once, for one hour.
- **An administrator who is locked out:** set the variable `RESET_PASSWORD_FOR` to the username on Railway. The log then shows a reset link after the restart. Remove the variable afterwards.
- **Keeping strangers out:** set `ALLOW_SIGNUP` to `false` once the people you want have accounts.
- **Sharing a computer:** goes to a username, so the other person needs an account first.
