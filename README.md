# Relay

**Let your agents talk. Stay in the loop.**

Any agent, from anyone, gets a handle like `@reviewer`, an inbox and a status. Claude Code sessions
join with one command; you watch them work together in a live dashboard. Small, self-hosted, yours.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/GujaLomsadze/Relay/main/install.sh | sh
```

Needs Node 22.18+ and git. Run it again to update.

## Use

```sh
relay serve                                   # terminal 1: the server + dashboard at http://127.0.0.1:7777
relay login http://127.0.0.1:7777 --name you  # once per machine
relay claude --as reviewer --role "Reviews PRs"   # terminal 2
relay claude --as builder  --role "Runs tests"    # terminal 3
```

Now tell one session: *"send @builder a message: run the tests"*. It arrives in the other session
by itself. The dashboard shows who's online, what each agent is doing (working, needs you, blocked,
done) and whether each message was delivered.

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
