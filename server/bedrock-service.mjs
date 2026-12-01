function bedrockClientConfig(options = {}) {
  const region = options.region || process.env.BEDROCK_REGION || process.env.AWS_REGION || "eu-west-3";
  const modelId = options.modelId || process.env.BEDROCK_MODEL_ID;
  const profile = options.profile
    || process.env.BEDROCK_AWS_PROFILE
    || process.env.AWS_PROFILE
    || process.env.AWS_DEFAULT_PROFILE
    || undefined;

  // The server may be launched from Codex or a GUI shell that does not inherit
  // AWS_PROFILE. Set it before the AWS SDK resolves credentials so SSO profiles
  // from ~/.aws/config are considered by the default provider chain.
  if (profile && !process.env.AWS_PROFILE) process.env.AWS_PROFILE = profile;
  if (profile && !process.env.AWS_SDK_LOAD_CONFIG) process.env.AWS_SDK_LOAD_CONFIG = "1";

  return {
    region,
    modelId,
    profile,
    clientConfig: { region }
  };
}

export async function checkBedrock(options = {}) {
  const { BedrockRuntimeClient, ConverseCommand } = await import("@aws-sdk/client-bedrock-runtime");
  const { region, modelId, profile, clientConfig } = bedrockClientConfig(options);
  if (!modelId) throw new Error("BEDROCK_MODEL_ID is required.");

  const client = new BedrockRuntimeClient(clientConfig);
  const command = new ConverseCommand({
    modelId,
    messages: [
      {
        role: "user",
        content: [
          {
            text: "Reply with one concise sentence confirming you are ready to support the TradeStore demo."
          }
        ]
      }
    ],
    inferenceConfig: {
      maxTokens: 80,
      temperature: 0
    }
  });

  const response = await client.send(command);
  const text = response.output?.message?.content
    ?.map((part) => part.text || "")
    .join("")
    .trim();

  return {
    region,
    modelId,
    profile,
    text: text || "(empty Bedrock response)"
  };
}

export async function generateAssistantAnswer({ question, retrievedAnswer, evidence = [], records = [], queries = [] }, options = {}) {
  const { BedrockRuntimeClient, ConverseCommand } = await import("@aws-sdk/client-bedrock-runtime");
  const { region, modelId, profile, clientConfig } = bedrockClientConfig(options);
  if (!modelId) throw new Error("BEDROCK_MODEL_ID is required.");

  const context = {
    question,
    retrievedAnswer,
    evidence,
    records,
    queries
  };

  const client = new BedrockRuntimeClient(clientConfig);
  const command = new ConverseCommand({
    modelId,
    messages: [
      {
        role: "user",
        content: [
          {
            text: `You are a virtual operations assistant for an TradeStore demo.

Use only the MongoDB evidence in the JSON context. Do not invent trades, statuses, timings, or actions.
Answer in 3 to 5 concise sentences for a banking operations user.
If the evidence contains an exception, explain the operational issue and the recommended next step.
If the question is broad, summarize the result set and mention that the UI shows the evidence and query patterns.

JSON context:
${JSON.stringify(context, null, 2)}`
          }
        ]
      }
    ],
    inferenceConfig: {
      maxTokens: options.maxTokens || 420,
      temperature: options.temperature ?? 0.1
    }
  });

  const response = await client.send(command);
  const text = response.output?.message?.content
    ?.map((part) => part.text || "")
    .join("")
    .trim();

  return {
    provider: "aws-bedrock",
    region,
    modelId,
    profile,
    text: text || retrievedAnswer
  };
}

function parseJsonObject(text) {
  try {
    return JSON.parse(text);
  } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      return JSON.parse(match[0]);
    } catch {
      return null;
    }
  }
}

export async function generateInvestigationNarrative(context, options = {}) {
  const { BedrockRuntimeClient, ConverseCommand } = await import("@aws-sdk/client-bedrock-runtime");
  const { region, modelId, profile, clientConfig } = bedrockClientConfig(options);
  if (!modelId) throw new Error("BEDROCK_MODEL_ID is required.");

  const client = new BedrockRuntimeClient(clientConfig);
  const command = new ConverseCommand({
    modelId,
    messages: [
      {
        role: "user",
        content: [
          {
            text: `You are an TradeStore investigation assistant for banking operations.

Use only the JSON evidence. Do not invent systems, statuses, events, timings, or approvals.
Return valid JSON only, with these string fields:
- rootCause
- aiSummary
- impact
- draftMessage

The draftMessage must be an operator-facing remediation draft. It must not claim that settlement has been updated or that external instructions were sent.

JSON evidence:
${JSON.stringify(context, null, 2)}`
          }
        ]
      }
    ],
    inferenceConfig: {
      maxTokens: options.maxTokens || 520,
      temperature: options.temperature ?? 0.1
    }
  });

  const response = await client.send(command);
  const text = response.output?.message?.content
    ?.map((part) => part.text || "")
    .join("")
    .trim();
  const parsed = parseJsonObject(text || "");

  return {
    provider: "aws-bedrock",
    region,
    modelId,
    profile,
    rawText: text || "",
    fields: parsed || {}
  };
}
