/** Devin selects reasoning effort by model UID, not by a separate RPC field. */
export const MODEL_FAMILIES = [
  { id: "gpt-6-1-sol", name: "GPT-6.1 Sol", efforts: ["low", "medium", "high", "xhigh", "max"] },
  { id: "claude-opus-5-5", name: "Claude Opus 5.5", efforts: ["low", "medium", "high", "xhigh", "max"] },
  { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", efforts: ["low", "medium", "high", "xhigh", "max"] },
  { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", efforts: ["low", "medium", "high", "xhigh", "max"] },
  { id: "gpt-6-luna", name: "GPT-6 Luna", efforts: ["low", "medium", "high", "xhigh", "max"] },
  { id: "swe-2", name: "SWE-2", efforts: ["medium", "high", "max"] },
  { id: "deepseek-v4-1-flash-1017", name: "DeepSeek V4.1 Flash", efforts: ["low", "high", "max"] },
];

/** Register one picker entry per family; effort is selected through variants. */
export const MODELS = MODEL_FAMILIES.map((family) => ({
  id: family.id,
  name: family.name,
  variants: family.efforts.map((effort) => ({
    id: effort,
    body: { reasoning_effort: effort },
  })),
}));

export function resolveModelUid(modelID, effort, defaultEffort = "high") {
  if (typeof modelID !== "string" || !modelID) throw new Error("A model ID is required");
  const family = MODEL_FAMILIES.find((entry) =>
    modelID === entry.id || entry.efforts.some((level) => modelID === `${entry.id}-${level}`),
  );
  if (!family) {
    if (effort != null) throw new Error(`Cannot configure effort for unknown model ${modelID}`);
    return modelID;
  }
  // An explicit request/variant overrides the tier. A plugin default only applies to aliases.
  const level = effort ?? (modelID === family.id ? defaultEffort : modelID.slice(family.id.length + 1));
  if (!family.efforts.includes(level)) {
    throw new Error(`Unsupported effort ${JSON.stringify(level)} for ${family.name}; choose ${family.efforts.join(", ")}`);
  }
  return `${family.id}-${level}`;
}
