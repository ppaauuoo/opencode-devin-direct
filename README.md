# opencode-devin-direct

An OpenCode plugin that exposes **Devin/Cognition models as plain LLMs** — no Devin agent loop, no fixed toolset. OpenCode's own tools and agent loop drive everything; Devin is just the model brain.

## How it works

```
OpenCode agent loop
       │
       ▼  OpenAI Chat Completions (localhost)
 Local HTTP proxy  ←─────── this plugin starts on a random port
       │
       ▼  Connect-RPC protobuf
 server.codeium.com/exa.api_server_pb.ApiServerService/GetChatMessage
       │
       ▼  streaming response
 proxy → SSE → OpenCode
```

The plugin registers a `devin-direct` provider using OpenCode's built-in `openai-compatible` runtime, pointing it at the local proxy. The proxy holds the Devin protocol logic ported from [dsh-llm-devin-direct](https://github.com/ppaauuoo/dsh-llm-devin-direct).

## Requirements

- **Devin CLI signed in** — the proxy reads `windsurf_api_key` from  
  `~/.local/share/devin/credentials.toml` (created by `devin auth login`)
- Node 20+ (OpenCode bundles its own Node runtime)

## Installation

Install a pinned release from GitHub with the OpenCode CLI:

```sh
opencode plugin add github:ppaauuoo/opencode-devin-direct#v0.1.0
```

Or add it to the `plugins` array in `opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["github:ppaauuoo/opencode-devin-direct#v0.1.0"]
}
```

Restart OpenCode or let it reload. Then open `/models` and select **Devin Direct**.

To update, change the tag in the install line to a newer release (for example `#v0.1.1`). A bare `github:ppaauuoo/opencode-devin-direct` entry without a tag stays on the version it first installed, so pin a tag to pick a release on purpose.

To remove it, delete the entry from `opencode.jsonc`, or run `opencode plugin remove` with the same spec.

## Available models

Each family appears once in `/models`, with configurable effort variants.
Tier-specific entries are no longer registered in the picker:

| Family | Tiers |
|---|---|
| GPT-6.2 Sol | low · medium · high · xhigh · max |
| Claude Opus 5.5 | low · medium · high · xhigh · max |
| Claude Sonnet 5.5 | low · medium · high · xhigh · max |
| Claude Haiku 5.5 | low · medium · high · xhigh · max |
| GPT-6 Luna | low · medium · high · xhigh · max |
| SWE-2 | medium · high · max |
| DeepSeek V4.1 Flash | low · high · max |

Pick a model in `/models` → select `Devin Direct` → choose e.g. `GPT-6.2 Sol`, then select an effort variant. If a saved session selected an old tier-specific ID, reselect the family and its effort variant.

## Effort / thinking

Select a family such as **Claude Haiku 5.5** or **Claude Sonnet 5.5**, then choose
an effort variant. For a CLI run:

```sh
opencode run --model devin-direct/claude-haiku-5-5#low "Say hello"
opencode run --model devin-direct/claude-sonnet-5-5#high "Review this code"
```

The proxy translates `reasoning_effort` into the matching Devin UID, e.g.
`claude-haiku-5-5` + `medium` → `claude-haiku-5-5-medium`. Without a variant,
family entries use `defaultEffort` (default `high`). The proxy still understands
legacy tier-specific UIDs, but OpenCode only registers family IDs.

Configure a per-model default in global `opencode.jsonc` if needed:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "providers": {
    "devin-direct": {
      "models": {
        "claude-haiku-5-5": { "body": { "reasoning_effort": "low" } },
        "claude-sonnet-5-5": { "body": { "reasoning_effort": "high" } }
      }
    }
  }
}
```

Reasoning text is forwarded to OpenCode as `reasoning_content`. Set the plugin
option `includeReasoning: false`, or a model's `body.include_reasoning: false`,
to hide it. This only hides returned reasoning; it does **not** disable thinking
or reduce billing. There is no supported thinking-off switch or independent
thinking-token budget in this RPC. Unsupported effort levels return an error.

## Plugin options

Add to `opencode.jsonc` to override defaults:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "github:ppaauuoo/opencode-devin-direct#v0.1.0",
      "options": {
        "apiKey": "{env:DEVIN_API_KEY}", // optional; omit to use credentials.toml
        "credentialsPath": "/custom/path/credentials.toml",
        "host": "https://server.codeium.com",
        "clientIde": "devin-desktop",    // server gates local-only models on this value
        "clientVersion": "",             // empty = auto-detect from Devin Desktop's product.json
        "defaultEffort": "high",         // default for family aliases only
        "includeReasoning": true         // forward visible reasoning to OpenCode
      }
    }
  ]
}
```

## Caveats

- The Devin endpoint (`exa.api_server_pb`) is **undocumented**. It can change with any Desktop/CLI update.
- No token usage reported — the endpoint doesn't return a usage block.
- No reasoning replay between turns — thinking signatures are dropped.
- Image input supports base64 `data:` URLs only. Remote `http(s)` image URLs are dropped.

## File layout

| File | Role |
|---|---|
| `index.js` | OpenCode plugin — starts proxy, registers provider + models |
| `models.js` | Model families, effort variants, and effort → UID routing |
| `proxy.js` | Local HTTP proxy — OpenAI → Devin RPC translation |
| `protocol.js` | Auth (JWT) + `GetChatMessage` encode + stream decode |
| `wire.js` | Proto3 varint/tag/field codec + Connect framing |

## Tests

```sh
node --test test/models.test.js
```

These tests use a fake upstream stream and make no calls to Devin.

## License

MIT — protocol logic ported from [dsh-llm-devin-direct](https://github.com/ppaauuoo/dsh-llm-devin-direct) and [pi-devin-local](https://github.com/mizorewww/pi-devin) (both MIT).
