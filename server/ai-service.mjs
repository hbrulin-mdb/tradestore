import { generateAssistantAnswer, generateInvestigationNarrative, llmFallbackError, llmProvider } from "./llm-service.mjs";

const actionTemplates = {
  LATE_POSITION_CONFIRMATION: {
    title: "Request custody confirmation",
    queue: "Custody Ops",
    draft: "Please confirm the latest eligible position for the client account and attach the position proof so settlement can be repaired before the next market cut-off."
  },
  SWIFT_REJECTION: {
    title: "Prepare SWIFT repair message",
    queue: "SWIFT Repair",
    draft: "Please validate the SSI reference against the last accepted settlement instruction and prepare a repair message for operator approval."
  },
  MISSING_TAX_ENRICHMENT: {
    title: "Request tax enrichment evidence",
    queue: "Tax Ops",
    draft: "Please enrich the trade with the missing tax evidence and confirm whether settlement should remain on hold."
  },
  CORPORATE_ACTION_CONFLICT: {
    title: "Validate corporate action impact",
    queue: "Custody Ops",
    draft: "Please validate the OST event and confirm whether entitlement changes affect the pending settlement."
  },
  COUNTERPARTY_MISMATCH: {
    title: "Escalate matching discrepancy",
    queue: "Matching Ops",
    draft: "Please compare the clearing counterparty and settlement account details, then confirm the correct instruction path."
  }
};

function normalize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9+ ]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function lexicalScore(query, text) {
  const q = new Set(normalize(query));
  const t = normalize(text);
  if (!q.size || !t.length) return 0;
  const matches = t.filter((word) => q.has(word)).length;
  return matches / Math.sqrt(q.size * t.length);
}

function eventRequiresAttention(event) {
  if (typeof event.requiresAttention === "boolean") return event.requiresAttention;
  if (event.operationalStatus) return event.operationalStatus !== "OK";
  return event.status !== "OK";
}

function tradePriorityStatus(trade) {
  return trade.operationalStatus || trade.status;
}

function findSimilarCases(data, trade, limit = 4) {
  const query = [
    trade.exceptionLabel,
    trade.rootCause,
    trade.market,
    trade.currentQueue,
    trade.securityName
  ].join(" ");

  return data.resolvedCases
    .map((item) => {
      const exact = item.exceptionType === trade.exceptionType ? 0.42 : 0;
      const market = item.market === trade.market ? 0.24 : 0;
      const text = `${item.title} ${item.lifecycleSummary} ${item.resolutionSummary} ${item.market}`;
      return {
        ...item,
        similarity: Math.min(0.98, exact + market + lexicalScore(query, text))
      };
    })
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, limit);
}

function retrieveKnowledge(data, trade, limit = 4) {
  const query = `${trade.exceptionLabel} ${trade.rootCause} ${trade.market} ${trade.currentQueue} ${trade.status}`;
  return data.knowledgeChunks
    .map((chunk) => {
      const exceptionMatch = chunk.metadata.exceptionType === trade.exceptionType ? 0.48 : 0;
      const processMatch = trade.currentQueue.toLowerCase().includes(chunk.metadata.process || "none") ? 0.16 : 0;
      const text = `${chunk.title} ${chunk.text} ${JSON.stringify(chunk.metadata)}`;
      return {
        ...chunk,
        score: Math.min(0.99, exceptionMatch + processMatch + lexicalScore(query, text))
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

function buildRootCause(trade, events) {
  if (!trade.exceptionType) {
    return "No active exception was found. The trade lifecycle is progressing normally and does not require agent action.";
  }

  const exceptionEvent = events.find((event) => event.operationalStatus === "EXCEPTION");
  const actionEvent = events.find((event) => event.operationalStatus === "ACTION_REQUIRED" || eventRequiresAttention(event));
  return [
    trade.rootCause,
    exceptionEvent ? `The exception was published by ${exceptionEvent.source}.` : null,
    actionEvent ? actionEvent.summary : null
  ].filter(Boolean).join(" ");
}

function estimateImpact(trade, similarCases) {
  if (!trade.exceptionType) {
    return "No manual workload reduction is expected because this trade has no active exception.";
  }
  const avgHours = similarCases.length
    ? similarCases.reduce((sum, item) => sum + item.resolutionTimeHours, 0) / similarCases.length
    : 8;
  const savedMinutes = Math.min(trade.operatorMinutes, Math.max(35, Math.round(avgHours * 18)));
  return `The agent can prepare the evidence pack and draft the remediation message, avoiding about ${savedMinutes} minutes of manual investigation for this case.`;
}

function proposedAction(trade) {
  const template = actionTemplates[trade.exceptionType] || {
    title: "Create investigation case",
    queue: trade.currentQueue || "Settlement Ops",
    draft: "Please review the lifecycle evidence and confirm the next operational action."
  };

  return {
    id: `ACTION-${trade.id}`,
    title: template.title,
    queue: template.queue,
    draftMessage: template.draft,
    approvalRequired: true,
    writesTo: ["agent_actions", "trade audit trail"],
    blockedOperations: ["settlement state update", "external market instruction"]
  };
}

async function completeInvestigationWithLlm(base) {
  try {
    const llm = await generateInvestigationNarrative({
      trade: compactTrade(base.trade),
      lifecycleEvents: base.events.map(compactEvent),
      similarCases: base.similarCases.map((item) => ({
        id: item.id,
        title: item.title,
        similarity: item.similarity,
        lifecycleSummary: item.lifecycleSummary,
        resolutionSummary: item.resolutionSummary,
        resolutionTimeHours: item.resolutionTimeHours
      })),
      knowledge: base.knowledge.map((item) => ({
        id: item.id,
        title: item.title,
        text: item.text,
        metadata: item.metadata,
        score: item.score
      })),
      governedDraft: {
        rootCause: base.rootCause,
        aiSummary: base.aiSummary,
        impact: base.impact,
        proposedAction: base.proposedAction
      },
      guardrails: base.guardrails
    });
    const fields = llm.fields || {};
    return {
      ...base,
      rootCause: fields.rootCause || base.rootCause,
      aiSummary: fields.aiSummary || base.aiSummary,
      impact: fields.impact || base.impact,
      proposedAction: {
        ...base.proposedAction,
        draftMessage: fields.draftMessage || base.proposedAction.draftMessage
      },
      retrievalDraft: {
        rootCause: base.rootCause,
        aiSummary: base.aiSummary,
        impact: base.impact,
        draftMessage: base.proposedAction.draftMessage
      },
      llm: {
        used: true,
        provider: llm.provider,
        region: llm.region,
        modelId: llm.modelId,
        profile: llm.profile
      }
    };
  } catch (error) {
    return {
      ...base,
      retrievalDraft: {
        rootCause: base.rootCause,
        aiSummary: base.aiSummary,
        impact: base.impact,
        draftMessage: base.proposedAction.draftMessage
      },
      llm: {
        used: false,
        provider: llmProvider(),
        error: llmFallbackError(error)
      }
    };
  }
}

export async function investigateTrade(data, tradeId) {
  const trade = data.trades.find((item) => item.id === tradeId);
  if (!trade) {
    const error = new Error(`Trade ${tradeId} was not found.`);
    error.status = 404;
    throw error;
  }

  const events = data.events.filter((event) => event.tradeId === trade.id);
  const similarCases = findSimilarCases(data, trade);
  const knowledge = retrieveKnowledge(data, trade);
  const action = proposedAction(trade);

  return completeInvestigationWithLlm({
    trade,
    events,
    rootCause: buildRootCause(trade, events),
    aiSummary: trade.exceptionType
      ? `This looks like ${trade.exceptionLabel.toLowerCase()} on a ${trade.market} settlement. The lifecycle points to ${trade.currentQueue}, and similar cases were usually resolved by collecting missing evidence before the next repair window.`
      : "The lifecycle is clean. Use Trade 360 for audit review, but no remediation action is recommended.",
    confidence: trade.exceptionType ? 0.84 : 0.72,
    similarCases,
    knowledge,
    impact: estimateImpact(trade, similarCases),
    proposedAction: action,
    guardrails: [
      "The agent can draft messages, create cases, attach evidence, and update audit notes.",
      "The agent cannot change settlement state or send an external instruction without explicit operator approval.",
      "Every recommendation includes the retrieved cases and procedures used as evidence."
    ]
  });
}

export async function approveAgentAction(data, payload) {
  const trade = data.trades.find((item) => item.id === payload.tradeId);
  if (!trade) {
    const error = new Error(`Trade ${payload.tradeId} was not found.`);
    error.status = 404;
    throw error;
  }

  const investigation = await investigateTrade(data, trade.id);
  const action = {
    id: `AG-${Date.now()}`,
    tradeId: trade.id,
    title: investigation.proposedAction.title,
    queue: investigation.proposedAction.queue,
    status: "APPROVED_FOR_EXECUTION",
    approvedBy: payload.approvedBy || "Workshop operator",
    approvedAt: new Date().toISOString(),
    evidence: investigation.similarCases.slice(0, 2).map((item) => item.id),
    draftMessage: investigation.proposedAction.draftMessage
  };

  data.agentActions.unshift(action);
  return action;
}

export function generateReport(data, payload = {}) {
  const scope = payload.scope || "exceptions";
  const market = payload.market || "ALL";
  const status = payload.status || "ALL";
  const start = payload.start || "";
  const end = payload.end || "";
  const limit = Number(payload.limit || 80);
  const isTaxScope = scope === "tax";
  const eventsByTrade = data.events.reduce((acc, event) => {
    acc[event.tradeId] ||= [];
    acc[event.tradeId].push(event);
    return acc;
  }, {});
  const eventInWindow = (event) => (!start || event.timestamp >= start) && (!end || event.timestamp <= end);
  const eventMatchesScope = (event) => {
    if (isTaxScope) {
      return event.source === "Tax" || event.type.includes("TAX");
    }
    return eventRequiresAttention(event);
  };
  const tradeMatchesScope = (trade) => {
    if (isTaxScope) {
      return trade.exceptionType === "MISSING_TAX_ENRICHMENT"
        || (eventsByTrade[trade.id] || []).some((event) => eventInWindow(event) && eventMatchesScope(event));
    }
    return Boolean(trade.exceptionType)
      || (eventsByTrade[trade.id] || []).some((event) => eventInWindow(event) && eventRequiresAttention(event));
  };

  const matchedTrades = data.trades
    .filter((trade) => market === "ALL" || trade.market === market)
    .filter((trade) => status === "ALL" || trade.status === status)
    .filter(tradeMatchesScope)
    .map((trade) => {
      const matchingEvents = (eventsByTrade[trade.id] || [])
        .filter(eventInWindow)
        .filter((event) => eventMatchesScope(event) || eventRequiresAttention(event))
        .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
      return {
        trade,
        events: matchingEvents.length
          ? matchingEvents
          : (eventsByTrade[trade.id] || []).filter(eventInWindow).slice(0, 5)
      };
    })
    .filter((item) => item.events.length)
    .sort((a, b) => {
      const statusWeight = { BREACHED: 4, AT_RISK: 3, EXCEPTION: 2, PENDING: 1, SETTLED: 0 };
      return (statusWeight[tradePriorityStatus(b.trade)] || 0) - (statusWeight[tradePriorityStatus(a.trade)] || 0)
        || b.events.length - a.events.length;
    })
    .slice(0, limit);

  const flatEvents = matchedTrades.flatMap((item) => item.events);
  const records = matchedTrades.map(({ trade, events }) => ({
    tradeId: trade.id,
    client: trade.client,
    market: trade.market,
    isin: trade.isin,
    securityName: trade.securityName,
    status: trade.status,
    amount: trade.amount,
    currency: trade.currency,
    exceptionType: trade.exceptionType,
    exceptionLabel: trade.exceptionLabel,
    currentQueue: trade.currentQueue,
    operatorMinutes: trade.operatorMinutes,
    events: events.map((event) => ({
      id: event.id,
      timestamp: event.timestamp,
      source: event.source,
      type: event.type,
      status: event.status,
      operationalStatus: event.operationalStatus,
      requiresAttention: eventRequiresAttention(event),
      summary: event.summary,
      payload: event.payload || null
    }))
  }));
  const filters = {
    scope,
    market,
    status,
    start: start || "ALL",
    end: end || "ALL"
  };

  return {
    id: `RPT-${Date.now()}`,
    title: scope === "tax" ? "Tax evidence extraction packet" : "Settlement exception audit packet",
    generatedAt: new Date().toISOString(),
    filters,
    summary: `${records.length} trades matched the selected filters. The packet includes trade attributes and lifecycle event evidence from MongoDB.`,
    metrics: {
      tradeCount: records.length,
      eventCount: flatEvents.length,
      nonOkEventCount: flatEvents.filter(eventRequiresAttention).length,
      marketCount: new Set(records.map((record) => record.market)).size,
      totalAmount: records.reduce((sum, record) => sum + Number(record.amount || 0), 0),
      operatorMinutes: records.reduce((sum, record) => sum + Number(record.operatorMinutes || 0), 0)
    },
    records,
    queryPattern: `db.trades.aggregate([
  { $match: { market, status, ${isTaxScope ? "tax evidence scope" : "exception scope"} } },
  {
    $lookup: {
      from: "trade_events",
      localField: "tradeId",
      foreignField: "tradeId",
      as: "events"
    }
  },
  { $match: { "events.timestamp": { $gte: start, $lte: end } } },
  { $limit: ${limit} }
])`,
    sourceCollections: ["trades", "trade_events"]
  };
}

function tradeEventSummary(events) {
  const nonOk = events.filter(eventRequiresAttention);
  const latest = events.at(-1);
  return {
    eventCount: events.length,
    nonOkCount: nonOk.length,
    latest,
    nonOk
  };
}

function compactEvent(event) {
  return {
    id: event.id,
    timestamp: event.timestamp,
    source: event.source,
    type: event.type,
    status: event.status,
    operationalStatus: event.operationalStatus,
    requiresAttention: eventRequiresAttention(event),
    summary: event.summary
  };
}

function compactTrade(trade) {
  return {
    tradeId: trade.id,
    client: trade.client,
    market: trade.market,
    side: trade.side,
    quantity: trade.quantity,
    isin: trade.isin,
    status: trade.status,
    operationalStatus: trade.operationalStatus,
    securityName: trade.securityName,
    amount: trade.amount,
    currency: trade.currency,
    exceptionType: trade.exceptionType,
    exceptionLabel: trade.exceptionLabel,
    currentQueue: trade.currentQueue,
    operatorMinutes: trade.operatorMinutes,
    sfkAccount: trade.sourceInstruction?.sfkAccount,
    settlementPlatform: trade.sourceInstruction?.settlementPlatform,
    pset: trade.sourceInstruction?.pset,
    agentLocation: trade.sourceInstruction?.agentLocation,
    mediaIn: trade.sourceInstruction?.mediaIn
  };
}

async function completeAssistantResponse(question, response) {
  try {
    const llm = await generateAssistantAnswer({
      question,
      retrievedAnswer: response.answer,
      evidence: response.evidence,
      records: response.records,
      queries: response.queries
    });
    return {
      ...response,
      retrievalAnswer: response.answer,
      answer: llm.text,
      llm: {
        used: true,
        provider: llm.provider,
        region: llm.region,
        modelId: llm.modelId,
        profile: llm.profile
      }
    };
  } catch (error) {
    return {
      ...response,
      retrievalAnswer: response.answer,
      llm: {
        used: false,
        provider: llmProvider(),
        error: llmFallbackError(error)
      }
    };
  }
}

export async function answerAssistant(data, payload = {}) {
  const question = String(payload.question || "").trim();
  if (!question) {
    const error = new Error("Question is required.");
    error.status = 400;
    throw error;
  }

  const normalized = question.toLowerCase();
  const tradeId = question.match(/\b(?:DEMO-\d+|A[A-Z0-9]{9,24})\b/i)?.[0]?.toUpperCase();
  const asksOwnership = /\b(owner|owns|ownership|position holder|account)\b/i.test(question);
  const hasKeyword = (keyword) => keyword.includes(" ")
    ? normalized.includes(keyword)
    : new RegExp(`\\b${keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(normalized);
  const eventsByTrade = data.events.reduce((acc, event) => {
    acc[event.tradeId] ||= [];
    acc[event.tradeId].push(event);
    return acc;
  }, {});

  if (tradeId) {
    const trade = data.trades.find((item) => item.id === tradeId);
    if (!trade) {
      return {
        answer: `I could not find ${tradeId} in the trades collection.`,
        evidence: [],
        records: [],
        queries: [
          {
            title: "Trade lookup",
            query: `db.trades.findOne({ tradeId: ${JSON.stringify(tradeId)} })`
          }
        ]
      };
    }

    const events = (eventsByTrade[trade.id] || []).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    const summary = tradeEventSummary(events);
    const evidence = summary.nonOk.length ? summary.nonOk.slice(-12) : events.slice(-4);
    const knowledge = data.knowledgeChunks
      .filter((chunk) => !trade.exceptionType || chunk.metadata?.exceptionType === trade.exceptionType)
      .slice(0, 3);
    if (asksOwnership) {
      return completeAssistantResponse(question, {
        answer: `${trade.id} is owned by ${trade.client}. The position context is ${trade.side || "UNKNOWN"} ${trade.quantity || "n/a"} of ${trade.securityName || trade.isin || "the security"} on account ${trade.sourceInstruction?.sfkAccount || "n/a"}, with PSET ${trade.sourceInstruction?.pset || "n/a"} and settlement platform ${trade.sourceInstruction?.settlementPlatform || "n/a"}.`,
        evidence: events.slice(-4).map(compactEvent),
        records: [
          {
            type: "position-owner",
            ...compactTrade(trade)
          }
        ],
        queries: [
          {
            title: "Position owner lookup",
            query: `db.trades.findOne(
  { tradeId: ${JSON.stringify(trade.id)} },
  {
    tradeId: 1,
    client: 1,
    side: 1,
    quantity: 1,
    isin: 1,
    securityName: 1,
    "sourceInstruction.sfkAccount": 1,
    "sourceInstruction.pset": 1,
    "sourceInstruction.settlementPlatform": 1
  }
)`
          },
          {
            title: "Recent lifecycle context",
            query: `db.trade_events.find({ tradeId: ${JSON.stringify(trade.id)} }).sort({ timestamp: -1 }).limit(4)`
          }
        ]
      });
    }
    const nextAction = trade.exceptionType
      ? `Route to ${trade.currentQueue} with the non-OK lifecycle events and matching procedure evidence.`
      : "No remediation action is recommended from the current lifecycle evidence.";

    return completeAssistantResponse(question, {
      answer: `${trade.id} is ${trade.status}. ${summary.nonOkCount} of ${summary.eventCount} lifecycle events are non-OK. ${trade.exceptionLabel ? `The active exception is ${trade.exceptionLabel}. ` : ""}${nextAction}`,
      evidence: evidence.map(compactEvent),
      records: [
        {
          type: "trade",
          ...compactTrade(trade)
        },
        ...knowledge.map((chunk) => ({
          type: "knowledge",
          id: chunk.id,
          title: chunk.title,
          text: chunk.text
        }))
      ],
      queries: [
        {
          title: "Selected trade",
          query: `db.trades.findOne({ tradeId: ${JSON.stringify(trade.id)} })`
        },
        {
          title: "Lifecycle evidence",
          query: `db.trade_events.find({ tradeId: ${JSON.stringify(trade.id)} }).sort({ timestamp: 1 })`
        },
        {
          title: "Procedure context",
          query: `db.knowledge_chunks.find({ "metadata.exceptionType": ${JSON.stringify(trade.exceptionType)} }).limit(3)`
        }
      ]
    });
  }

  if (normalized.includes("tax")) {
    const records = data.trades
      .filter((trade) => trade.exceptionType === "MISSING_TAX_ENRICHMENT" || (eventsByTrade[trade.id] || []).some((event) => event.source === "Tax" || event.type.includes("TAX")))
      .slice(0, 8)
      .map((trade) => ({
        ...compactTrade(trade),
        events: (eventsByTrade[trade.id] || [])
          .filter((event) => event.source === "Tax" || event.type.includes("TAX") || eventRequiresAttention(event))
          .slice(0, 4)
          .map(compactEvent)
      }));
    return completeAssistantResponse(question, {
      answer: `${records.length} tax-relevant trades are shown. Use these records to demonstrate conversational access to tax evidence and missing enrichment cases.`,
      evidence: records.flatMap((record) => record.events).slice(0, 10),
      records,
      queries: [
        {
          title: "Tax evidence search",
          query: `db.trade_events.find({ $or: [{ source: "Tax" }, { type: /TAX/ }] }).sort({ timestamp: -1 }).limit(80)`
        },
        {
          title: "Tax exception trades",
          query: `db.trades.find({ exceptionType: "MISSING_TAX_ENRICHMENT" })`
        }
      ]
    });
  }

  if (normalized.includes("process") || normalized.includes("non-ok event") || normalized.includes("non ok event")) {
    const rows = Object.values(data.events
      .filter(eventRequiresAttention)
      .reduce((acc, event) => {
        const process = event.payload?.processName || event.type || "UNKNOWN";
        acc[process] ||= { process, nonOkEvents: 0, tradeIds: new Set(), latestEvent: event };
        acc[process].nonOkEvents += 1;
        acc[process].tradeIds.add(event.tradeId);
        if (String(event.timestamp || "") > String(acc[process].latestEvent?.timestamp || "")) acc[process].latestEvent = event;
        return acc;
      }, {}))
      .map((item) => ({
        process: item.process,
        nonOkEvents: item.nonOkEvents,
        impactedTrades: item.tradeIds.size,
        latestEvent: compactEvent(item.latestEvent)
      }))
      .sort((a, b) => b.nonOkEvents - a.nonOkEvents)
      .slice(0, 8);
    return completeAssistantResponse(question, {
      answer: `${rows.length} non-OK process groups are shown. The highest pressure process is ${rows[0]?.process || "n/a"} with ${rows[0]?.nonOkEvents || 0} non-OK events.`,
      evidence: rows.map((row) => row.latestEvent).filter(Boolean),
      records: rows,
      queries: [
        {
          title: "Top non-OK processes",
          query: `db.trade_events.aggregate([
  { $match: { requiresAttention: true } },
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
      trades: { $addToSet: "$tradeId" },
      latestEventAt: { $max: "$timestamp" }
    }
  },
  { $sort: { nonOkEvents: -1 } },
  { $limit: 8 }
])`
        }
      ]
    });
  }

  const exceptionTypeMap = [
    {
      keywords: ["swift", "reject", "rejection"],
      exceptionType: "SWIFT_REJECTION",
      label: "SWIFT rejection"
    },
    {
      keywords: ["position", "confirmation"],
      exceptionType: "LATE_POSITION_CONFIRMATION",
      label: "late position confirmation"
    },
    {
      keywords: ["counterparty", "mismatch"],
      exceptionType: "COUNTERPARTY_MISMATCH",
      label: "counterparty mismatch"
    },
    {
      keywords: ["corporate action", "ost", "entitlement"],
      exceptionType: "CORPORATE_ACTION_CONFLICT",
      label: "corporate action conflict"
    }
  ];
  const exceptionIntent = exceptionTypeMap.find((item) => item.keywords.some(hasKeyword));
  if (exceptionIntent) {
    const records = data.trades
      .filter((trade) => trade.exceptionType === exceptionIntent.exceptionType)
      .sort((a, b) => b.riskScore - a.riskScore || b.operatorMinutes - a.operatorMinutes)
      .slice(0, 8)
      .map((trade) => ({
        ...compactTrade(trade),
        events: (eventsByTrade[trade.id] || []).filter(eventRequiresAttention).slice(0, 4).map(compactEvent)
      }));
    return completeAssistantResponse(question, {
      answer: `${records.length} ${exceptionIntent.label} exception trades are shown. The result set is sorted by risk score and includes non-OK lifecycle evidence for each trade.`,
      evidence: records.flatMap((record) => record.events).slice(0, 10),
      records,
      queries: [
        {
          title: `${exceptionIntent.label} exceptions`,
          query: `db.trades.find({ exceptionType: ${JSON.stringify(exceptionIntent.exceptionType)} }).sort({ riskScore: -1, operatorMinutes: -1 }).limit(8)`
        },
        {
          title: "Lifecycle evidence for returned trades",
          query: `db.trade_events.find({ tradeId: { $in: returnedTradeIds }, requiresAttention: true }).sort({ timestamp: -1 })`
        }
      ]
    });
  }

  if (normalized.includes("agent") || normalized.includes("automat")) {
    const candidates = data.trades
      .filter((trade) => trade.automationCandidate)
      .sort((a, b) => b.operatorMinutes - a.operatorMinutes)
      .slice(0, 8)
      .map((trade) => ({
        ...compactTrade(trade),
        events: (eventsByTrade[trade.id] || []).filter(eventRequiresAttention).map(compactEvent)
      }));
    const minutes = candidates.reduce((sum, trade) => sum + trade.operatorMinutes, 0);
    return completeAssistantResponse(question, {
      answer: `${candidates.length} high-value automation candidates are shown, representing ${minutes} minutes of manual workload in this result set.`,
      evidence: candidates.flatMap((trade) => trade.events).slice(0, 10),
      records: candidates,
      queries: [
        {
          title: "Automation candidates",
          query: `db.trades.find({ automationCandidate: true }).sort({ operatorMinutes: -1 }).limit(8)`
        }
      ]
    });
  }

  const riskyStatuses = normalized.includes("breach") || normalized.includes("risk") || normalized.includes("exception");
  const trades = data.trades
    .filter((trade) => riskyStatuses ? ["BREACHED", "AT_RISK", "EXCEPTION"].includes(tradePriorityStatus(trade)) || trade.exceptionType : true)
    .sort((a, b) => b.riskScore - a.riskScore)
    .slice(0, 8);
  const byMarket = Object.values(trades.reduce((acc, trade) => {
    acc[trade.market] ||= { market: trade.market, count: 0, operatorMinutes: 0 };
    acc[trade.market].count += 1;
    acc[trade.market].operatorMinutes += trade.operatorMinutes;
    return acc;
  }, {})).sort((a, b) => b.count - a.count);

  return completeAssistantResponse(question, {
    answer: riskyStatuses
      ? `${trades.length} exception or risk trades are shown. The highest concentration in this result set is ${byMarket[0]?.market || "n/a"} with ${byMarket[0]?.count || 0} trades.`
      : `TradeStore currently contains ${data.trades.length} trades and ${data.events.length} lifecycle events. Ask about a trade ID, tax evidence, breaches, or automation candidates.`,
    evidence: trades.flatMap((trade) => (eventsByTrade[trade.id] || []).filter(eventRequiresAttention).slice(0, 2).map(compactEvent)).slice(0, 10),
    records: trades.map(compactTrade),
    queries: [
      {
        title: riskyStatuses ? "Risk and exception trades" : "TradeStore overview",
        query: riskyStatuses
          ? `db.trades.find({ $or: [{ operationalStatus: { $in: ["BREACHED", "AT_RISK", "EXCEPTION"] } }, { exceptionType: { $ne: null } }] }).sort({ riskScore: -1 }).limit(8)`
          : `db.trades.countDocuments(); db.trade_events.countDocuments();`
      }
    ]
  });
}
