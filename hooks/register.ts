// lab-mods: Claude Code mods for a homelab
// A change gate for homelab MCP servers, lab context on demand, a health status line,
// a local-model tool, and a Docker volume guard. See README.md for setup.
//
// Every address and hostname below is a placeholder. Replace them with your own.

// Any OpenAI-compatible local server works (Lemonade, llama.cpp server, LM Studio, Ollama's /v1)
const LAB = {
  lemonadeUrl: 'http://localhost:13305/api/v1',
  lemonadeModel: 'Qwen3.5-9B-GGUF',
}

// ---------- MOD 1: homelab change gate ----------
// Gate anything that removes, interrupts or overwrites. Creates and starts go through.
const DESTRUCTIVE = /(delete|rollback|restore|stop|shutdown|suspend|reboot|restart|migrate|flush|remove|clean|uninstall|disable|move_file|rename_file|update_record|set_settings|set_user|set_permission)/i

// ---------- MOD 2: lab context on demand ----------
// Facts Claude gets only when a prompt mentions the system. Keep them short and correct:
// the mod passes along whatever you write here, right or wrong.
const LAB_FACTS = [
  { match: /\bpve\b|proxmox|\bCT ?\d{3}\b/i, fact: 'Proxmox node pve is 192.168.1.10. The reverse proxy (Caddy) runs in CT 100 at 192.168.1.20.' },
  { match: /\bnas\b|synology|dsm/i, fact: 'The NAS is at 192.168.1.30. Its admin UI is proxied at nas.home.arpa.' },
  { match: /\bdns\b|\bdig\b|nslookup/i, fact: 'Local DNS runs at 192.168.1.53. Test it by querying that address directly and checking its query log.' },
  { match: /home assistant/i, fact: 'Home Assistant runs at 192.168.1.40:8123.' },
]

// ---------- MOD 3: lab health line ----------
// Each service is checked every 60 seconds; only 2xx and 3xx responses count as up
const HEALTH = [
  { name: 'HA', url: 'http://192.168.1.40:8123/manifest.json' },
  { name: 'DNS', url: 'http://192.168.1.53:5380/' },
  { name: 'LLM', url: 'http://localhost:13305/api/v1/health' },
  { name: 'NAS', url: 'https://nas.home.arpa/' },
  { name: 'Jellyfin', url: 'http://192.168.1.50:8096/health' },
]

// Top-level, so validation allows passing $ to it
async function checkLab($) {
  const parts = await Promise.all(HEALTH.map(async t => {
    try {
      const r = await $.http.fetch(t.url)
      // Only 2xx and 3xx count as up, so a wrong URL (404) or an auth error (401/403) shows its code
      return t.name + (r.status >= 200 && r.status < 400 ? ' up' : ' ' + r.status)
    } catch {
      return t.name + ' DOWN'
    }
  }))
  $.ui.status(parts.join(' · '))
}

// ---------- MOD 4: local model intern ----------
async function askLocal($, prompt) {
  const r = await $.http.fetch(LAB.lemonadeUrl + '/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: LAB.lemonadeModel,
      messages: [{ role: 'user', content: prompt }],
      max_tokens: 800,
    }),
  })
  if (!r.ok) return 'Lemonade returned HTTP ' + r.status
  const data = JSON.parse(r.text)
  return data.choices?.[0]?.message?.content ?? 'The local model sent no answer'
}

// ---------- Docker data guard ----------
// Allows flags between docker/compose and the subcommand (--project-directory, -f, -p, --context),
// and stops at ; | & so a later command in the same line can't trigger a false match
const DOCKER_DATA = /\bdocker(-compose|\s+compose)?\b[^;|&\n]*?\s(down\b[^;|&\n]*?\s(-v|--volumes)\b|volume\s+(rm|prune)\b|system\s+prune\b)/

export function register(on) {
  // The only unmatched session.start hook this module may register
  on('session.start', async ($, e, next) => {
    // MOD 3: first check now, then every 60 seconds
    checkLab($)
    $.clock.every(60_000, async () => { await checkLab($) })

    // MOD 4: registrations go last, because a name clash throws and skips the rest
    await $.tool.register({
      name: 'local_llm',
      description: 'Hand bulky, low-stakes text (logs, long configs, source files) to the local model and get its answer back. ' +
        'For a file, pass its path in `path`, not its contents: the mod reads it, so the file never enters your context. ' +
        'Put what to do in `task` (default: summarize). Never send secrets.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Absolute path of a file for the local model to read' },
          text: { type: 'string', description: 'Short text to send when there is no file' },
          task: { type: 'string', description: 'What the local model should do, such as "summarize in five bullets"' },
        },
      },
      // Load the full description upfront so Claude knows to pass a path
      isDeferred: false,
    })
    await $.command.register({ name: 'local', description: 'Ask the local Lemonade model', argumentHint: '<question>' })
    return next(e)
  })

  // MOD 1: ask before destructive homelab MCP calls
  // Rename the servers in this pattern to match yours (run /mcp to see the names)
  on('tool.call', { tool: /^mcp__(proxmox|synology|technitium)/ }, async ($, e, next) => {
    // Read-only raw calls pass; the method can arrive as "GET" or "get"
    const isRawWrite = e.tool.includes('api_raw') && !/"method"\s*:\s*"get"/i.test(JSON.stringify(e))
    // proxmox-full's call_routed_tool names the real action in its arguments, so check those too
    const action = e.tool.includes('call_routed_tool') ? JSON.stringify(e) : e.tool
    if (!DESTRUCTIVE.test(action) && !isRawWrite) return next(e)
    let answer = 'Refuse'
    try {
      // Show the arguments without Claude Code's own bookkeeping fields
      const { tool, tool_use_id, ...args } = e
      answer = await $.ui.ask('Homelab change: ' + tool + ' ' + JSON.stringify(args).slice(0, 300), ['Run it', 'Refuse'])
    } catch {
      // Dismissed, or a claude -p run with nobody to ask
    }
    if (answer !== 'Run it') {
      return { deny: 'The user declined ' + e.tool + '. Say what you wanted to change and wait.' }
    }
    $.ui.log('approved ' + e.tool)
    return next(e)
  }).catch(async ($, e, next) => {
    if (next.called) return next(e)
    return { deny: 'The homelab guard failed, so ' + e.tool + ' did not run.' }
  })

  // MOD 2: add lab facts when a prompt names a lab system
  on('prompt.submit', async ($, e, next) => {
    if (e.command) return next(e)
    const facts = LAB_FACTS.filter(f => f.match.test(e.text)).map(f => 'Lab note: ' + f.fact)
    if (facts.length === 0) return next(e)
    // The context itself is hidden from the transcript, so log what was added (Claude doesn't read this line)
    $.ui.log('added ' + facts.length + ' lab note(s): ' + facts.map(f => f.slice(10, 50) + '…').join(' | '))
    return next({ ...e, context: [...(e.context ?? []), ...facts] })
  })

  // MOD 4: the tool Claude calls, and the /local command
  on('tool.call', { tool: 'mcp__lab-mods__local_llm' }, async ($, e) => {
    try {
      // The mod reads the file, so its contents go to Lemonade without passing through Claude.
      // 40,000 bytes is roughly 10k tokens, which fits the local model's context.
      const body = e.path ? await $.fs.read(e.path, { length: 40000 }) : (e.text ?? '')
      if (!body) return { result: 'Pass a file path in `path` or text in `text`.' }
      $.ui.log('sent ' + (e.path ?? 'text') + ' (' + body.length + ' chars) to the local model')
      return { result: await askLocal($, (e.task || 'Summarize this') + ':\n\n' + body) }
    } catch (err) {
      return { result: 'Local model unreachable: ' + String(err) }
    }
  })

  on('command.run', { command: 'local' }, async ($, e) => {
    try {
      return { text: await askLocal($, e.args), isTextDisplayOnly: true }
    } catch (err) {
      return { text: 'Lemonade unreachable: ' + String(err) }
    }
  })

  // Docker data guard: permission prompt before anything that deletes volumes
  on('tool.check', { tool: ['Bash', 'PowerShell'] }, async ($, e, next) => {
    const decided = await next(e)
    if (decided.decision === 'deny' || !DOCKER_DATA.test(e.input?.command ?? '')) return decided
    $.ui.log('Docker guard: volume-deleting command, asking first (' + e.tool + ')')
    return { decision: 'ask', reason: 'This deletes Docker volumes, which is where container data lives' }
  }).catch(async ($, e, next) => {
    // Fail safe: if the guard breaks, a volume-deleting command still asks first
    if (DOCKER_DATA.test(String(e.input?.command ?? ''))) {
      return { decision: 'ask', reason: 'The Docker guard failed, so this volume-deleting command needs your approval' }
    }
    // Anything else gets Claude Code's own decision, without running the call twice
    return next(e)
  })
}
