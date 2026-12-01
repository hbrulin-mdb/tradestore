import { generateAssistantAnswer as generateBedrockAssistantAnswer, generateInvestigationNarrative as generateBedrockInvestigationNarrative } from "./bedrock-service.mjs";
import { generateOpenAIAssistantAnswer, generateOpenAIInvestigationNarrative } from "./openai-service.mjs";

export function llmProvider() {
  const configured = process.env.LLM_PROVIDER?.trim().toLowerCase();
  if (configured) return configured;
  if (process.env.OPENAI_API_KEY) return "openai";
  return "openai";
}

export function llmFallbackError(error) {
  const message = String(error?.message || error || "");
  if (/explicit deny|not authorized to perform: bedrock:InvokeModel|service control policy/i.test(message)) {
    return "LLM access is blocked by an AWS organization policy for the configured model or inference profile. Showing the MongoDB retrieval-only answer.";
  }
  if (/OPENAI_API_KEY is required/i.test(message)) {
    return "OPENAI_API_KEY is not configured. Showing the MongoDB retrieval-only answer.";
  }
  if (/could not load credentials|credentials/i.test(message)) {
    return "LLM credentials are not available in this session. Showing the MongoDB retrieval-only answer.";
  }
  return message || "LLM call failed. Showing the MongoDB retrieval-only answer.";
}

export async function generateAssistantAnswer(payload, options = {}) {
  if (llmProvider() === "openai") return generateOpenAIAssistantAnswer(payload, options);
  return generateBedrockAssistantAnswer(payload, options);
}

export async function generateInvestigationNarrative(context, options = {}) {
  if (llmProvider() === "openai") return generateOpenAIInvestigationNarrative(context, options);
  return generateBedrockInvestigationNarrative(context, options);
}
