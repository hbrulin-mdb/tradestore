import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { MongoClient } from "mongodb";
import { loadEnv, requireEnv } from "../server/env.mjs";
import { embedDocuments, textForKnowledgeChunk, textForResolvedCase } from "../server/voyage-service.mjs";

const DEFAULT_DATA_DIR = path.resolve(process.cwd(), "data", "sample");

const exceptionCatalog = {
  LATE_POSITION_CONFIRMATION: {
    label: "Late settlement resource confirmation",
    root: "The TradeStore lifecycle indicates lack of securities, cash, or settlement resources before market completion.",
    queue: "Settlement Ops",
    process: "settlement"
  },
  SWIFT_REJECTION: {
    label: "Instruction rejection or cancellation",
    root: "The lifecycle contains a rejection, cancellation, or failed instruction state requiring operator repair.",
    queue: "SWIFT Repair",
    process: "instruction repair"
  },
  MISSING_TAX_ENRICHMENT: {
    label: "Missing enrichment evidence",
    root: "The lifecycle points to missing or late enrichment data that must be completed before closure.",
    queue: "Tax Ops",
    process: "enrichment"
  },
  CORPORATE_ACTION_CONFLICT: {
    label: "Corporate action or penalty review",
    root: "The instruction has a CSDR, expiry, or market-event signal that requires operations review.",
    queue: "Custody Ops",
    process: "custody"
  },
  COUNTERPARTY_MISMATCH: {
    label: "Counterparty or matching discrepancy",
    root: "The trade has a matching discrepancy, narrative issue, or client-side data mismatch.",
    queue: "Matching Ops",
    process: "matching"
  }
};

function parseCsvLine(line) {
  const values = [];
  let current = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === "\"") {
      if (quoted && line[index + 1] === "\"") {
        current += "\"";
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (char === "," && !quoted) {
      values.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  values.push(current);
  return values;
}

async function eachCsvRow(filePath, onRow) {
  const rl = readline.createInterface({ input: fs.createReadStream(filePath) });
  let headers = null;
  for await (const line of rl) {
    if (!headers) {
      headers = parseCsvLine(line);
      continue;
    }
    if (!line.trim()) continue;
    const values = parseCsvLine(line);
    await onRow(Object.fromEntries(headers.map((header, index) => [header, values[index] || ""])));
  }
}

function clean(value, fallback = "") {
  const text = String(value || "").trim();
  return text || fallback;
}

function upper(value, fallback = "") {
  return clean(value, fallback).toUpperCase();
}

function hashNumber(text) {
  let hash = 2166136261;
  for (const char of String(text)) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function parseDate(date, time = "00:00:00") {
  const [day, month, year] = clean(date).split("/");
  if (!day || !month || !year) return null;
  const [hours = "00", minutes = "00", seconds = "00"] = clean(time, "00:00:00").split(":");
  return new Date(Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hours),
    Number(minutes),
    Number(seconds)
  )).toISOString();
}

function daysBetween(laterIso, earlierIso) {
  if (!laterIso || !earlierIso) return 0;
  return Math.max(0, Math.floor((new Date(laterIso) - new Date(earlierIso)) / 86400000));
}

function classifyException(reasonCode, matchingResult, pendingCall, status = "") {
  const reason = upper(reasonCode, "NONE");
  const matching = upper(matchingResult, "NONE");
  const pending = upper(pendingCall, "NONE");
  const state = upper(status, "NONE");

  if (["REJT", "FCAN", "CANC"].includes(reason) || ["CRJT", "CANC"].includes(pending)) {
    return "SWIFT_REJECTION";
  }
  if (["LACK", "PART", "MONY", "CMON", "BSET"].includes(reason) || ["PSTL", "SHNC", "SHNP"].includes(state)) {
    return "LATE_POSITION_CONFIRMATION";
  }
  if (["MISS", "CLAC"].includes(reason)) {
    return "MISSING_TAX_ENRICHMENT";
  }
  if (["CSDR", "LEXP", "EXPI"].includes(reason)) {
    return "CORPORATE_ACTION_CONFLICT";
  }
  if (
    ["NARR", "CLIE", "ICAG", "MANU", "SECE", "SCCY"].includes(reason)
    || ["CMIS", "UKWN", "MULT", "ICAG", "IEXE", "DMON", "DQUA", "DSEC", "DDAT", "NARR"].includes(matching)
  ) {
    return "COUNTERPARTY_MISMATCH";
  }
  return null;
}

function eventOperationalStatus(row) {
  const reason = upper(row["REASON CODE AFTER"], "NONE");
  const matching = upper(row["MATCHING RESULT AFTER"], "NONE");
  const pending = upper(row["PENDING CALL AND CANCEL AFTER"], "NONE");
  const status = upper(row["STATUS AFTER"], "NONE");
  if (!classifyException(reason, matching, pending, status)) return "OK";
  if (["REJT", "FCAN", "CANC", "CSDR", "LEXP", "EXPI"].includes(reason) || ["CRJT", "CANC"].includes(pending)) {
    return "EXCEPTION";
  }
  return "ACTION_REQUIRED";
}

function processParts(processName) {
  const process = clean(processName);
  if (!process) return { source: "TradeStore", type: "STATE_UPDATE" };
  const [source, ...rest] = process.split(".");
  return {
    source: clean(source, "TradeStore"),
    type: clean(rest.join("."), process)
      .replace(/[^a-zA-Z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .toUpperCase() || "STATE_UPDATE"
  };
}

function buildAuditSummary(row) {
  const status = clean(row["STATUS AFTER"], "blank");
  const reason = clean(row["REASON CODE AFTER"], "blank");
  const matching = clean(row["MATCHING RESULT AFTER"], "blank");
  const pending = clean(row["PENDING CALL AND CANCEL AFTER"], "blank");
  return `TradeStore audit update: status=${status}, reason=${reason}, matching=${matching}, pending/cancel=${pending}.`;
}

function updateRefStats(stats, row) {
  const ref = clean(row["OUR REFERENCE"]);
  if (!ref) return;
  const timestamp = parseDate(row.DATE, row.TIME);
  const status = eventOperationalStatus(row);
  const current = stats.byRef.get(ref) || {
    count: 0,
    nonOk: 0,
    firstTimestamp: timestamp,
    lastTimestamp: timestamp,
    latest: null
  };
  current.count += 1;
  if (status !== "OK") current.nonOk += 1;
  if (timestamp && (!current.firstTimestamp || timestamp < current.firstTimestamp)) current.firstTimestamp = timestamp;
  if (timestamp && (!current.lastTimestamp || timestamp > current.lastTimestamp)) {
    current.lastTimestamp = timestamp;
    current.latest = {
      reasonCodeAfter: row["REASON CODE AFTER"],
      matchingResultAfter: row["MATCHING RESULT AFTER"],
      pendingCallAndCancelAfter: row["PENDING CALL AND CANCEL AFTER"],
      statusAfter: row["STATUS AFTER"],
      processName: row["PROCESS NAME"]
    };
  }
  stats.byRef.set(ref, current);
  stats.auditRows += 1;
  if (timestamp && (!stats.maxTimestamp || timestamp > stats.maxTimestamp)) stats.maxTimestamp = timestamp;
}

async function readInstructions(filePath) {
  const rows = [];
  await eachCsvRow(filePath, (row) => {
    rows.push(row);
  });
  return rows;
}

async function profileAudit(filePath) {
  const stats = { byRef: new Map(), auditRows: 0, maxTimestamp: null };
  await eachCsvRow(filePath, (row) => updateRefStats(stats, row));
  return stats;
}

function instructionRisk(row, refStats) {
  const latest = refStats?.latest || {};
  return classifyException(
    row["REASON CODE"] !== "NONE" ? row["REASON CODE"] : latest.reasonCodeAfter,
    row["MATCHING RESULT"] !== "YESO" ? row["MATCHING RESULT"] : latest.matchingResultAfter,
    latest.pendingCallAndCancelAfter,
    row.STATUS || latest.statusAfter
  );
}

function selectRows(instructions, stats, tradeLimit, eventLimit) {
  const byRef = new Map(instructions.map((row) => [row["OUR REFERENCE"], row]));
  const candidates = instructions.map((row) => {
    const ref = row["OUR REFERENCE"];
    const refStats = stats.byRef.get(ref) || { count: 0, nonOk: 0 };
    return {
      row,
      ref,
      eventCount: refStats.count || 0,
      nonOk: refStats.nonOk || 0,
      exceptionType: instructionRisk(row, refStats)
    };
  });

  const chosen = new Map();
  let estimatedEvents = 0;
  const add = (candidate) => {
    if (!candidate?.ref || chosen.has(candidate.ref) || !byRef.has(candidate.ref)) return false;
    if (chosen.size >= tradeLimit) return false;
    if (estimatedEvents && estimatedEvents + candidate.eventCount > eventLimit) return false;
    chosen.set(candidate.ref, candidate.row);
    estimatedEvents += candidate.eventCount;
    return true;
  };

  candidates
    .filter((item) => item.exceptionType || item.nonOk > 0)
    .sort((a, b) => b.nonOk - a.nonOk || b.eventCount - a.eventCount)
    .forEach(add);
  candidates
    .filter((item) => item.eventCount > 50)
    .sort((a, b) => b.eventCount - a.eventCount)
    .forEach(add);
  candidates
    .filter((item) => upper(item.row.STATUS) === "SETT" && !item.exceptionType)
    .sort((a, b) => b.eventCount - a.eventCount)
    .forEach(add);
  candidates.sort((a, b) => b.eventCount - a.eventCount).forEach(add);

  return { selectedRefs: new Set(chosen.keys()), selectedRows: [...chosen.values()], estimatedEvents };
}

function marketFromRow(row) {
  return clean(row["SETT PLAT"], clean(row.PSET, clean(row.BRANCH, "UNKNOWN")));
}

function currencyFromMarket(market) {
  if (market.includes("SG")) return "SGD";
  if (market.includes("HK")) return "HKD";
  if (market.includes("GB")) return "GBP";
  if (market.includes("US")) return "USD";
  return "EUR";
}

function buildTrade(row, refStats, maxTimestamp) {
  const ref = clean(row["OUR REFERENCE"]);
  const latest = refStats?.latest || {};
  const exceptionType = instructionRisk(row, refStats);
  const exception = exceptionType ? exceptionCatalog[exceptionType] : null;
  const market = marketFromRow(row);
  const hash = hashNumber(ref);
  const tradeDate = parseDate(row.TD) || refStats?.firstTimestamp || maxTimestamp;
  const settlementDate = parseDate(row.ESD) || refStats?.lastTimestamp || maxTimestamp;
  const ageDays = daysBetween(maxTimestamp, settlementDate || tradeDate);
  const hasException = Boolean(exceptionType);
  const status = upper(row.STATUS, "UNKNOWN");
  let operationalStatus = "PENDING";
  if (status === "SETT" && !hasException) operationalStatus = "SETTLED";
  else if (hasException && ageDays > 20) operationalStatus = "BREACHED";
  else if (hasException && ageDays > 7) operationalStatus = "AT_RISK";
  else if (hasException) operationalStatus = "EXCEPTION";

  const amount = 50000 + (hash % 950000);
  const operatorMinutes = hasException
    ? Math.min(240, 35 + (refStats?.nonOk || 1) * 3 + (hash % 70))
    : Math.min(15, hash % 12);
  const riskScore = hasException
    ? Math.min(99, 45 + (refStats?.nonOk || 1) * 2 + (ageDays > 20 ? 20 : ageDays))
    : Math.min(35, 5 + (hash % 25));

  return {
    id: ref,
    tradeId: ref,
    client: clean(row["CLIENT ID"], "Unknown client"),
    market,
    isin: clean(row["SFK ACC"], clean(row.PSET, "n/a")),
    securityName: `${clean(row.TYPE, "Instruction")} ${clean(row["PAYMENT METHOD"], "settlement")} instruction`,
    side: upper(row.WAY) === "DEL" ? "SELL" : "BUY",
    quantity: 100 + (hash % 50000),
    price: Number((10 + (hash % 19000) / 100).toFixed(2)),
    amount,
    currency: currencyFromMarket(market),
    status,
    operationalStatus,
    settlementCycle: "TradeStore",
    tradeDate,
    intendedSettlementDate: settlementDate,
    actualSettlementDate: parseDate(row.ASD),
    exceptionType,
    exceptionLabel: exception?.label || null,
    rootCause: exception?.root || null,
    operatorMinutes,
    eventCount: refStats?.count || 0,
    currentQueue: exception?.queue || "None",
    automationCandidate: Boolean(exception && operatorMinutes >= 70),
    riskScore,
    sourceSystem: "DEMO_SOURCE",
    sourceInstruction: {
      way: clean(row.WAY),
      paymentMethod: clean(row["PAYMENT METHOD"]),
      sc: clean(row.SC),
      subSc: clean(row["SUB SC"]),
      branch: clean(row.BRANCH),
      settlementPlatform: clean(row["SETT PLAT"]),
      pset: clean(row.PSET),
      sfkAccount: clean(row["SFK ACC"]),
      sourceStatus: clean(row.STATUS),
      reasonCode: clean(row["REASON CODE"]),
      matchingResult: clean(row["MATCHING RESULT"]),
      agentLocation: clean(row["AGENT LOCATION"]),
      movementType: clean(row["MOVEMENT TYPE"]),
      esd: clean(row.ESD),
      td: clean(row.TD),
      mediaIn: clean(row["MEDIA IN"]),
      asd: clean(row.ASD),
      subtype: clean(row.SUBTYPE),
      boSectorCode: clean(row.BO_SECTOR_CODE),
      type: clean(row.TYPE)
    },
    latestAuditState: latest
  };
}

function buildException(trade, maxTimestamp) {
  if (!trade.exceptionType) return null;
  return {
    id: `EX-${trade.id}`,
    tradeId: trade.id,
    client: trade.client,
    market: trade.market,
    exceptionType: trade.exceptionType,
    exceptionLabel: trade.exceptionLabel,
    rootCause: trade.rootCause,
    queue: trade.currentQueue,
    ageDays: daysBetween(maxTimestamp, trade.intendedSettlementDate || trade.tradeDate),
    riskScore: trade.riskScore,
    operatorMinutes: trade.operatorMinutes,
    status: trade.status,
    operationalStatus: trade.operationalStatus,
    sourceSystem: "DEMO_SOURCE"
  };
}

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

function buildKnowledgeChunks() {
  const base = Object.entries(exceptionCatalog).flatMap(([code, item]) => [
    {
      id: `KB-${code}-RUNBOOK`,
      type: "runbook",
      title: `${item.label} runbook`,
      text: `${item.root} Operators should review the TradeStore audit trail, reason code, matching result, and pending/cancel status before closing the case.`,
      metadata: {
        process: item.process,
        exceptionType: code,
        system: "TradeStore",
        confidentiality: "internal"
      }
    },
    {
      id: `KB-${code}-EVIDENCE`,
      type: "control",
      title: `${item.label} evidence requirements`,
      text: "The evidence pack must include the trade document, ordered trade_events lifecycle, non-OK events, source process, operator queue, and any approved agent action.",
      metadata: {
        process: "audit",
        exceptionType: code,
        system: "TradeStore",
        confidentiality: "internal"
      }
    }
  ]);

  return base.concat([
    {
      id: "KB-TRADESTORE-DATA-MODEL",
      type: "architecture",
      title: "TradeStore data model",
      text: "The demo uses one trades document per TradeStore instruction and an append-only trade_events collection built from the TradeStore audit trail. New use cases add new lifecycle events without changing the trade document shape.",
      metadata: {
        process: "architecture",
        system: "MongoDB Atlas",
        confidentiality: "internal"
      }
    },
    {
      id: "KB-TRADESTORE-CONVERSATIONAL-AI",
      type: "ai_pattern",
      title: "Conversational AI over TradeStore evidence",
      text: "The virtual assistant converts the question into governed MongoDB reads, retrieves trade and lifecycle evidence, then asks the LLM to answer with the retrieved records and query patterns.",
      metadata: {
        process: "ai",
        system: "LLM",
        confidentiality: "internal"
      }
    }
  ]);
}

function buildResolvedCases(exceptions) {
  const byType = new Map();
  for (const item of exceptions) {
    if (!byType.has(item.exceptionType)) byType.set(item.exceptionType, []);
    byType.get(item.exceptionType).push(item);
  }

  return [...byType.entries()].flatMap(([exceptionType, items]) => {
    const catalog = exceptionCatalog[exceptionType];
    return items.slice(0, 4).map((item, index) => ({
      id: `CASE-${exceptionType}-${index + 1}`,
      exceptionType,
      title: `${catalog.label} pattern for ${item.market}`,
      market: item.market,
      process: catalog.process,
      lifecycleSummary: `${item.tradeId} shows ${item.exceptionLabel} with ${item.ageDays} days of ageing and risk score ${item.riskScore}.`,
      resolutionSummary: `Route to ${item.queue}, collect ordered TradeStore audit evidence, and approve any external action through the agent workflow.`,
      outcome: "RESOLVED_PATTERN",
      resolutionTimeHours: Math.max(2, Math.round(item.operatorMinutes / 20)),
      confidence: 0.78
    }));
  });
}

async function insertMany(collection, docs, batchSize = 1000) {
  for (let index = 0; index < docs.length; index += batchSize) {
    await collection.insertMany(docs.slice(index, index + batchSize), { ordered: false });
  }
}

async function dropCollectionIfExists(db, name) {
  try {
    await db.collection(name).drop();
  } catch (error) {
    if (error.codeName !== "NamespaceNotFound") throw error;
  }
}

async function createTradeEventTimeSeriesCollection(db) {
  await db.createCollection("trade_event_timeseries", {
    timeseries: {
      timeField: "timestamp",
      metaField: "metadata",
      granularity: "hours"
    }
  });
}

async function seedTradeEventTimeSeries(db) {
  const cursor = db.collection("trade_events").find({}, { projection: { _id: 0 } });
  let batch = [];
  let count = 0;

  for await (const event of cursor) {
    batch.push(eventToTimeSeriesMeasurement(event));
    if (batch.length >= 1000) {
      await db.collection("trade_event_timeseries").insertMany(batch, { ordered: false });
      count += batch.length;
      batch = [];
    }
  }

  if (batch.length) {
    await db.collection("trade_event_timeseries").insertMany(batch, { ordered: false });
    count += batch.length;
  }

  return count;
}

async function createSearchIndexIfPossible(collection, indexSpec) {
  try {
    const existing = await collection.listSearchIndexes().toArray();
    if (existing.some((index) => index.name === indexSpec.name)) {
      console.log(`${collection.collectionName}.${indexSpec.name}: already exists`);
      return;
    }
    await collection.createSearchIndex(indexSpec);
    console.log(`${collection.collectionName}.${indexSpec.name}: creation requested`);
  } catch (error) {
    console.warn(`${collection.collectionName}.${indexSpec.name}: skipped (${error.message})`);
  }
}

function vectorIndex(name, dimensions, filters = []) {
  return {
    name,
    type: "vectorSearch",
    definition: {
      fields: [
        {
          type: "vector",
          path: "embedding",
          numDimensions: dimensions,
          similarity: "cosine"
        },
        ...filters.map((fieldPath) => ({ type: "filter", path: fieldPath }))
      ]
    }
  };
}

async function seedEvents(db, auditPath, selectedRefs) {
  const collection = db.collection("trade_events");
  const sequenceByTrade = new Map();
  let eventCount = 0;
  let batch = [];

  const flush = async () => {
    if (!batch.length) return;
    await collection.insertMany(batch, { ordered: false });
    batch = [];
  };

  await eachCsvRow(auditPath, async (row) => {
    const tradeId = clean(row["OUR REFERENCE"]);
    if (!selectedRefs.has(tradeId)) return;
    const next = (sequenceByTrade.get(tradeId) || 0) + 1;
    sequenceByTrade.set(tradeId, next);
    const process = processParts(row["PROCESS NAME"]);
    const timestamp = parseDate(row.DATE, row.TIME);
    const operationalStatus = eventOperationalStatus(row);
    const status = upper(row["STATUS AFTER"], "UNKNOWN");
    batch.push({
      id: `${tradeId}-AUD-${String(next).padStart(5, "0")}`,
      tradeId,
      timestamp,
      source: process.source,
      type: process.type,
      status,
      operationalStatus,
      requiresAttention: operationalStatus !== "OK",
      summary: buildAuditSummary(row),
      payload: {
        date: row.DATE,
        time: row.TIME,
        userId: clean(row["USER ID"]),
        processName: clean(row["PROCESS NAME"]),
        statusAfter: clean(row["STATUS AFTER"]),
        reasonCodeAfter: clean(row["REASON CODE AFTER"]),
        matchingResultAfter: clean(row["MATCHING RESULT AFTER"]),
        pendingCallAndCancelAfter: clean(row["PENDING CALL AND CANCEL AFTER"]),
        flag: clean(row.FLAG)
      },
      sourceSystem: "DEMO_SOURCE"
    });
    eventCount += 1;
    if (batch.length >= 1000) await flush();
  });

  await flush();
  return eventCount;
}

async function main() {
  loadEnv(path.resolve(process.cwd(), ".env"));
  const dryRun = process.argv.includes("--dry-run");
  const dbName = process.env.MONGODB_DB || "tradestore_team_demo";
  const dataDir = process.env.SEED_DATA_DIR
    ? path.resolve(process.env.SEED_DATA_DIR)
    : DEFAULT_DATA_DIR;
  const instructionsPath = path.join(dataDir, process.env.SEED_INSTRUCTIONS_FILE || "instructions.csv");
  const auditPath = path.join(dataDir, process.env.SEED_AUDIT_FILE || "audit-trail.csv");
  const tradeLimit = Number(process.env.SEED_TRADE_LIMIT || 4000);
  const eventLimit = Number(process.env.SEED_EVENT_LIMIT || 250000);

  console.log(`Reading TradeStore instruction file from ${instructionsPath}`);
  const instructions = await readInstructions(instructionsPath);
  console.log(`Loaded ${instructions.length} TradeStore instructions.`);

  console.log(`Profiling TradeStore audit trail from ${auditPath}`);
  const auditStats = await profileAudit(auditPath);
  console.log(`Profiled ${auditStats.auditRows} audit events.`);

  const { selectedRefs, selectedRows, estimatedEvents } = selectRows(instructions, auditStats, tradeLimit, eventLimit);
  const trades = selectedRows.map((row) => buildTrade(row, auditStats.byRef.get(row["OUR REFERENCE"]), auditStats.maxTimestamp));
  const exceptions = trades.map((trade) => buildException(trade, auditStats.maxTimestamp)).filter(Boolean);
  let knowledgeChunks = buildKnowledgeChunks();
  let resolvedCases = buildResolvedCases(exceptions);

  console.log(`Selected ${trades.length} sample TradeStore trades with about ${estimatedEvents} audit events for the workshop dataset.`);
  console.log(`${exceptions.length} trades have non-OK or action-required signals.`);

  if (!trades.length || !estimatedEvents) throw new Error("No matching trades/events found in the input CSV files.");
  if (new Set(trades.map((trade) => trade.id)).size !== trades.length) throw new Error("Duplicate trade IDs in the seed selection.");
  if (dryRun) {
    console.log(JSON.stringify({ dryRun: true, trades: trades.length, events: estimatedEvents, exceptions: exceptions.length,
      knowledgeChunks: knowledgeChunks.length, resolvedCases: resolvedCases.length,
      sampleTradeId: trades[0].id, sources: "Input CSV files only; no database or AI request was made." }, null, 2));
    return;
  }
  const uri = requireEnv("MONGODB_URI");
  requireEnv("MONGODB_DB");
  if (["admin", "config", "local"].includes(dbName)) throw new Error("Use a dedicated demo database.");

  console.log("Generating VoyageAI embeddings for RAG collections...");
  let dimensions = 0;
  try {
    knowledgeChunks = await embedDocuments(knowledgeChunks, textForKnowledgeChunk, { inputType: "document" });
    resolvedCases = await embedDocuments(resolvedCases, textForResolvedCase, { inputType: "document" });
    dimensions = knowledgeChunks[0]?.embedding?.length || resolvedCases[0]?.embedding?.length || 0;
    if (!dimensions) throw new Error("No embeddings were generated.");
    console.log(`Embeddings generated with ${dimensions} dimensions.`);
  } catch (error) {
    console.warn(`VoyageAI embedding skipped: ${error.message}`);
    console.warn("Atlas will still be seeded with operational data. Vector indexes require valid VoyageAI access.");
  }

  const client = new MongoClient(uri);
  await client.connect();
  const db = client.db(dbName);

  const seedCollections = ["trades", "trade_events", "trade_event_timeseries", "exceptions", "resolved_cases", "knowledge_chunks", "agent_actions"];
  try {
    const occupied = [];
    for (const name of seedCollections) {
      if (await db.collection(name).findOne({}, { projection: { _id: 1 } })) occupied.push(name);
    }
    if (occupied.length && process.env.SEED_REPLACE_DATA !== "true") {
      throw new Error("Target collections already contain data. To replace only the demo collections, explicitly set SEED_REPLACE_DATA=true in your environment. Existing data was not changed.");
    }
    for (const name of seedCollections) {
      await dropCollectionIfExists(db, name);
      console.log(`${name}: dropped`);
    }

    await createTradeEventTimeSeriesCollection(db);
    console.log("trade_event_timeseries: time series collection created");

    await insertMany(db.collection("trades"), trades);
    await insertMany(db.collection("exceptions"), exceptions);
    await insertMany(db.collection("knowledge_chunks"), knowledgeChunks);
    await insertMany(db.collection("resolved_cases"), resolvedCases);
    await db.collection("agent_actions").insertOne({
      id: "SEED-MARKER",
      seededAt: new Date().toISOString(),
      note: "Collection initialized for workshop operator approvals."
    });
    await db.collection("agent_actions").deleteOne({ id: "SEED-MARKER" });

    const insertedEvents = await seedEvents(db, auditPath, selectedRefs);
    const insertedTimeSeriesEvents = await seedTradeEventTimeSeries(db);
    console.log(`trade_events: ${insertedEvents} sample TradeStore audit events inserted.`);
    console.log(`trade_event_timeseries: ${insertedTimeSeriesEvents} event measurements inserted.`);

    await db.collection("trades").createIndexes([
      { key: { tradeId: 1 }, unique: true },
      { key: { id: 1 }, unique: true },
      { key: { status: 1, riskScore: -1 } },
      { key: { operationalStatus: 1, riskScore: -1 } },
      { key: { market: 1, exceptionType: 1 } },
      { key: { client: 1, tradeDate: -1 } },
      { key: { "sourceInstruction.reasonCode": 1, "sourceInstruction.matchingResult": 1 } }
    ]);
    await db.collection("trade_events").createIndexes([
      { key: { id: 1 }, unique: true },
      { key: { tradeId: 1, timestamp: 1 } },
      { key: { source: 1, type: 1 } },
      { key: { status: 1, timestamp: -1 } },
      { key: { operationalStatus: 1, timestamp: -1 } },
      { key: { requiresAttention: 1, timestamp: -1 } },
      { key: { "payload.reasonCodeAfter": 1, "payload.matchingResultAfter": 1 } }
    ]);
    await db.collection("trade_event_timeseries").createIndexes([
      { key: { "metadata.tradeId": 1, timestamp: 1 } },
      { key: { "metadata.sourceSystem": 1, timestamp: -1 } },
      { key: { source: 1, type: 1, timestamp: -1 } },
      { key: { requiresAttention: 1, timestamp: -1 } },
      { key: { processName: 1, timestamp: -1 } }
    ]);
    await db.collection("exceptions").createIndexes([
      { key: { tradeId: 1 }, unique: true },
      { key: { exceptionType: 1, market: 1, riskScore: -1 } }
    ]);
    await db.collection("resolved_cases").createIndexes([
      { key: { exceptionType: 1, market: 1 } }
    ]);
    await db.collection("knowledge_chunks").createIndexes([
      { key: { "metadata.exceptionType": 1, "metadata.process": 1 } }
    ]);

    if (dimensions) {
      await createSearchIndexIfPossible(
        db.collection("knowledge_chunks"),
        vectorIndex("knowledge_vector_index", dimensions, [
          "type",
          "metadata.process",
          "metadata.exceptionType",
          "metadata.system"
        ])
      );
      await createSearchIndexIfPossible(
        db.collection("resolved_cases"),
        vectorIndex("resolved_cases_vector_index", dimensions, [
          "exceptionType",
          "market",
          "process",
          "outcome"
        ])
      );
    } else {
      console.log("Vector Search index creation skipped because embeddings are unavailable.");
    }

  } finally {
    await client.close();
  }
  console.log(`Seeded ${dbName} with sample TradeStore data${dimensions ? " and VoyageAI embeddings" : ""}.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
