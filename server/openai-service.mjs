function openAiConfig(options = {}) {
  return {
    apiKey: options.apiKey || process.env.OPENAI_API_KEY,
    model: options.model || process.env.OPENAI_MODEL,
    baseUrl: options.baseUrl || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1"
  };
}

function parseJsonObject(text) {
  try {
    return JSON.parse(text);
  } catch {
    const match = String(text || "").match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      return JSON.parse(match[0]);
    } catch {
      return null;
    }
  }
}

function responseText(response) {
  if (response.output_text) return response.output_text.trim();
  return (response.output || [])
    .flatMap((item) => item.content || [])
    .map((part) => part.text || "")
    .join("")
    .trim();
}

async function createResponse(prompt, options = {}) {
  const { apiKey, model, baseUrl } = openAiConfig(options);
  if (!apiKey) throw new Error("OPENAI_API_KEY is required.");
  if (!model) throw new Error("OPENAI_MODEL is required.");

  const response = await fetch(`${baseUrl.replace(/\/$/, "")}/responses`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model,
      input: [
        {
          role: "user",
          content: [
            {
              type: "input_text",
              text: prompt
            }
          ]
        }
      ],
      max_output_tokens: options.maxTokens || 420,
      ...(options.temperature === undefined ? {} : { temperature: options.temperature })
    })
  });

  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = body.error?.message || `${response.status} ${response.statusText}`;
    throw new Error(`OpenAI request failed: ${message}`);
  }

  return {
    provider: "openai",
    modelId: model,
    raw: body,
    text: responseText(body)
  };
}

export async function checkOpenAI(options = {}) {
  const result = await createResponse(
    "Reply with one concise sentence confirming you are ready to support the TradeStore demo.",
    { ...options, maxTokens: 80 }
  );
  return {
    modelId: result.modelId,
    text: result.text || "(empty OpenAI response)"
  };
}

export async function generateOpenAIAssistantAnswer({ question, retrievedAnswer, evidence = [], records = [], queries = [] }, options = {}) {
  const context = {
    question,
    retrievedAnswer,
    evidence,
    records,
    queries
  };

  const result = await createResponse(`You are a virtual operations assistant for an TradeStore demo.

Use only the MongoDB evidence in the JSON context. Do not invent trades, statuses, timings, or actions.
Answer in 3 to 5 concise sentences for a banking operations user.
If the evidence contains an exception, explain the operational issue and the recommended next step.
If the question is broad, summarize the result set and mention that the UI shows the evidence and query patterns.

JSON context:
${JSON.stringify(context, null, 2)}`, options);

  return {
    provider: result.provider,
    modelId: result.modelId,
    text: result.text || retrievedAnswer
  };
}

export async function generateOpenAIInvestigationNarrative(context, options = {}) {
  const result = await createResponse(`You are an TradeStore investigation assistant for banking operations.

Use only the JSON evidence. Do not invent systems, statuses, events, timings, or approvals.
Return valid JSON only, with these string fields:
- rootCause
- aiSummary
- impact
- draftMessage

The draftMessage must be an operator-facing remediation draft. It must not claim that settlement has been updated or that external instructions were sent.

JSON evidence:
${JSON.stringify(context, null, 2)}`, { ...options, maxTokens: options.maxTokens || 520 });

  return {
    provider: result.provider,
    modelId: result.modelId,
    rawText: result.text || "",
    fields: parseJsonObject(result.text || "") || {}
  };
}
