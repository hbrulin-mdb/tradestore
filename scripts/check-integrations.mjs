import path from "node:path";
import { MongoClient } from "mongodb";
import { checkBedrock } from "../server/bedrock-service.mjs";
import { loadEnv, requireEnv } from "../server/env.mjs";
import { llmProvider } from "../server/llm-service.mjs";
import { checkOpenAI } from "../server/openai-service.mjs";
import { embedTexts } from "../server/voyage-service.mjs";

loadEnv(path.resolve(process.cwd(), ".env"));

async function checkMongo() {
  const client = new MongoClient(requireEnv("MONGODB_URI"));
  await client.connect();
  const dbName = process.env.MONGODB_DB || "tradestore_team_demo";
  const db = client.db(dbName);
  const result = await db.command({ ping: 1 });
  await client.close();
  return { dbName, ok: result.ok === 1 };
}

async function checkVoyage() {
  const [embedding] = await embedTexts(["TradeStore settlement lifecycle event"], {
    inputType: "document"
  });
  return {
    model: process.env.VOYAGE_EMBED_MODEL || "voyage-3-large",
    dimensions: embedding.length
  };
}

async function main() {
  const provider = llmProvider();

  const failures = [];

  try {
    const mongo = await checkMongo();
    console.log(`MongoDB: connected to ${mongo.dbName}`);
  } catch (error) {
    failures.push(`MongoDB: ${error.message}`);
    console.error(`MongoDB failed: ${error.message}`);
  }

  try {
    const voyage = await checkVoyage();
    console.log(`VoyageAI: ${voyage.model}, ${voyage.dimensions} dimensions`);
  } catch (error) {
    failures.push(`VoyageAI: ${error.message}`);
    console.error(`VoyageAI failed: ${error.message}`);
  }

  try {
    if (provider === "openai") {
      const openai = await checkOpenAI();
      console.log(`OpenAI: ${openai.modelId}`);
      console.log(`OpenAI response: ${openai.text}`);
    } else {
      const bedrock = await checkBedrock();
      console.log(`Bedrock: ${bedrock.modelId} in ${bedrock.region}`);
      console.log(`Bedrock response: ${bedrock.text}`);
    }
  } catch (error) {
    failures.push(`LLM: ${error.message}`);
    console.error(`LLM failed: ${error.message}`);
  }

  if (failures.length) {
    console.error(`Integration checks completed with ${failures.length} failure(s).`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
