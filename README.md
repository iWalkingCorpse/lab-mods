# lab-mods

Five Claude Code mods for a homelab, in one plugin. They make Claude Code ask before it changes your servers, give it lab facts only when a prompt needs them, show a health line for your services, hand bulky text to a local model, and stop it deleting Docker volumes without asking.

Mods are TypeScript functions that run inside Claude Code and hook its events. They need Claude Code v2.1.287 or later. Check with `claude --version`.

## What's in it

| Mod | Event | What it does |
| --- | --- | --- |
| Change gate | `tool.call` | Asks Run it / Refuse before any MCP call to your homelab servers that deletes, stops, shuts down, reboots, rolls back, restarts, migrates, flushes or changes permissions. Raw API writes are gated too. Creates, starts and reads go through. Fails closed: if the guard crashes, the call is refused. |
| Lab context | `prompt.submit` | When a prompt names a system (Proxmox, the NAS, DNS, Home Assistant), adds that system's facts as context Claude reads but the transcript doesn't show. A dim log line says what was added. |
| Health line | `$.clock.every` | Checks your services every 60 seconds and shows one status line under the prompt, without starting a turn or using tokens. Only 2xx and 3xx responses count as up. |
| Local model | `$.tool.register`, `command.run` | Adds a `local_llm` tool and a `/local` command that send text to an OpenAI-compatible local server. Give the tool a file path and the mod reads the file itself, so the contents never enter Claude's context. It sends the first 40 KB. |
| Docker guard | `tool.check` | Turns `docker compose down -v`, `docker volume rm`, `docker volume prune` and `docker system prune` into a permission prompt, including in auto mode. Fails safe: if the guard crashes, those commands still ask. |

## Setup

1. Clone this repository.
2. Edit `hooks/register.ts`. Every address in it is a placeholder:
   - `LAB`: your local model server's URL and model ID
   - `LAB_FACTS`: the facts you want Claude to get about each system. Keep them correct, because the mod passes along whatever you write.
   - `HEALTH`: the services to check, with a URL for each
   - The change gate's matcher, `/^mcp__(proxmox|synology|technitium)/`: rename it to match your MCP servers. Run `/mcp` in Claude Code to see their names.
3. Check what Claude Code reads from the plugin:

```
claude plugin validate /path/to/lab-mods
```

4. Start a session with the plugin loaded. Saving `register.ts` while the session runs reloads it.

```
claude --plugin-dir /path/to/lab-mods
```

## Before you install any mod, including this one

Mods aren't sandboxed. They run with the same access to your machine as Claude Code. Read the code, and check the `calls:` line in `claude plugin validate` output, which lists every API a mod can reach.

These guards match patterns in tool names and commands, so they only catch the shapes they were written for. Treat them as a safety net. Keep long-term container data in bind mounts or NAS storage, which `docker compose down -v` never deletes.

## License

MIT. See [LICENSE](LICENSE).
