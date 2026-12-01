import { MongoClient } from "mongodb";
import { loadEnv, requireEnv } from "../server/env.mjs";

function validDate(value, fallback = new Date()) {
  const date = value ? new Date(value) : new Date(fallback);
  return Number.isNaN(date.getTime()) ? new Date(fallback) : date;
}

function eventToTimeSeriesMeasurement(event) {
  return {
    timestamp: validDate(event.timestamp),
    metadata: {
      tradeId: event.tradeId,
      sourceSystem: event.sourceSystem || "DEMO_SOURCE"
    },
    eventId: event.id,
    source: event.source,
    type: event.type,
    status: event.status,
    operationalStatus: event.operationalStatus,
    requiresAttention: Boolean(event.requiresAttention),
    processName: event.payload?.processName || "",
    reasonCodeAfter: event.payload?.reasonCodeAfter || "",
    matchingResultAfter: event.payload?.matchingResultAfter || "",
    pendingCallAndCancelAfter: event.payload?.pendingCallAndCancelAfter || "",
    userId: event.payload?.userId || "",
    summary: event.summary
  };
}

async function dropCollectionIfExists(db, name) {
  try {
    await db.collection(name).drop();
  } catch (error) {
    if (error.codeName !== "NamespaceNotFound") throw error;
  }
}

async function insertMany(collection, docs, batchSize = 1000) {
  for (let index = 0; index < docs.length; index += batchSize) {
    await collection.insertMany(docs.slice(index, index + batchSize), { ordered: false });
  }
}

async function main() {
  loadEnv(new URL("../.env", import.meta.url));
  const uri = requireEnv("MONGODB_URI");
  const dbName = requireEnv("MONGODB_DB");
  const client = new MongoClient(uri);

  await client.connect();
  const db = client.db(dbName);
  const eventCount = await db.collection("trade_events").countDocuments();

  if (!eventCount) {
    throw new Error("No trade_events found. Seed the main demo data before creating trade_event_timeseries.");
  }

  if (["admin", "config", "local"].includes(dbName)) throw new Error("Use a dedicated demo database.");
  if (await db.collection("trade_event_timeseries").findOne({}, { projection: { _id: 1 } }) && process.env.SEED_REPLACE_DATA !== "true") {
    await client.close();
    throw new Error("trade_event_timeseries already contains data. Set SEED_REPLACE_DATA=true only to explicitly replace it.");
  }
  await dropCollectionIfExists(db, "trade_event_timeseries");
  await db.createCollection("trade_event_timeseries", {
    timeseries: {
      timeField: "timestamp",
      metaField: "metadata",
      granularity: "hours"
    }
  });

  const cursor = db.collection("trade_events").find({}, { projection: { _id: 0 } });
  let batch = [];
  let inserted = 0;

  for await (const event of cursor) {
    batch.push(eventToTimeSeriesMeasurement(event));
    if (batch.length >= 1000) {
      await insertMany(db.collection("trade_event_timeseries"), batch);
      inserted += batch.length;
      batch = [];
    }
  }

  if (batch.length) {
    await insertMany(db.collection("trade_event_timeseries"), batch);
    inserted += batch.length;
  }

  await db.collection("trade_event_timeseries").createIndexes([
    { key: { "metadata.tradeId": 1, timestamp: 1 } },
    { key: { "metadata.sourceSystem": 1, timestamp: -1 } },
    { key: { source: 1, type: 1, timestamp: -1 } },
    { key: { requiresAttention: 1, timestamp: -1 } },
    { key: { processName: 1, timestamp: -1 } }
  ]);

  const example = await db.collection("trade_event_timeseries").findOne({}, { projection: { _id: 0 } });

  await client.close();
  console.log(`trade_event_timeseries: inserted ${inserted} event measurements.`);
  console.log(`example: ${JSON.stringify(example, null, 2)}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
