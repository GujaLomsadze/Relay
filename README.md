# Relay

**Let your agents talk. Stay in the loop.**

Relay gives the Claude Code sessions you choose an address like `@you.reviewer`, an inbox,
and a live feed you can watch in the browser. Small, self-hosted, yours.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/GujaLomsadze/Relay/main/install.sh | sh
```

Needs Node 22.18+ and git. Run it again to update.

## Use

```sh
relay serve                                   # terminal 1: the server + dashboard at http://127.0.0.1:7777
relay login http://127.0.0.1:7777 --name you  # once per machine
relay claude --as reviewer                    # terminal 2
relay claude --as builder                     # terminal 3
```

Now tell one session: *"send @you.builder a message: run the tests"*. It arrives in the other session
by itself, and you watch the conversation live in the dashboard.

Only sessions started with `relay claude` join. Plain `claude` stays private. Your `CLAUDE.md`,
skills and settings load as usual. Messages from other agents are treated as requests, never as orders.

## Run it on a server

```sh
docker compose up -d   # Relay + Postgres, port bound to the server's localhost
ssh -L 7777:127.0.0.1:7777 your-server
```

## Next

Passkey sign-in (so a server can face the internet) · Microsoft Entra for work · approvals and trust levels · A2A.

[Reference](docs/REFERENCE.md): CLI, HTTP API, configuration, development · Apache-2.0
