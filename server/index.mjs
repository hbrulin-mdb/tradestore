import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MongoClient } from "mongodb";
import { answerAssistant, approveAgentAction, generateReport, investigateTrade } from "./ai-service.mjs";
import { loadEnv } from "./env.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const publicDir = path.join(root, "public");

loadEnv(path.join(root, ".env"));

if (process.env.DEMO_MODE && process.env.DEMO_MODE !== "atlas") {
  throw new Error("This reusable demo requires DEMO_MODE=atlas. All business data must come from MongoDB.");
}
process.env.DEMO_MODE = "atlas";
if (!process.env.MONGODB_URI || !process.env.MONGODB_DB) {
  throw new Error("Configure MONGODB_URI and MONGODB_DB in your own .env before starting this demo.");
}

const port = Number(process.env.PORT || 4173);
const host = process.env.HOST || "127.0.0.1";
let atlasClientPromise = null;

async function getAtlasDb() {
  if (!process.env.MONGODB_URI) {
    throw new Error("MONGODB_URI is required for Atlas mode.");
  }
  if (!atlasClientPromise) {
    const client = new MongoClient(process.env.MONGODB_URI);
    atlasClientPromise = client.connect()
      .then(() => client)
      .catch((error) => {
        atlasClientPromise = null;
        throw error;
      });
  }
  const client = await atlasClientPromise;
  return client.db(process.env.MONGODB_DB || "tradestore_team_demo");
}

function sendJson(res, payload, status = 200) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(payload, null, 2));
}

function sendError(res, error) {
  sendJson(res, {
    error: error.message || "Unexpected error"
  }, error.status || 500);
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) {
        reject(new Error("Request body too large."));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!body) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch (error) {
        error.status = 400;
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function tradeIdFromText(text) {
  return String(text || "").match(/\b(?:DEMO-\d+|A[A-Z0-9]{9,24})\b/i)?.[0]?.toUpperCase() || "";
}

function regexFor(text) {
  return new RegExp(String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
}

function compactProjection() {
  return { projection: { _id: 0 } };
}

function buildTradeFindQuery(url) {
  const query = url.searchParams.get("q")?.trim() || "";
  const status = url.searchParams.get("status") || "ALL";
  const market = url.searchParams.get("market") || "ALL";
  const exceptionsOnly = url.searchParams.get("exceptionsOnly") === "true";
  const match = {};

  if (status !== "ALL") match.status = status;
  if (market !== "ALL") match.market = market;
  if (exceptionsOnly) match.exceptionType = { $ne: null };
  if (query) {
    const regex = regexFor(query);
    match.$or = [
      { id: regex },
      { tradeId: regex },
      { client: regex },
      { market: regex },
      { isin: regex },
      { securityName: regex },
      { exceptionLabel: regex },
      { currentQueue: regex },
      { "sourceInstruction.reasonCode": regex },
      { "sourceInstruction.matchingResult": regex }
    ];
  }

  return match;
}

function buildEventFindQuery(url) {
  const query = url.searchParams.get("q")?.trim() || "";
  const tradeId = url.searchParams.get("tradeId") || "ALL";
  const source = url.searchParams.get("source") || "ALL";
  const process = url.searchParams.get("process") || "ALL";
  const status = url.searchParams.get("status") || "ALL";
  const type = url.searchParams.get("type") || "ALL";
  const start = url.searchParams.get("start") || "";
  const end = url.searchParams.get("end") || "";
  const match = {};

  if (tradeId !== "ALL") match.tradeId = tradeId;
  if (source !== "ALL") match.source = source;
  if (process !== "ALL") match["payload.processName"] = process;
  if (status !== "ALL") match.status = status;
  if (type !== "ALL") match.type = type;
  if (start || end) {
    match.timestamp = {};
    if (start) match.timestamp.$gte = start;
    if (end) match.timestamp.$lte = end;
  }
  if (query) {
    const explicitTradeId = tradeIdFromText(query);
    const regex = regexFor(query);
    match.$or = [
      { id: regex },
      { tradeId: explicitTradeId || regex },
      { source: regex },
      { type: regex },
      { status: regex },
      { summary: regex },
      { "payload.processName": regex },
      { "payload.statusAfter": regex },
      { "payload.reasonCodeAfter": regex },
      { "payload.matchingResultAfter": regex }
    ];
  }

  return match;
}

function buildDashboardFilters(url) {
  const market = url.searchParams.get("market") || "ALL";
  const status = url.searchParams.get("status") || "ALL";
  const start = url.searchParams.get("start") || "";
  const end = url.searchParams.get("end") || "";
  const tradeMatch = {};
  const eventMatch = {};

  if (market !== "ALL") tradeMatch.market = market;
  if (status !== "ALL") tradeMatch.status = status;
  if (start || end) {
    tradeMatch.tradeDate = {};
    eventMatch.timestamp = {};
    if (start) {
      tradeMatch.tradeDate.$gte = start;
      eventMatch.timestamp.$gte = start;
    }
    if (end) {
      tradeMatch.tradeDate.$lte = end;
      eventMatch.timestamp.$lte = end;
    }
  }

  return { tradeMatch, eventMatch };
}

function settlementClassificationStages() {
  const manualSettlement = {
    $or: [
      { $ne: ["$exceptionType", null] },
      { $gt: [{ $ifNull: ["$operatorMinutes", 0] }, 15] },
      { $in: ["$operationalStatus", ["EXCEPTION", "AT_RISK", "BREACHED"]] }
    ]
  };
  const cancellationSignal = {
    $or: [
      { $in: [{ $ifNull: ["$sourceInstruction.reasonCode", ""] }, ["REJT", "FCAN", "CANC"]] },
      { $in: [{ $ifNull: ["$latestAuditState.reasonCodeAfter", ""] }, ["REJT", "FCAN", "CANC"]] },
      { $in: [{ $ifNull: ["$latestAuditState.pendingCallAndCancelAfter", ""] }, ["CRJT", "CANC"]] }
    ]
  };
  const lackSignal = {
    $or: [
      { $eq: [{ $ifNull: ["$sourceInstruction.reasonCode", ""] }, "LACK"] },
      { $eq: [{ $ifNull: ["$latestAuditState.reasonCodeAfter", ""] }, "LACK"] }
    ]
  };
  const matchingIssue = {
    $and: [
      { $ne: [{ $ifNull: ["$sourceInstruction.matchingResult", ""] }, ""] },
      { $not: [{ $in: [{ $ifNull: ["$sourceInstruction.matchingResult", ""] }, ["YESO", "NONE"]] }] }
    ]
  };

  return [
    {
      $addFields: {
        manualSettlement
      }
    },
    {
      $addFields: {
        settlementMode: {
          $cond: ["$manualSettlement", "Manual intervention", "Automatic / STP"]
        },
        manualOutcome: {
          $switch: {
            branches: [
              { case: { $and: ["$manualSettlement", { $eq: ["$status", "SETT"] }] }, then: "Repaired / settled" },
              { case: { $and: ["$manualSettlement", cancellationSignal] }, then: "Cancel / reject signal" },
              { case: { $and: ["$manualSettlement", lackSignal] }, then: "Lack / resource issue" },
              { case: { $and: ["$manualSettlement", matchingIssue] }, then: "Matching issue" },
              { case: { $and: ["$manualSettlement", { $eq: ["$status", "CAND"] }] }, then: "CAND current status" }
            ],
            default: {
              $cond: ["$manualSettlement", "Other repair-required", "Automatic / STP"]
            }
          }
        }
      }
    }
  ];
}

async function summarizeAtlas(url = new URL("http://localhost/")) {
  const db = await getAtlasDb();
  const { tradeMatch, eventMatch } = buildDashboardFilters(url);
  const filteredTrades = await db.collection("trades")
    .find(tradeMatch, { projection: { _id: 0, id: 1 } })
    .toArray();
  const filteredTradeIds = filteredTrades.map((trade) => trade.id);
  const scopedEventMatch = { ...eventMatch };
  const scopedExceptionMatch = {};
  if (Object.keys(tradeMatch).length) {
    if (!filteredTradeIds.length) {
      scopedEventMatch.tradeId = { $in: [] };
      scopedExceptionMatch.tradeId = { $in: [] };
    } else {
      scopedEventMatch.tradeId = { $in: filteredTradeIds };
      scopedExceptionMatch.tradeId = { $in: filteredTradeIds };
    }
  }

  const [kpiRows, exceptionCount, byMarket, byException, statusMix, channelLoad, platformLoad, eventTrend, processPressure, settlementHandling, manualSettlementOutcomes, statuses, markets] = await Promise.all([
    db.collection("trades").aggregate([
      { $match: tradeMatch },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          settled: { $sum: { $cond: [{ $eq: ["$status", "SETT"] }, 1, 0] } },
          automationCandidates: { $sum: { $cond: ["$automationCandidate", 1, 0] } },
          atRisk: { $sum: { $cond: [{ $in: ["$operationalStatus", ["AT_RISK", "BREACHED"]] }, 1, 0] } },
          operatorMinutes: { $sum: "$operatorMinutes" }
        }
      }
    ]).toArray(),
    db.collection("exceptions").countDocuments(scopedExceptionMatch),
    db.collection("trades").aggregate([
      { $match: tradeMatch },
      {
        $group: {
          _id: "$market",
          trades: { $sum: 1 },
          exceptions: { $sum: { $cond: [{ $ne: ["$exceptionType", null] }, 1, 0] } },
          automationCandidates: { $sum: { $cond: ["$automationCandidate", 1, 0] } }
        }
      },
      { $sort: { exceptions: -1, trades: -1 } },
      { $limit: 12 },
      { $project: { _id: 0, market: "$_id", trades: 1, exceptions: 1, automationCandidates: 1 } }
    ]).toArray(),
    db.collection("exceptions").aggregate([
      { $match: scopedExceptionMatch },
      {
        $group: {
          _id: { code: "$exceptionType", label: "$exceptionLabel" },
          count: { $sum: 1 },
          avgAgeDays: { $avg: "$ageDays" }
        }
      },
      { $sort: { count: -1 } },
      { $project: { _id: 0, code: "$_id.code", label: "$_id.label", count: 1, avgAgeDays: { $round: ["$avgAgeDays", 0] } } }
    ]).toArray(),
    db.collection("trades").aggregate([
      { $match: tradeMatch },
      { $group: { _id: "$status", count: { $sum: 1 }, operatorMinutes: { $sum: "$operatorMinutes" } } },
      { $sort: { count: -1, _id: 1 } },
      { $project: { _id: 0, status: "$_id", count: 1, operatorHours: { $round: [{ $divide: ["$operatorMinutes", 60] }, 0] } } }
    ]).toArray(),
    db.collection("trades").aggregate([
      { $match: tradeMatch },
      {
        $group: {
          _id: "$sourceInstruction.mediaIn",
          trades: { $sum: 1 },
          exceptions: { $sum: { $cond: [{ $ne: ["$exceptionType", null] }, 1, 0] } },
          automationCandidates: { $sum: { $cond: ["$automationCandidate", 1, 0] } },
          operatorMinutes: { $sum: "$operatorMinutes" }
        }
      },
      { $sort: { trades: -1, _id: 1 } },
      { $limit: 10 },
      { $project: { _id: 0, channel: { $ifNull: ["$_id", "UNKNOWN"] }, trades: 1, exceptions: 1, automationCandidates: 1, operatorHours: { $round: [{ $divide: ["$operatorMinutes", 60] }, 0] } } }
    ]).toArray(),
    db.collection("trades").aggregate([
      { $match: tradeMatch },
      {
        $group: {
          _id: "$sourceInstruction.settlementPlatform",
          trades: { $sum: 1 },
          exceptions: { $sum: { $cond: [{ $ne: ["$exceptionType", null] }, 1, 0] } },
          operatorMinutes: { $sum: "$operatorMinutes" }
        }
      },
      { $sort: { trades: -1, _id: 1 } },
      { $project: { _id: 0, platform: { $ifNull: ["$_id", "UNKNOWN"] }, trades: 1, exceptions: 1, operatorHours: { $round: [{ $divide: ["$operatorMinutes", 60] }, 0] } } }
    ]).toArray(),
    db.collection("trade_events").aggregate([
      { $match: scopedEventMatch },
      {
        $group: {
          _id: { $substr: ["$timestamp", 0, 10] },
          events: { $sum: 1 },
          nonOkEvents: { $sum: { $cond: ["$requiresAttention", 1, 0] } }
        }
      },
      { $sort: { _id: 1 } },
      { $project: { _id: 0, day: "$_id", events: 1, nonOkEvents: 1 } }
    ]).toArray(),
    db.collection("trade_events").aggregate([
      { $match: { ...scopedEventMatch, requiresAttention: true } },
      {
        $group: {
          _id: {
            $cond: [
              { $in: ["$payload.processName", [null, ""]] },
              "$type",
              "$payload.processName"
            ]
          },
          nonOkEvents: { $sum: 1 },
          trades: { $addToSet: "$tradeId" }
        }
      },
      { $sort: { nonOkEvents: -1, _id: 1 } },
      { $limit: 8 },
      { $project: { _id: 0, process: "$_id", nonOkEvents: 1, impactedTrades: { $size: "$trades" } } }
    ]).toArray(),
    db.collection("trades").aggregate([
      { $match: tradeMatch },
      ...settlementClassificationStages(),
      {
        $group: {
          _id: {
            mode: "$settlementMode",
            sortOrder: { $cond: ["$manualSettlement", 2, 1] }
          },
          trades: { $sum: 1 },
          settled: { $sum: { $cond: [{ $eq: ["$status", "SETT"] }, 1, 0] } },
          exceptions: { $sum: { $cond: [{ $ne: ["$exceptionType", null] }, 1, 0] } },
          operatorMinutes: { $sum: "$operatorMinutes" }
        }
      },
      { $sort: { "_id.sortOrder": 1 } },
      {
        $project: {
          _id: 0,
          mode: "$_id.mode",
          trades: 1,
          settled: 1,
          exceptions: 1,
          operatorHours: { $round: [{ $divide: ["$operatorMinutes", 60] }, 0] }
        }
      }
    ]).toArray(),
    db.collection("trades").aggregate([
      { $match: tradeMatch },
      ...settlementClassificationStages(),
      { $match: { manualSettlement: true } },
      {
        $group: {
          _id: "$manualOutcome",
          trades: { $sum: 1 },
          settled: { $sum: { $cond: [{ $eq: ["$status", "SETT"] }, 1, 0] } },
          statuses: { $addToSet: "$status" },
          exceptionTypes: { $addToSet: "$exceptionType" },
          operatorMinutes: { $sum: "$operatorMinutes" }
        }
      },
      { $sort: { trades: -1, _id: 1 } },
      {
        $project: {
          _id: 0,
          outcome: "$_id",
          trades: 1,
          settled: 1,
          statuses: {
            $filter: {
              input: "$statuses",
              as: "status",
              cond: { $ne: ["$$status", null] }
            }
          },
          exceptionTypes: {
            $filter: {
              input: "$exceptionTypes",
              as: "exceptionType",
              cond: { $ne: ["$$exceptionType", null] }
            }
          },
          operatorHours: { $round: [{ $divide: ["$operatorMinutes", 60] }, 0] }
        }
      }
    ]).toArray(),
    db.collection("trades").distinct("status"),
    db.collection("trades").distinct("market")
  ]);

  const kpis = kpiRows[0] || {};
  const total = kpis.total || 0;
  const settled = kpis.settled || 0;
  const automaticSettlement = settlementHandling.find((item) => item.mode === "Automatic / STP") || {};
  const manualSettlement = settlementHandling.find((item) => item.mode === "Manual intervention") || {};
  return {
    generatedAt: new Date().toISOString(),
    kpis: {
      total,
      settled,
      exceptionCount,
      settlementRate: total ? Math.round((settled / total) * 1000) / 10 : 0,
      automaticSettlements: automaticSettlement.trades || 0,
      manualSettlements: manualSettlement.trades || 0,
      automationCandidates: kpis.automationCandidates || 0,
      operatorHours: Math.round((kpis.operatorMinutes || 0) / 60),
      atRisk: kpis.atRisk || 0,
      syntheticDailyStructuredDataGb: null,
      syntheticWeeklyMessagesBn: null
    },
    byMarket,
    byException,
    statusMix,
    channelLoad,
    platformLoad,
    eventTrend,
    processPressure,
    settlementHandling: {
      modes: settlementHandling,
      manualOutcomes: manualSettlementOutcomes
    },
    statuses: statuses.filter(Boolean).sort(),
    markets: markets.filter(Boolean).sort()
  };
}

async function filterAtlasTrades(url) {
  const db = await getAtlasDb();
  const limit = Math.min(Number(url.searchParams.get("limit") || 80), 250);
  return db.collection("trades")
    .find(buildTradeFindQuery(url), compactProjection())
    .sort({ riskScore: -1, tradeDate: -1 })
    .limit(limit)
    .toArray();
}

async function filterAtlasExceptions(url) {
  const db = await getAtlasDb();
  const limit = Math.min(Number(url.searchParams.get("limit") || 120), 250);
  const tradeId = url.searchParams.get("tradeId")?.trim().toUpperCase() || "";
  const match = tradeId ? { tradeId } : {};
  return db.collection("exceptions")
    .find(match, compactProjection())
    .sort({ riskScore: -1, ageDays: -1 })
    .limit(limit)
    .toArray();
}

async function getAtlasTradeDetails(tradeId) {
  const db = await getAtlasDb();
  const lookupId = String(tradeId || "").trim().toUpperCase();
  const trade = await db.collection("trades").findOne({
    $or: [
      { id: lookupId },
      { tradeId: lookupId }
    ]
  }, compactProjection());
  if (!trade) return null;
  const canonicalTradeId = trade.id || trade.tradeId || lookupId;
  const [events, agentActions] = await Promise.all([
    db.collection("trade_events").find({ tradeId: canonicalTradeId }, compactProjection()).sort({ timestamp: 1 }).limit(5000).toArray(),
    db.collection("agent_actions").find({ tradeId: canonicalTradeId }, compactProjection()).sort({ approvedAt: -1 }).toArray()
  ]);
  return { trade, events, agentActions };
}

async function filterAtlasEvents(url) {
  const db = await getAtlasDb();
  const limit = Math.min(Number(url.searchParams.get("limit") || 80), 250);
  const settlementPlatform = url.searchParams.get("settlementPlatform") || "ALL";
  const mediaIn = url.searchParams.get("mediaIn") || "ALL";
  const match = buildEventFindQuery(url);
  const tradeFind = {};
  if (settlementPlatform !== "ALL") tradeFind["sourceInstruction.settlementPlatform"] = settlementPlatform;
  if (mediaIn !== "ALL") tradeFind["sourceInstruction.mediaIn"] = mediaIn;
  let preloadedTrades = null;
  if (Object.keys(tradeFind).length) {
    preloadedTrades = await db.collection("trades")
      .find(tradeFind, { projection: { _id: 0, id: 1, status: 1, operationalStatus: 1, exceptionType: 1 } })
      .toArray();
    const scopedTradeIds = preloadedTrades.map((trade) => trade.id);
    const explicitTradeId = url.searchParams.get("tradeId") || "ALL";
    if (!scopedTradeIds.length || (explicitTradeId !== "ALL" && !scopedTradeIds.includes(explicitTradeId))) {
      return [];
    }
    if (explicitTradeId === "ALL") match.tradeId = { $in: scopedTradeIds };
  }

  const events = await db.collection("trade_events")
    .find(match, compactProjection())
    .sort({ timestamp: -1 })
    .limit(limit)
    .toArray();

  const tradeIds = [...new Set(events.map((event) => event.tradeId))];
  const trades = preloadedTrades || await db.collection("trades")
    .find({ id: { $in: tradeIds } }, { projection: { _id: 0, id: 1, status: 1, operationalStatus: 1, exceptionType: 1 } })
    .toArray();
  const tradesById = Object.fromEntries(trades.map((trade) => [trade.id, trade]));
  return events.map((event) => ({
    ...event,
    tradeStatus: tradesById[event.tradeId]?.status || "UNKNOWN",
    tradeOperationalStatus: tradesById[event.tradeId]?.operationalStatus || null,
    tradeExceptionType: tradesById[event.tradeId]?.exceptionType || null
  }));
}

async function getAtlasEventFacets() {
  const db = await getAtlasDb();
  const [sourceCounts, processCounts, settlementPlatformCounts, mediaInCounts, statuses, types] = await Promise.all([
    db.collection("trade_events").aggregate([
      { $match: { source: { $nin: [null, ""] } } },
      { $group: { _id: "$source", count: { $sum: 1 } } },
      { $sort: { count: -1, _id: 1 } },
      { $project: { _id: 0, value: "$_id", count: 1 } }
    ]).toArray(),
    db.collection("trade_events").aggregate([
      { $match: { "payload.processName": { $nin: [null, ""] } } },
      { $group: { _id: "$payload.processName", count: { $sum: 1 } } },
      { $sort: { count: -1, _id: 1 } },
      { $project: { _id: 0, value: "$_id", count: 1 } }
    ]).toArray(),
    db.collection("trades").aggregate([
      { $match: { "sourceInstruction.settlementPlatform": { $nin: [null, ""] } } },
      { $group: { _id: "$sourceInstruction.settlementPlatform", count: { $sum: 1 } } },
      { $sort: { count: -1, _id: 1 } },
      { $project: { _id: 0, value: "$_id", count: 1 } }
    ]).toArray(),
    db.collection("trades").aggregate([
      { $match: { "sourceInstruction.mediaIn": { $nin: [null, ""] } } },
      { $group: { _id: "$sourceInstruction.mediaIn", count: { $sum: 1 } } },
      { $sort: { count: -1, _id: 1 } },
      { $project: { _id: 0, value: "$_id", count: 1 } }
    ]).toArray(),
    db.collection("trade_events").distinct("status"),
    db.collection("trade_events").distinct("type")
  ]);
  return {
    sourceCounts,
    processCounts,
    settlementPlatformCounts,
    mediaInCounts,
    sources: sourceCounts.map((item) => item.value),
    statuses: statuses.filter(Boolean).sort(),
    types: types.filter(Boolean).sort()
  };
}

async function buildAtlasAuditPackage(tradeId) {
  const db = await getAtlasDb();
  const [trade, summaryRows, sourceBreakdown, events] = await Promise.all([
    db.collection("trades").findOne({ id: tradeId }, compactProjection()),
    db.collection("trade_events").aggregate([
      { $match: { tradeId } },
      {
        $group: {
          _id: "$tradeId",
          eventCount: { $sum: 1 },
          sources: { $addToSet: "$source" },
          exceptionEventCount: { $sum: { $cond: ["$requiresAttention", 1, 0] } },
          firstEventAt: { $min: "$timestamp" },
          lastEventAt: { $max: "$timestamp" }
        }
      }
    ]).toArray(),
    db.collection("trade_events").aggregate([
      { $match: { tradeId } },
      {
        $group: {
          _id: "$source",
          events: { $sum: 1 },
          nonOkEvents: { $sum: { $cond: ["$requiresAttention", 1, 0] } }
        }
      },
      { $sort: { _id: 1 } }
    ]).toArray(),
    db.collection("trade_events").find({ tradeId }, compactProjection()).sort({ timestamp: 1, id: 1 }).limit(5000).toArray()
  ]);

  if (!trade) {
    const error = new Error(`Trade ${tradeId} was not found.`);
    error.status = 404;
    throw error;
  }

  const summary = summaryRows[0] || {};
  return {
    tradeId,
    generatedAt: new Date().toISOString(),
    trade,
    summary: {
      eventCount: summary.eventCount || 0,
      sourceCount: summary.sources?.length || 0,
      sources: summary.sources || [],
      exceptionEventCount: summary.exceptionEventCount || 0,
      firstEventAt: summary.firstEventAt,
      lastEventAt: summary.lastEventAt,
      currentStatus: trade.status,
      sourceBreakdown
    },
    controls: [],
    events
  };
}

async function addAtlasUseCaseEvent(payload) {
  const details = await getAtlasTradeDetails(payload.tradeId);
  if (!details?.trade) {
    const error = new Error(`Trade ${payload.tradeId} was not found.`);
    error.status = 404;
    throw error;
  }

  const result = await addUseCaseEvent(payload, {
    trades: [details.trade],
    events: details.events,
    exceptions: [],
    resolvedCases: [],
    knowledgeChunks: [],
    agentActions: details.agentActions
  });
  const db = await getAtlasDb();
  await db.collection("trades").updateOne(
    { id: details.trade.id },
    { $inc: { eventCount: 1 }, $set: { lastEventAt: result.event.timestamp } }
  );
  return result;
}

async function loadAtlasInvestigationData(tradeId) {
  const details = await getAtlasTradeDetails(tradeId);
  if (!details?.trade) {
    const error = new Error(`Trade ${tradeId} was not found.`);
    error.status = 404;
    throw error;
  }
  const db = await getAtlasDb();
  const [resolvedCases, knowledgeChunks] = await Promise.all([
    db.collection("resolved_cases").find({}, compactProjection()).limit(80).toArray(),
    db.collection("knowledge_chunks").find({}, compactProjection()).limit(80).toArray()
  ]);
  return {
    trades: [details.trade],
    events: details.events,
    exceptions: [],
    resolvedCases,
    knowledgeChunks,
    agentActions: details.agentActions
  };
}

async function loadAtlasAssistantData(payload = {}) {
  const question = String(payload.question || "");
  const explicitTradeId = tradeIdFromText(question);
  const db = await getAtlasDb();
  if (explicitTradeId) {
    const scoped = await loadAtlasInvestigationData(explicitTradeId);
    scoped.exceptions = await db.collection("exceptions").find({ tradeId: explicitTradeId }, compactProjection()).toArray();
    return scoped;
  }

  const normalized = question.toLowerCase();
  const tradeMatch = normalized.includes("agent") || normalized.includes("automat")
    ? { automationCandidate: true }
    : normalized.includes("tax")
      ? { exceptionType: "MISSING_TAX_ENRICHMENT" }
      : { $or: [{ operationalStatus: { $in: ["BREACHED", "AT_RISK", "EXCEPTION"] } }, { exceptionType: { $ne: null } }] };
  const trades = await db.collection("trades").find(tradeMatch, compactProjection()).sort({ riskScore: -1 }).limit(80).toArray();
  const tradeIds = trades.map((trade) => trade.id);
  const [events, exceptions, resolvedCases, knowledgeChunks, agentActions] = await Promise.all([
    db.collection("trade_events").find({ tradeId: { $in: tradeIds }, requiresAttention: true }, compactProjection()).sort({ timestamp: -1 }).limit(300).toArray(),
    db.collection("exceptions").find({ tradeId: { $in: tradeIds } }, compactProjection()).toArray(),
    db.collection("resolved_cases").find({}, compactProjection()).limit(80).toArray(),
    db.collection("knowledge_chunks").find({}, compactProjection()).limit(80).toArray(),
    db.collection("agent_actions").find({ tradeId: { $in: tradeIds } }, compactProjection()).toArray()
  ]);
  return { trades, events, exceptions, resolvedCases, knowledgeChunks, agentActions };
}

async function loadAtlasReportData(payload = {}) {
  const db = await getAtlasDb();
  const market = payload.market || "ALL";
  const status = payload.status || "ALL";
  const start = payload.start || "";
  const end = payload.end || "";
  const limit = Math.min(Number(payload.limit || 80), 250);
  const tradeMatch = {};
  if (market !== "ALL") tradeMatch.market = market;
  if (status !== "ALL") tradeMatch.status = status;
  if (payload.scope === "tax") tradeMatch.exceptionType = "MISSING_TAX_ENRICHMENT";
  else tradeMatch.exceptionType = { $ne: null };

  const trades = await db.collection("trades").find(tradeMatch, compactProjection()).sort({ riskScore: -1 }).limit(limit).toArray();
  const eventMatch = { tradeId: { $in: trades.map((trade) => trade.id) } };
  if (start || end) {
    eventMatch.timestamp = {};
    if (start) eventMatch.timestamp.$gte = start;
    if (end) eventMatch.timestamp.$lte = end;
  }
  if (payload.scope === "tax") {
    eventMatch.$or = [{ source: "Tax" }, { type: /TAX/ }, { requiresAttention: true }];
  } else {
    eventMatch.requiresAttention = true;
  }

  const events = await db.collection("trade_events").find(eventMatch, compactProjection()).sort({ timestamp: 1 }).limit(2000).toArray();
  return {
    trades,
    events,
    exceptions: await db.collection("exceptions").find({ tradeId: { $in: trades.map((trade) => trade.id) } }, compactProjection()).toArray(),
    resolvedCases: [],
    knowledgeChunks: [],
    agentActions: []
  };
}

async function persistUseCaseEvent(event) {
  const db = await getAtlasDb();
  await db.collection("trade_events").insertOne(event);
  return {
    persisted: true,
    mode: "atlas",
    database: db.databaseName,
    collections: ["trade_events"]
  };
}

async function persistAgentAction(action) {
  const db = await getAtlasDb();
  await db.collection("agent_actions").insertOne(action);
  return {
    persisted: true,
    mode: "atlas",
    database: db.databaseName,
    collections: ["agent_actions"]
  };
}

async function addUseCaseEvent(payload, sourceData) {
  const trade = sourceData.trades.find((item) => item.id === payload.tradeId);
  if (!trade) {
    const error = new Error(`Trade ${payload.tradeId} was not found.`);
    error.status = 404;
    throw error;
  }

  const variants = {
    corporate_action: {
      source: "OST",
      type: "CORPORATE_ACTION_ENTITLEMENT",
      status: "PROV",
      operationalStatus: "ACTION_REQUIRED",
      summary: "New corporate action entitlement data attached to the trade lifecycle.",
      payload: {
        actionType: "DIVIDEND",
        entitlementStatus: "PENDING_CONFIRMATION",
        recordDate: "2026-10-20",
        expectedCashAmount: Number((trade.quantity * 0.37).toFixed(2)),
        currency: trade.currency
      },
      useCase: "Custody event enrichment"
    },
    liquidity_forecast: {
      source: "Treasury",
      type: "INTRADAY_LIQUIDITY_FORECAST",
      status: "COMP",
      operationalStatus: "OK",
      summary: "New liquidity forecast data attached for intraday funding visibility.",
      payload: {
        forecastWindow: "T+1 morning cut-off",
        projectedCashNeed: Number((trade.amount * 0.18).toFixed(2)),
        confidence: 0.82,
        liquidityDesk: "Securities Services Treasury"
      },
      useCase: "Operational liquidity BI"
    },
    compliance_hold: {
      source: "Compliance",
      type: "COMPLIANCE_HOLD_CHECK",
      status: "PROV",
      operationalStatus: "ACTION_REQUIRED",
      summary: "New compliance hold signal attached for pre-settlement control.",
      payload: {
        holdReason: "Beneficial owner documentation review",
        severity: "MEDIUM",
        reviewQueue: "Compliance Ops",
        slaHours: 8
      },
      useCase: "Compliance workflow automation"
    }
  };
  const variant = variants[payload.variant] || variants.corporate_action;
  const event = {
    id: `${trade.id}-EV-NEW-${Date.now()}`,
    tradeId: trade.id,
    source: variant.source,
    type: variant.type,
    status: variant.status,
    operationalStatus: variant.operationalStatus,
    requiresAttention: variant.operationalStatus !== "OK",
    summary: variant.summary,
    timestamp: new Date().toISOString(),
    payload: variant.payload,
    useCase: variant.useCase,
    addedBy: payload.addedBy || "Workshop demo"
  };

  const persistence = await persistUseCaseEvent(event);

  return {
    event,
    trade,
    persistence,
    message: `${event.type} added without changing the trade document contract or rebuilding the UI.`
  };
}

async function handleApi(req, res, url) {
  if (req.method === "GET" && url.pathname === "/api/mode") {
    sendJson(res, { mode: "atlas" });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/summary") {
    sendJson(res, { ...await summarizeAtlas(url), mode: "atlas" });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/trades") {
    sendJson(res, await filterAtlasTrades(url));
    return;
  }

  const tradeMatch = url.pathname.match(/^\/api\/trades\/([^/]+)$/);
  if (req.method === "GET" && tradeMatch) {
    const details = await getAtlasTradeDetails(decodeURIComponent(tradeMatch[1]));
    if (!details) {
      sendJson(res, { error: "Trade not found" }, 404);
      return;
    }
    sendJson(res, details);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/exceptions") {
    sendJson(res, await filterAtlasExceptions(url));
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/events") {
    sendJson(res, await filterAtlasEvents(url));
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/events/facets") {
    sendJson(res, await getAtlasEventFacets());
    return;
  }

  const auditMatch = url.pathname.match(/^\/api\/trades\/([^/]+)\/audit$/);
  if (req.method === "GET" && auditMatch) {
    sendJson(res, await buildAtlasAuditPackage(decodeURIComponent(auditMatch[1])));
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/events/add-use-case") {
    sendJson(res, await addAtlasUseCaseEvent(await parseBody(req)));
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/copilot/investigate") {
    const payload = await parseBody(req);
    const sourceData = await loadAtlasInvestigationData(payload.tradeId);
    sendJson(res, await investigateTrade(sourceData, payload.tradeId));
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/assistant/ask") {
    const payload = await parseBody(req);
    const sourceData = await loadAtlasAssistantData(payload);
    sendJson(res, await answerAssistant(sourceData, payload));
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/agent/approve") {
    const payload = await parseBody(req);
    const sourceData = await loadAtlasInvestigationData(payload.tradeId);
    const action = await approveAgentAction(sourceData, payload);
    const persistence = await persistAgentAction(action);
    sendJson(res, { ...action, persistence });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/reports/generate") {
    const payload = await parseBody(req);
    const sourceData = await loadAtlasReportData(payload);
    sendJson(res, generateReport(sourceData, payload));
    return;
  }

  sendJson(res, { error: "API route not found" }, 404);
}

async function serveStatic(req, res, url) {
  const requested = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
  const safePath = path.normalize(requested).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(publicDir, safePath);

  if (!filePath.startsWith(publicDir)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  try {
    const content = await readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const type = {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "application/javascript; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".svg": "image/svg+xml"
    }[ext] || "application/octet-stream";
    res.writeHead(200, {
      "Content-Type": type,
      "Cache-Control": "no-store"
    });
    res.end(content);
  } catch {
    res.writeHead(404);
    res.end("Not found");
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  try {
    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
      return;
    }
    await serveStatic(req, res, url);
  } catch (error) {
    sendError(res, error);
  }
});

server.listen(port, host, () => {
  console.log(`TradeStore demo running at http://${host}:${port}`);
  console.log("Mode: atlas; business data is read from MongoDB.");
});
