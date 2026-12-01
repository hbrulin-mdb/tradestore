const DEFAULT_VOYAGE_ENDPOINT = "https://api.voyageai.com/v1/embeddings";

function resolveVoyageEndpoint(options = {}) {
  const configured = options.endpoint
    || process.env.VOYAGE_ENDPOINT
    || process.env.VOYAGE_API_ENDPOINT
    || process.env.ATLAS_AI_API_BASE
    || DEFAULT_VOYAGE_ENDPOINT;
  const trimmed = configured.trim().replace(/["']/g, "").replace(/\/+$/, "");
  return trimmed.endsWith("/embeddings") ? trimmed : `${trimmed}/embeddings`;
}

export function textForKnowledgeChunk(chunk) {
  return [
    chunk.title,
    chunk.type,
    chunk.text,
    chunk.metadata?.process,
    chunk.metadata?.exceptionType,
    chunk.metadata?.system
  ].filter(Boolean).join("\n");
}

export function textForResolvedCase(item) {
  return [
    item.title,
    item.exceptionType,
    item.market,
    item.process,
    item.lifecycleSummary,
    item.resolutionSummary,
    item.outcome
  ].filter(Boolean).join("\n");
}

export async function embedTexts(texts, options = {}) {
  const apiKey = options.apiKey || process.env.VOYAGE_API_KEY;
  const model = options.model || process.env.VOYAGE_EMBED_MODEL || "voyage-3-large";
  const endpoint = resolveVoyageEndpoint(options);
  if (!apiKey) throw new Error("VOYAGE_API_KEY is required to generate embeddings.");
  if (!texts.length) return [];

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      input: texts,
      model,
      input_type: options.inputType || "document"
    })
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`VoyageAI embeddings failed at ${endpoint} (${response.status}): ${detail}`);
  }

  const payload = await response.json();
  return payload.data.map((item) => item.embedding);
}

export async function embedDocuments(items, toText, options = {}) {
  const batchSize = options.batchSize || 64;
  const output = [];
  for (let index = 0; index < items.length; index += batchSize) {
    const batch = items.slice(index, index + batchSize);
    const embeddings = await embedTexts(batch.map(toText), options);
    output.push(...batch.map((item, offset) => ({
      ...item,
      embedding: embeddings[offset],
      embeddingModel: options.model || process.env.VOYAGE_EMBED_MODEL || "voyage-3-large",
      embeddedAt: new Date().toISOString()
    })));
  }
  return output;
}
