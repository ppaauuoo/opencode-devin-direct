/**
 * Local HTTP proxy that bridges OpenAI Chat Completions → Devin RPC.
 *
 * OpenCode registers the devin-direct provider using `@opencode/ai/providers/openai-compatible`
 * pointing to this proxy. The proxy converts each OpenAI request to a Devin
 * GetChatMessage protobuf call and streams back OpenAI SSE events.
 */
import http from "node:http";
import { streamChatEvents, resolveClientVersion, readCredentials, credentialsPath } from "./protocol.js";
import { resolveModelUid } from "./models.js";

function readBody(req) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		req.on("data", (chunk) => chunks.push(chunk));
		req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
		req.on("error", reject);
	});
}

function getApiKey(config) {
	if (config.apiKey) return config.apiKey;
	const path = config.credentialsPath ?? credentialsPath();
	const creds = readCredentials(path);
	if (!creds) {
		throw new Error(
			`devin-direct: no credentials found. Run \`devin auth login\` (checked ${path})`
		);
	}
	return creds.apiKey;
}

/** Parse an OpenAI image_url part (data URLs only) into the shape protocol.js encodes. */
function mapImagePart(part) {
	const url = part.image_url?.url ?? "";
	const match = /^data:([^;,]+);base64,(.*)$/s.exec(url);
	if (!match) return null;
	return { type: "image", mimeType: match[1], base64Data: match[2] };
}

/**
 * Convert OpenAI messages array to the flat format protocol.js expects.
 * System messages are extracted separately. User content arrays keep text and
 * base64 image parts; remote image URLs are dropped.
 */
function mapMessages(messages) {
	return messages
		.filter((m) => m.role !== "system")
		.flatMap((m) => {
			if (m.role === "user") {
				if (typeof m.content === "string") return [{ role: "user", content: m.content }];
				const parts = (Array.isArray(m.content) ? m.content : []).flatMap((p) => {
					if (p.type === "text") return [{ type: "text", text: p.text ?? "" }];
					if (p.type === "image_url") {
						const image = mapImagePart(p);
						return image ? [image] : [];
					}
					return [];
				});
				return [{ role: "user", content: parts }];
			}
			if (m.role === "assistant") {
				const content = m.content ?? "";
				const tool_calls = m.tool_calls?.map((tc) => ({
					id: tc.id,
					name: tc.function.name,
					arguments: tc.function.arguments ?? "",
				}));
				return [{ role: "assistant", content, ...(tool_calls?.length ? { tool_calls } : {}) }];
			}
			if (m.role === "tool") {
				return [{ role: "tool", content: String(m.content ?? ""), tool_call_id: m.tool_call_id ?? "" }];
			}
			return [];
		});
}

/** Convert OpenAI tool definitions to the flat format protocol.js expects. */
function mapTools(tools) {
	return (tools ?? []).map((t) => ({
		name: t.function.name,
		description: t.function.description ?? "",
		parameters: t.function.parameters ?? { type: "object", properties: {} },
	}));
}

export function startProxy(config, { stream = streamChatEvents } = {}) {
	return new Promise((resolve, reject) => {
		const server = http.createServer(async (req, res) => {
			res.setHeader("Access-Control-Allow-Origin", "*");

			if (req.method === "OPTIONS") {
				res.writeHead(204);
				res.end();
				return;
			}

			if (req.method === "GET" && req.url === "/v1/models") {
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(
					JSON.stringify({
						object: "list",
						data: config.models.map((m) => ({ id: m.id, object: "model", owned_by: "devin-direct" })),
					})
				);
				return;
			}

			if (req.method === "POST" && req.url === "/v1/chat/completions") {
				let apiKey;
				try {
					apiKey = getApiKey(config);
				} catch (err) {
					res.writeHead(401, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ error: { message: String(err) } }));
					return;
				}

				let body;
				try {
					body = await readBody(req);
				} catch (err) {
					res.writeHead(400, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ error: { message: "Failed to read request body" } }));
					return;
				}

				let request;
				try {
					request = JSON.parse(body);
				} catch {
					res.writeHead(400, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ error: { message: "Invalid JSON" } }));
					return;
				}

				const { model, messages = [], tools, max_tokens } = request;
				let modelUid;
				try {
					modelUid = resolveModelUid(model, request.reasoning_effort, config.defaultEffort);
				} catch (err) {
					res.writeHead(400, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ error: { message: err.message } }));
					return;
				}

				const systemMsg = messages.find((m) => m.role === "system");
				const systemPrompt =
					typeof systemMsg?.content === "string" ? systemMsg.content : undefined;
				const chatMessages = mapMessages(messages);
				const chatTools = mapTools(tools);

				// Abort the upstream call if the client disconnects.
				const controller = new AbortController();
				req.on("close", () => controller.abort());

				res.writeHead(200, {
					"Content-Type": "text/event-stream",
					"Cache-Control": "no-cache",
					Connection: "keep-alive",
				});

				const id = `chatcmpl-devin-${Date.now()}`;
				const send = (data) => {
					if (!res.writableEnded) res.write(`data: ${JSON.stringify(data)}\n\n`);
				};

				const toolCallIdx = new Map();
				let tcCounter = 0;
				// Accumulate finish reason during the stream; emit it unconditionally after.
				let finishReason = "stop";

				try {
					const events = stream({
						apiKey,
						host: config.host ?? "https://server.codeium.com",
						ide: config.clientIde ?? "devin-desktop",
						version: resolveClientVersion(config.clientVersion ?? ""),
						modelUid,
						systemPrompt,
						messages: chatMessages,
						tools: chatTools,
						maxOutputTokens: request.max_completion_tokens ?? max_tokens ?? 128_000,
						signal: controller.signal,
					});

					for await (const event of events) {
						if (event.kind === "text") {
							send({
								id,
								object: "chat.completion.chunk",
								choices: [{ index: 0, delta: { content: event.text }, finish_reason: null }],
							});
						} else if (event.kind === "reasoning") {
							if ((request.include_reasoning ?? config.includeReasoning ?? true) === true) {
								send({
									id,
									object: "chat.completion.chunk",
									choices: [{ index: 0, delta: { reasoning_content: event.text }, finish_reason: null }],
								});
							}
						} else if (event.kind === "tool_call_start") {
							const idx = tcCounter++;
							toolCallIdx.set(event.id, idx);
							send({
								id,
								object: "chat.completion.chunk",
								choices: [
									{
										index: 0,
										delta: {
											tool_calls: [
												{
													index: idx,
													id: event.id,
													type: "function",
													function: { name: event.name, arguments: "" },
												},
											],
										},
										finish_reason: null,
									},
								],
							});
						} else if (event.kind === "tool_call_args") {
							const key = event.id ?? [...toolCallIdx.keys()].at(-1);
							const idx = key !== undefined ? toolCallIdx.get(key) : tcCounter - 1;
							if (idx !== undefined) {
								send({
									id,
									object: "chat.completion.chunk",
									choices: [
										{
											index: 0,
											delta: { tool_calls: [{ index: idx, function: { arguments: event.argsDelta } }] },
											finish_reason: null,
										},
									],
								});
							}
						} else if (event.kind === "finish") {
							// Record reason; emit the finish chunk after the loop so it always fires.
							finishReason =
								event.reason === "tool_calls"
									? "tool_calls"
									: event.reason === "length"
										? "length"
										: "stop";
						} else if (event.kind === "usage") {
							send({
								id,
								object: "chat.completion.chunk",
								usage: {
									prompt_tokens: event.promptTokens ?? 0,
									completion_tokens: event.completionTokens ?? 0,
									total_tokens: event.totalTokens ?? 0,
								},
							});
						}
					}
				} catch (err) {
					if (!res.writableEnded) {
						send({ error: { message: String(err) } });
					}
				}

				// Always emit a finish chunk before [DONE] — OpenCode requires finish_reason
				// to be present or it retries the entire request.
				// If Devin streamed tool calls but sent reason "stop", correct it here.
				const finalReason = tcCounter > 0 && finishReason !== "length" ? "tool_calls" : finishReason;
				send({
					id,
					object: "chat.completion.chunk",
					choices: [{ index: 0, delta: {}, finish_reason: finalReason }],
				});

				if (!res.writableEnded) {
					res.write("data: [DONE]\n\n");
					res.end();
				}
				return;
			}

			res.writeHead(404, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ error: { message: "Not found" } }));
		});

		server.listen(0, "127.0.0.1", () => {
			const addr = server.address();
			resolve({
				port: addr.port,
				stop: () =>
					new Promise((res) => {
						server.close(() => res());
					}),
			});
		});

		server.on("error", reject);
	});
}
