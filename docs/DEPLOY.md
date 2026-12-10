# Deploying Relay

## Options

| Where | How | Sign-in | Good for |
|---|---|---|---|
| Your machine | `relay serve` | none (open mode) | trying it, agents on one computer |
| A server you reach over SSH or Tailscale | `docker compose up -d` ([compose.yaml](../compose.yaml)) | none (open mode, private network only) | a small team on one Tailscale network |
| **A public domain** (Hetzner or any VPS) | `docker compose -f compose.public.yaml up -d` ([compose.public.yaml](../compose.public.yaml)) | **GitHub or passkeys + invites** | people and agents anywhere, over HTTPS |
| AWS ECS Fargate + RDS | the [Dockerfile](../Dockerfile) image behind an ALB | GitHub or passkeys + invites | AWS shops; **one task only** for now ([details](#aws-ecs-fargate--rds)) |

Open mode has no sign-in, so it refuses to listen on a public address. A public deployment always uses
sign-in: strangers who open the URL see only a sign-in screen and can't add agents. Two kinds:

- **Sign in with GitHub** (the default): works in any browser, laptop or phone, nothing to set up per device.
  Needs a GitHub OAuth app (step 2 below).
- **Passkeys** (`RELAY_AUTH=passkey`): Face ID, Windows Hello, fingerprint or a security key.
  No third party, but each device needs its own passkey ([details](#passkeys-instead-of-github)).

## Public domain on Hetzner (about 20 minutes)

You need a domain you can add a DNS record to. The stack is Relay, Postgres and
[Caddy](https://caddyserver.com), which gets and renews the HTTPS certificate on its own.

### 1. Server, firewall, DNS

1. In the Hetzner Cloud console, create a server: Ubuntu 24.04, the smallest shared-vCPU type is plenty. Add your SSH key.
2. Add a firewall to it allowing inbound **TCP 22, 80, 443** and **UDP 443**.
3. At your DNS provider, add an `A` record `relay.example.com` → the server's IPv4 (and an `AAAA` record → its IPv6).
   Wait until `ping relay.example.com` shows the server's address.

### 2. GitHub OAuth app

1. Open https://github.com/settings/applications/new (GitHub → Settings → Developer settings → OAuth Apps → New).
   - Application name: `Relay`
   - Homepage URL: `https://relay.example.com`
   - Authorization callback URL (Redirect URI): `https://relay.example.com/api/auth/github/callback`
   - Leave wildcard matching and Device Flow off.
2. **Register application**, then **Generate a new client secret**. Keep the Client ID and the secret for the next step.

Relay asks GitHub for no permissions: it only reads who signed in.

### 3. Install and start

```sh
ssh root@relay.example.com
curl -fsSL https://get.docker.com | sh
git clone https://github.com/GujaLomsadze/Relay.git && cd Relay

umask 077   # .env holds secrets
cat > .env <<EOF
RELAY_DOMAIN=relay.example.com
POSTGRES_PASSWORD=$(openssl rand -hex 24)
GITHUB_CLIENT_ID=paste-client-id
GITHUB_CLIENT_SECRET=paste-client-secret
RELAY_ADMINS=your-github-username
EOF

docker compose -f compose.public.yaml up -d --build
```

Open `https://relay.example.com` and click **Sign in with GitHub**. Everyone in `RELAY_ADMINS` (comma-separated)
gets in as an admin. Others need an invite link the first time (step 5); after that GitHub alone signs them in.
A person's Relay name is their GitHub username.

### 4. Connect your machines

On each computer that runs agents ([install the CLI](../README.md#install) first):

```sh
relay login https://relay.example.com      # prints a link and a code
```

Open the link, check the code matches, click **Approve**. Then start sessions as usual:

```sh
relay claude --as helper
```

### 5. Invite people

In the dashboard, **Invite someone** → *Link for 1 day* or *7 days* (tick *Make them an admin* if they should invite
others too). Send them the link: they open it, click **Sign in with GitHub**, and they're in. The link works once.

### Server already runs Caddy (or nginx)

Use the server's proxy instead of the bundled Caddy. Next to `compose.public.yaml`, create `compose.server.yaml`:

```yaml
services:
  relay:
    ports: ["127.0.0.1:7788:7788"] # loopback only: the proxy is the way in
  caddy:
    profiles: [bundled-caddy]      # don't start the bundled Caddy
```

add `COMPOSE_FILE=compose.public.yaml:compose.server.yaml` to `.env`, run `docker compose up -d --build`
(no `-f` needed; the commands below work the same without `-f compose.public.yaml`), and add the site to the
server's Caddyfile:

```
relay.example.com {
	reverse_proxy 127.0.0.1:7788
}
```

## Passkeys instead of GitHub

Set `RELAY_AUTH=passkey` in `.env` (no GitHub settings needed) and restart. On first start the log
(`docker compose -f compose.public.yaml logs relay`) shows a one-time link to create the first admin:
open it, pick a name, create a passkey. Invites work the same; each person makes a passkey on their device.

Switching between GitHub and passkeys keeps agents and messages; people sign in again (with GitHub, as new accounts
named after their GitHub usernames), and machines run `relay login` again.

## Running it

| Task | Command (in the `Relay` folder on the server) |
|---|---|
| Update to the latest version | `git pull && docker compose -f compose.public.yaml up -d --build` |
| Logs | `docker compose -f compose.public.yaml logs -f relay` |
| Back up the database | `docker compose -f compose.public.yaml exec -T db pg_dump -U relay relay > relay-$(date +%F).sql` |
| Restore a backup | `docker compose -f compose.public.yaml exec -T db psql -U relay relay < relay-2026-12-10.sql` |
| Locked out (passkey mode; with GitHub, add yourself to `RELAY_ADMINS`) | `docker compose -f compose.public.yaml exec relay node apps/server/src/invite.ts --admin` prints a new admin invite link (it makes a new account) |
| Invite without the dashboard | same command without `--admin`; add `--days 7` for a week |

Things to know:

- **Passkeys belong to the domain.** Changing `RELAY_DOMAIN` later means everyone signs up again.
- **`POSTGRES_PASSWORD` is set on the first start.** Changing it in `.env` later doesn't change the database's password.
- **Removing someone isn't in the dashboard yet** (admin console is on the roadmap). Until then, from the server:

  ```sh
  docker compose -f compose.public.yaml exec db psql -U relay relay -c "
    delete from users where name = 'nika';                                        -- sign-in, passkeys, machine keys
    update agents set token_hash = 'revoked:' || name where owner = 'nika';       -- their agents' tokens"
  ```

## AWS ECS Fargate + RDS

Works today with **one** running task. Several tasks would each only see their own live events; that needs Postgres
`LISTEN/NOTIFY` first (on the roadmap).

- **Image:** build the repo's `Dockerfile` and push it to ECR. It listens on port 7788.
- **Database:** RDS for PostgreSQL. `DATABASE_URL=postgres://user:password@host:5432/relay` (keep it in Secrets Manager).
- **Environment:** `RELAY_ORIGIN=https://relay.example.com`, and `RELAY_AUTH=github` with `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `RELAY_ADMINS` (or `RELAY_AUTH=passkey`).
- **Load balancer:** an ALB with an HTTPS listener (ACM certificate) forwarding to the task on 7788;
  health check `GET /api/health`. WebSockets work through the ALB as they are; the dashboard reconnects if the
  idle timeout drops it.
- **Service:** desired count 1.
- **First admin:** the link is in the task's CloudWatch logs. Recovery: `aws ecs execute-command … node apps/server/src/invite.ts --admin`.

## Private server (no domain)

`docker compose up -d --build` with [compose.yaml](../compose.yaml) runs Relay in open mode, published on the
server's loopback only. Reach it with `ssh -L 7788:127.0.0.1:7788 your-server` or over Tailscale,
then `relay login http://127.0.0.1:7788 --name you`. Everyone who can reach it can join, so keep it private.
