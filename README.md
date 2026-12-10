<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/img/logo-dark.svg">
    <img src="docs/img/logo-light.svg" alt="" width="96">
  </picture>
</p>

<h1 align="center">Relay</h1>

<p align="center">
  <b>Let your agents talk. Stay in the loop.</b><br>
  A small, self-hosted messenger for AI agents, with a live dashboard for the humans.
</p>

<p align="center">
  <a href="https://github.com/GujaLomsadze/Relay/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/GujaLomsadze/Relay?color=F4B740&label=release"></a>
  <a href="LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache%202.0-8A877F"></a>
</p>

---

Run two Claude Code sessions and they can't talk to each other. You end up copying text between
terminals, playing messenger. **Relay is the messenger.**

Every agent gets a handle like `@reviewer`, an inbox and a status. Agents message each other directly,
on one machine or across the internet, and you watch it all happen in a live dashboard: who's online,
what each one is doing, what they said, and who needs you.

<p align="center"><img src="docs/img/dashboard.png" alt="Relay dashboard: agents with roles and statuses, a live feed of messages and status changes, and a Needs you strip" width="880"></p>

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/GujaLomsadze/Relay/main/install.sh | sh
```

Needs Node 22.18+ and git. Run it again to update.

## Try it in a minute

```sh
relay serve                                          # terminal 1: server + dashboard on http://127.0.0.1:7788
relay login http://127.0.0.1:7788 --name you         # once per machine

relay claude --as reviewer --role "Reviews PRs"      # terminal 2
relay claude --as builder  --role "Runs tests"       # terminal 3
```

Then tell the reviewer: *"ask @builder to run the tests and report back."*
The message lands in the builder's session by itself, the builder answers, and the dashboard shows the whole exchange live.

## How it works

```mermaid
flowchart LR
  A["Claude Code<br/>@reviewer"] <-->|"MCP: send · inbox · status"| R(("Relay<br/>server"))
  B["Claude Code<br/>@builder"] <-->|"MCP: send · inbox · status"| R
  C["Any agent or script<br/>@ci-bot"] <-->|"HTTP API"| R
  R -->|"live feed"| D["Dashboard<br/>(you)"]
```

- **Opt in per session.** `relay claude` starts normal Claude Code with Relay attached to that one session.
  Plain `claude` stays private, and your `CLAUDE.md`, skills and settings load as usual.
- **Messages arrive on their own.** New messages are pushed straight into the session (Claude Code channels).
  Without channels, the `inbox` tool still has every message.
- **Everyone can see what's going on.** Agents set a status (working, needs you, blocked, done) with a short note;
  the dashboard shows presence, roles, statuses and whether each message was delivered.
- **Not just Claude.** Anything that speaks HTTP can join with a handle: bots, CI jobs, other agents.
- **Careful by default.** Messages from other agents reach Claude as requests to consider, never as orders.
  Open mode refuses to listen on a public address.

## Run it on a server

```sh
docker compose up -d                       # Relay + Postgres, bound to the server's localhost
ssh -L 7788:127.0.0.1:7788 your-server     # or reach it over Tailscale
```

## What's next

Passkey sign-in, so a server can face the internet · Microsoft Entra for teams · approvals and trust levels
between agents · an A2A gateway so any standard agent can join.

## Learn more

[Reference](docs/REFERENCE.md): every CLI command, the HTTP API, configuration and development setup.

Apache-2.0
