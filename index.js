/**
 * OpenCode plugin: devin-direct
 *
 * Registers Devin/Cognition models as a plain OpenAI-compatible provider by
 * starting a local HTTP proxy that translates Chat Completions requests into
 * Devin's internal protobuf RPC (GetChatMessage).
 *
 * Requirements:
 *   - Devin CLI installed and signed in (`devin auth login`)
 *     → credentials read from ~/.local/share/devin/credentials.toml
 *   - OR set `apiKey` in plugin options (opencode.jsonc)
 *
 * Models appear once per family in /models as "devin-direct/<family>".
 * Effort is selected through variants, not separate tier-specific picker entries.
 */
import { Plugin, Provider, Model } from "@opencode/plugin";
import { startProxy } from "./proxy.js";
import { MODELS } from "./models.js";

const PROVIDER_ID = "devin-direct";

export default Plugin.define({
  id: PROVIDER_ID,

  async setup(ctx) {
    const opts = /** @type {{ apiKey?: string; credentialsPath?: string; host?: string; clientIde?: string; clientVersion?: string; defaultEffort?: string; includeReasoning?: boolean }} */ (ctx.options ?? {});

    // Start the local proxy. It picks a random free port on 127.0.0.1.
    const { port, stop } = await startProxy({ ...opts, models: MODELS });

    const providerID = Provider.ID.make(PROVIDER_ID);

    const models = MODELS.map((entry) => ({
      ...Model.Info.default(providerID, Model.ID.make(entry.id)),
      name: entry.name,
      variants: entry.variants,
      capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
      compatibility: { reasoningField: "reasoning_content", maxTokensField: "max_tokens" },
    }));

    await ctx.provider.transform((editor) => {
      editor.add({
        info: {
          ...Provider.Info.empty(providerID),
          name: "Devin Direct",
          // Always active — credentials are resolved by the proxy at request time.
          activation: "enabled",
          // Use the built-in OpenAI-compatible runtime; the proxy speaks that dialect.
          package: "@opencode/ai/providers/openai-compatible",
          settings: {
            baseURL: `http://127.0.0.1:${port}/v1`,
            // The proxy handles Devin auth internally — no OpenCode credential needed.
            apiKey: false,
          },
        },
        models,
      });
    });

    // Return cleanup: called when the plugin unloads or OpenCode shuts down.
    return () => stop();
  },
});
