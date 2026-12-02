import assert from "node:assert/strict";
import test from "node:test";
import { MODEL_FAMILIES, MODELS, resolveModelUid } from "../models.js";
import { startProxy } from "../proxy.js";

test("picker contains exactly one entry per model family", () => {
  assert.equal(MODELS.length, MODEL_FAMILIES.length);
  assert.equal(new Set(MODELS.map((entry) => entry.name)).size, MODELS.length);
  assert.deepEqual(MODELS.map((entry) => entry.id), MODEL_FAMILIES.map((family) => family.id));
});

test("family aliases and legacy tier IDs resolve every advertised variant", () => {
  assert.equal(new Set(MODELS.map((entry) => entry.id)).size, MODELS.length);
  for (const family of MODEL_FAMILIES) {
    const entry = MODELS.find((model) => model.id === family.id);
    assert.ok(entry);
    assert.equal(entry.name, family.name);
    assert.equal(resolveModelUid(family.id), `${family.id}-high`);
    for (const effort of family.efforts) {
      const uid = `${family.id}-${effort}`;
      assert.equal(resolveModelUid(uid), uid);
      for (const id of [family.id, uid]) {
        for (const variant of entry.variants) {
          assert.equal(resolveModelUid(id, variant.body.reasoning_effort), `${family.id}-${variant.id}`);
        }
      }
    }
  }
});

test("Haiku and Sonnet offer all five supported efforts", () => {
  for (const id of ["claude-haiku-5-5", "claude-sonnet-5-5"]) {
    assert.deepEqual(MODELS.find((entry) => entry.id === id).variants.map((variant) => variant.id),
      ["low", "medium", "high", "xhigh", "max"]);
  }
});

test("defaults never override an explicit tier or variant", () => {
  assert.equal(resolveModelUid("claude-haiku-5-5", undefined, "low"), "claude-haiku-5-5-low");
  assert.equal(resolveModelUid("claude-haiku-5-5-max", undefined, "low"), "claude-haiku-5-5-max");
  assert.equal(resolveModelUid("claude-haiku-5-5-max", "medium", "low"), "claude-haiku-5-5-medium");
  assert.equal(resolveModelUid("custom-uid"), "custom-uid");
});

test("unsupported effort controls fail instead of silently choosing another tier", () => {
  for (const effort of ["off", "none", "minimal", 1024]) {
    assert.throws(() => resolveModelUid("claude-haiku-5-5", effort), /Unsupported effort/);
  }
  assert.throws(() => resolveModelUid("swe-2", "low"), /Unsupported effort/);
  assert.throws(() => resolveModelUid("deepseek-v4-1-flash-1017", "medium"), /Unsupported effort/);
  assert.throws(() => resolveModelUid("custom-uid", "high"), /unknown model/);
});

test("proxy routes effort, forwards reasoning, and always finishes a successful stream", async (t) => {
  const calls = [];
  const proxy = await startProxy({ apiKey: "offline-test-only", models: MODELS }, {
    stream: async function* (args) {
      calls.push(args);
      yield { kind: "reasoning", text: "Thinking" };
      yield { kind: "text", text: "OK" };
      // A successful Devin stream need not include an explicit finish event.
    },
  });
  t.after(() => proxy.stop());
  const baseURL = `http://127.0.0.1:${proxy.port}/v1`;
  const listing = await (await fetch(`${baseURL}/models`)).json();
  assert.deepEqual(listing.data.map((entry) => entry.id), MODEL_FAMILIES.map((family) => family.id));

  const send = (body) => fetch(`${baseURL}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: "claude-haiku-5-5", messages: [{ role: "user", content: "Hi" }], ...body }),
  });
  const response = await send({ reasoning_effort: "medium", max_completion_tokens: 123 });
  assert.equal(response.status, 200);
  const events = (await response.text()).split("\n\n")
    .filter((line) => line.startsWith("data: {")).map((line) => JSON.parse(line.slice(6)));
  assert.equal(calls[0].modelUid, "claude-haiku-5-5-medium");
  assert.equal(calls[0].maxOutputTokens, 123);
  assert.equal(events[0].choices[0].delta.reasoning_content, "Thinking");
  assert.equal(events[1].choices[0].delta.content, "OK");
  assert.deepEqual(events.filter((event) => event.choices?.[0].finish_reason).map((event) => event.choices[0].finish_reason), ["stop"]);

  const hidden = await send({ include_reasoning: false, reasoning_effort: "low" });
  assert.doesNotMatch(await hidden.text(), /reasoning_content/);
  assert.equal(calls[1].modelUid, "claude-haiku-5-5-low");

  const invalid = await send({ reasoning_effort: "off" });
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error.message, /Unsupported effort/);
  assert.equal(calls.length, 2);
});
