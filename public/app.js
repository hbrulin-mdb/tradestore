const state = {
  summary: null,
  summaryCacheKey: "",
  trades: [],
  exceptions: [],
  selectedException: null,
  selectedTradeId: null,
  selectedTrade: null,
  selectedTradeDetails: null,
  investigation: null,
  eventFacets: null,
  eventResults: [],
  auditPackage: null,
  selectedEvent: null,
  report: null,
  assistantMessages: []
};

const els = {
  kpiGrid: document.querySelector("#kpiGrid"),
  marketBars: document.querySelector("#marketBars"),
  exceptionMix: document.querySelector("#exceptionMix"),
  dashboardMarket: document.querySelector("#dashboardMarket"),
  dashboardStatus: document.querySelector("#dashboardStatus"),
  dashboardStart: document.querySelector("#dashboardStart"),
  dashboardEnd: document.querySelector("#dashboardEnd"),
  resetDashboardFilters: document.querySelector("#resetDashboardFilters"),
  statusMix: document.querySelector("#statusMix"),
  channelLoad: document.querySelector("#channelLoad"),
  platformLoad: document.querySelector("#platformLoad"),
  eventTrend: document.querySelector("#eventTrend"),
  processPressure: document.querySelector("#processPressure"),
  settlementHandling: document.querySelector("#settlementHandling"),
  tradeSearch: document.querySelector("#tradeSearch"),
  marketFilter: document.querySelector("#marketFilter"),
  refreshTrades: document.querySelector("#refreshTrades"),
  tradeCount: document.querySelector("#tradeCount"),
  tradeList: document.querySelector("#tradeList"),
  aiPanel: document.querySelector("#aiPanel"),
  selectedTradeLabel: document.querySelector("#selectedTradeLabel"),
  tradeDocument: document.querySelector("#tradeDocument"),
  timeline: document.querySelector("#timeline"),
  trade360TradeId: document.querySelector("#trade360TradeId"),
  loadTrade360Trade: document.querySelector("#loadTrade360Trade"),
  auditSelectedTrade: document.querySelector("#auditSelectedTrade"),
  auditTradeLabel: document.querySelector("#auditTradeLabel"),
  auditOutput: document.querySelector("#auditOutput"),
  eventQueryText: document.querySelector("#eventQueryText"),
  eventSourceFilter: document.querySelector("#eventSourceFilter"),
  eventProcessFilter: document.querySelector("#eventProcessFilter"),
  eventSettlementPlatformFilter: document.querySelector("#eventSettlementPlatformFilter"),
  eventMediaInFilter: document.querySelector("#eventMediaInFilter"),
  eventStatusFilter: document.querySelector("#eventStatusFilter"),
  eventTypeFilter: document.querySelector("#eventTypeFilter"),
  eventStartFilter: document.querySelector("#eventStartFilter"),
  eventEndFilter: document.querySelector("#eventEndFilter"),
  runEventQuery: document.querySelector("#runEventQuery"),
  eventResults: document.querySelector("#eventResults"),
  similarCases: document.querySelector("#similarCases"),
  knowledgeChunks: document.querySelector("#knowledgeChunks"),
  guardrails: document.querySelector("#guardrails"),
  assistantMessages: document.querySelector("#assistantMessages"),
  assistantQuestion: document.querySelector("#assistantQuestion"),
  askAssistant: document.querySelector("#askAssistant"),
  assistantEvidence: document.querySelector("#assistantEvidence"),
  reportScope: document.querySelector("#reportScope"),
  reportMarket: document.querySelector("#reportMarket"),
  reportStatus: document.querySelector("#reportStatus"),
  reportStart: document.querySelector("#reportStart"),
  reportEnd: document.querySelector("#reportEnd"),
  generateReport: document.querySelector("#generateReport"),
  downloadReport: document.querySelector("#downloadReport"),
  reportOutput: document.querySelector("#reportOutput"),
  modeLabel: document.querySelector("#modeLabel")
};

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    },
    ...options
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || `Request failed: ${response.status}`);
  }
  return response.json();
}

function fmtNumber(value) {
  return new Intl.NumberFormat("en-US").format(value);
}

function fmtMoney(value, currency) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    maximumFractionDigits: 0
  }).format(value);
}

function fmtDate(value) {
  return new Intl.DateTimeFormat("en-GB", {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(value));
}

function isoFromDateTimeLocal(value) {
  return value ? new Date(value).toISOString() : "";
}

function dayLabel(value) {
  if (!value) return "Unknown date";
  return new Intl.DateTimeFormat("en-GB", {
    month: "short",
    day: "2-digit",
    year: "numeric"
  }).format(new Date(value));
}

function safe(text) {
  return String(text ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#039;"
  }[char]));
}

function extractTradeId(text) {
  return String(text || "").match(/\b(?:DEMO-\d+|A[A-Z0-9]{9,24})\b/i)?.[0]?.toUpperCase() || "";
}

function eventRequiresAttention(event) {
  if (typeof event?.requiresAttention === "boolean") return event.requiresAttention;
  if (event?.operationalStatus) return event.operationalStatus !== "OK";
  return event?.status !== "OK";
}

function nonOkTooltip(event) {
  const parts = [];
  if (event?.operationalStatus) parts.push(`Operational status: ${event.operationalStatus}`);
  if (typeof event?.requiresAttention === "boolean") parts.push(`Requires attention: ${event.requiresAttention}`);
  if (event?.payload?.reasonCodeAfter) parts.push(`Reason: ${event.payload.reasonCodeAfter}`);
  if (event?.payload?.matchingResultAfter) parts.push(`Matching: ${event.payload.matchingResultAfter}`);
  if (event?.payload?.pendingCallAndCancelAfter) parts.push(`Pending/cancel: ${event.payload.pendingCallAndCancelAfter}`);

  if (!eventRequiresAttention(event)) {
    return `OK event: no operational exception signal was derived.${parts.length ? ` ${parts.join(" · ")}` : ""}`;
  }
  return `Non-OK event: highlighted because the audit fields indicate an exception or action-required signal. ${parts.join(" · ")}`;
}

function nonOkMetricTooltip() {
  return "Non-OK events are lifecycle events where requiresAttention=true. The demo derives this from TradeStore audit fields such as REASON CODE AFTER, MATCHING RESULT AFTER, PENDING CALL AND CANCEL AFTER, and some status-after values. It is not simply every event whose STATUS AFTER is not OK.";
}

function renderAuditEvents(events) {
  let currentDay = "";
  return events.map((event) => {
    const nextDay = dayLabel(event.timestamp);
    const dayHeader = nextDay === currentDay
      ? ""
      : `<div class="audit-day-separator">${safe(nextDay)}</div>`;
    currentDay = nextDay;
    return `
      ${dayHeader}
      <div class="audit-event ${eventRequiresAttention(event) ? "non-ok" : ""}">
        <div class="audit-meta">
          <span>${safe(fmtDate(event.timestamp))}</span>
          <span class="status-badge has-tooltip ${eventRequiresAttention(event) ? "non-ok" : ""}" data-tooltip="${safe(nonOkTooltip(event))}" tabindex="0">${safe(event.status)}</span>
        </div>
        <strong>${safe(event.source)} · ${safe(event.type)}</strong>
        <p>${safe(event.summary)}</p>
      </div>
    `;
  }).join("");
}

function switchView(viewId) {
  document.querySelectorAll(".view").forEach((view) => {
    view.classList.toggle("active", view.id === viewId);
  });
  document.querySelectorAll(".nav-item").forEach((button) => {
    button.classList.toggle("active", button.dataset.view === viewId);
  });
  handleViewActivated(viewId);
}

function handleViewActivated(viewId) {
  if (viewId === "dashboard" || viewId === "reports" || viewId === "workbench") {
    ensureSummary();
  }
  if (viewId === "workbench" && !state.exceptions.length && !els.tradeSearch.value.trim()) {
    loadTrades();
  }
  if (viewId === "querylab") {
    ensureEventFacets();
  }
  if (viewId !== "rag") return;
  renderRag();
}

async function ensureSummary() {
  const params = dashboardSummaryParams();
  const cacheKey = params.toString();
  if (state.summary && state.summaryCacheKey === cacheKey) return state.summary;
  state.summary = await api(`/api/summary?${params}`);
  state.summaryCacheKey = cacheKey;
  renderKpis(state.summary);
  renderMarketBars(state.summary);
  renderExceptionMix(state.summary);
  renderStatusMix(state.summary);
  renderChannelLoad(state.summary);
  renderPlatformLoad(state.summary);
  renderEventTrend(state.summary);
  renderProcessPressure(state.summary);
  renderSettlementHandling(state.summary);
  populateMarketFilter(state.summary);
  return state.summary;
}

async function refreshDashboard() {
  state.summary = null;
  return ensureSummary();
}

function dashboardSummaryParams() {
  return new URLSearchParams({
    market: els.dashboardMarket?.value || "ALL",
    status: els.dashboardStatus?.value || "ALL",
    start: isoFromDateTimeLocal(els.dashboardStart?.value || ""),
    end: isoFromDateTimeLocal(els.dashboardEnd?.value || "")
  });
}

async function ensureEventFacets() {
  if (state.eventFacets) return state.eventFacets;
  state.eventFacets = await api("/api/events/facets");
  populateEventFilters(state.eventFacets);
  return state.eventFacets;
}

function renderKpis(summary) {
  const kpis = [
    {
      label: "Trades in TradeStore",
      value: fmtNumber(summary.kpis.total),
      tooltip: "Number of trade documents matching the dashboard filters."
    },
    {
      label: "Settlement rate",
      value: `${summary.kpis.settlementRate}%`,
      tooltip: "Share of filtered trades whose current TradeStore status is SETT."
    },
    {
      label: "Auto / manual settlement",
      value: `${fmtNumber(summary.kpis.automaticSettlements || 0)} / ${fmtNumber(summary.kpis.manualSettlements || 0)}`,
      tooltip: "Automatic means no exception signal and low operator effort. Manual means an exception, action-required operational status, or more than 15 estimated operator minutes."
    },
    {
      label: "Active exceptions",
      value: fmtNumber(summary.kpis.exceptionCount),
      tooltip: "Exception records linked to the filtered trade population."
    },
    {
      label: "At risk or breached",
      value: fmtNumber(summary.kpis.atRisk),
      tooltip: "Trades whose derived operational status is AT_RISK or BREACHED."
    },
    {
      label: "Agent candidates",
      value: fmtNumber(summary.kpis.automationCandidates),
      tooltip: "Trades flagged as suitable for an assisted or agentic workflow because they have an exception and enough estimated operator effort to justify automation."
    },
    {
      label: "Manual workload",
      value: `${fmtNumber(summary.kpis.operatorHours)}h`,
      tooltip: "Estimated human operations effort for the filtered trades, computed from the operatorMinutes field and shown as hours."
    }
  ];

  els.kpiGrid.innerHTML = kpis.map(({ label, value, tooltip }) => `
    <div class="kpi">
      <span>${safe(label)} <span class="metric-info has-tooltip" data-tooltip="${safe(tooltip)}" tabindex="0">?</span></span>
      <strong>${safe(value)}</strong>
    </div>
  `).join("");
}

function renderMarketBars(summary) {
  const items = summary.byMarket || [];
  if (!items.length) {
    els.marketBars.innerHTML = "<div class=\"ai-empty\">No market data for these filters.</div>";
    return;
  }
  const max = Math.max(...items.map((item) => item.exceptions), 1);
  els.marketBars.innerHTML = items.map((item) => {
    const width = Math.max(4, Math.round((item.exceptions / max) * 100));
    return `
      <div class="bar-row">
        <strong>${safe(item.market)}</strong>
        <div class="bar-track" aria-label="${safe(item.market)} exceptions">
          <div class="bar-fill" style="width:${width}%"></div>
        </div>
        <span>${item.exceptions}</span>
      </div>
    `;
  }).join("");
}

function renderExceptionMix(summary) {
  const items = summary.byException || [];
  if (!items.length) {
    els.exceptionMix.innerHTML = "<div class=\"ai-empty\">No exception mix for these filters.</div>";
    return;
  }
  const max = Math.max(...items.map((item) => item.count), 1);
  els.exceptionMix.innerHTML = items.map((item) => `
    <div class="stack-item">
      <div class="stack-top">
        <strong>${safe(item.label)}</strong>
        <span>${item.count}</span>
      </div>
      <div class="mini-track">
        <div class="mini-fill" style="width:${Math.max(5, Math.round(item.count / max * 100))}%"></div>
      </div>
      <div class="trade-meta">Average age ${item.avgAgeDays} days</div>
    </div>
  `).join("");
}

function renderStatusMix(summary) {
  const items = summary.statusMix || [];
  if (!items.length) {
    els.statusMix.innerHTML = "<div class=\"ai-empty\">No status data for these filters.</div>";
    return;
  }
  const max = Math.max(...items.map((item) => item.count), 1);
  els.statusMix.innerHTML = items.map((item) => `
    <div class="stack-item">
      <div class="stack-top">
        <strong>${safe(item.status || "UNKNOWN")}</strong>
        <span>${fmtNumber(item.count)}</span>
      </div>
      <div class="mini-track">
        <div class="mini-fill" style="width:${Math.max(5, Math.round(item.count / max * 100))}%"></div>
      </div>
      <div class="trade-meta">${fmtNumber(item.operatorHours || 0)}h manual workload</div>
    </div>
  `).join("");
}

function renderChannelLoad(summary) {
  const items = summary.channelLoad || [];
  if (!items.length) {
    els.channelLoad.innerHTML = "<div class=\"ai-empty\">No channel data for these filters.</div>";
    return;
  }
  const max = Math.max(...items.map((item) => item.trades), 1);
  els.channelLoad.innerHTML = items.map((item) => {
    const width = Math.max(4, Math.round((item.trades / max) * 100));
    return `
      <div class="bar-row dashboard-bar-row">
        <strong>${safe(item.channel || "UNKNOWN")}</strong>
        <div class="bar-track" aria-label="${safe(item.channel || "UNKNOWN")} trades">
          <div class="bar-fill" style="width:${width}%"></div>
        </div>
        <span>${fmtNumber(item.trades)}</span>
        <small>${fmtNumber(item.exceptions)} exceptions · ${fmtNumber(item.automationCandidates)} agent candidates · ${fmtNumber(item.operatorHours || 0)}h</small>
      </div>
    `;
  }).join("");
}

function renderPlatformLoad(summary) {
  const items = summary.platformLoad || [];
  if (!items.length) {
    els.platformLoad.innerHTML = "<div class=\"ai-empty\">No platform data for these filters.</div>";
    return;
  }
  els.platformLoad.innerHTML = items.map((item) => `
    <div class="stack-item">
      <div class="stack-top">
        <strong>${safe(item.platform || "UNKNOWN")}</strong>
        <span>${fmtNumber(item.trades)}</span>
      </div>
      <div class="trade-meta">${fmtNumber(item.exceptions)} exceptions · ${fmtNumber(item.operatorHours || 0)}h workload</div>
    </div>
  `).join("");
}

function renderEventTrend(summary) {
  const items = summary.eventTrend || [];
  if (!items.length) {
    els.eventTrend.innerHTML = "<div class=\"ai-empty\">No lifecycle events for these filters.</div>";
    return;
  }
  const max = Math.max(...items.map((item) => item.events), 1);
  els.eventTrend.innerHTML = items.map((item) => `
    <div class="trend-row">
      <span>${safe(item.day)}</span>
      <div class="trend-track">
        <div class="trend-fill" style="width:${Math.max(4, Math.round(item.events / max * 100))}%"></div>
        <div class="trend-fill non-ok" style="width:${Math.max(0, Math.round(item.nonOkEvents / max * 100))}%"></div>
      </div>
      <strong>${fmtNumber(item.events)}</strong>
      <small>${fmtNumber(item.nonOkEvents)} non-OK</small>
    </div>
  `).join("");
}

function renderProcessPressure(summary) {
  const items = summary.processPressure || [];
  if (!items.length) {
    els.processPressure.innerHTML = "<div class=\"ai-empty\">No non-OK process data for these filters.</div>";
    return;
  }
  els.processPressure.innerHTML = items.map((item) => `
    <div class="stack-item">
      <div class="stack-top">
        <strong>${safe(item.process || "UNKNOWN")}</strong>
        <span>${fmtNumber(item.nonOkEvents)}</span>
      </div>
      <div class="trade-meta">${fmtNumber(item.impactedTrades)} impacted trades</div>
    </div>
  `).join("");
}

function renderSettlementHandling(summary) {
  const handling = summary.settlementHandling || {};
  const modes = handling.modes || [];
  const manualOutcomes = handling.manualOutcomes || [];
  if (!modes.length) {
    els.settlementHandling.innerHTML = "<div class=\"ai-empty\">No settlement handling data for these filters.</div>";
    return;
  }
  const maxMode = Math.max(...modes.map((item) => item.trades), 1);
  const maxOutcome = Math.max(...manualOutcomes.map((item) => item.trades), 1);
  const modeRows = modes.map((item) => `
    <div class="stack-item">
      <div class="stack-top">
        <strong>${safe(item.mode)}</strong>
        <span>${fmtNumber(item.trades)}</span>
      </div>
      <div class="mini-track">
        <div class="mini-fill" style="width:${Math.max(5, Math.round(item.trades / maxMode * 100))}%"></div>
      </div>
      <div class="trade-meta">${fmtNumber(item.settled || 0)} settled · ${fmtNumber(item.exceptions || 0)} exceptions · ${fmtNumber(item.operatorHours || 0)}h workload</div>
    </div>
  `).join("");
  const outcomeRows = manualOutcomes.length
    ? manualOutcomes.map((item) => `
      <div class="stack-item">
        <div class="stack-top">
          <strong>${safe(item.outcome)}</strong>
          <span>${fmtNumber(item.trades)}</span>
        </div>
        <div class="mini-track">
          <div class="mini-fill manual-fill" style="width:${Math.max(5, Math.round(item.trades / maxOutcome * 100))}%"></div>
        </div>
        <div class="trade-meta">
          ${fmtNumber(item.settled || 0)} settled · ${fmtNumber(item.operatorHours || 0)}h workload
          ${item.statuses?.length ? ` · statuses ${item.statuses.map(safe).join(", ")}` : ""}
        </div>
      </div>
    `).join("")
    : "<div class=\"ai-empty\">No manual settlement outcomes for these filters.</div>";

  els.settlementHandling.innerHTML = `
    <div class="settlement-handling-grid">
      <div>
        <div class="mini-heading">Handling mode</div>
        <div class="stack-list compact-stack">${modeRows}</div>
      </div>
      <div>
        <div class="mini-heading">Manual outcome signals</div>
        <div class="stack-list compact-stack">${outcomeRows}</div>
      </div>
    </div>
  `;
}

function populateMarketFilter(summary) {
  const currentTradeMarket = els.marketFilter.value || "ALL";
  const currentReportMarket = els.reportMarket.value || "ALL";
  const currentDashboardMarket = els.dashboardMarket.value || "ALL";
  const currentDashboardStatus = els.dashboardStatus.value || "ALL";
  const markets = summary.markets?.length
    ? summary.markets
    : summary.byMarket.map((item) => item.market);
  const options = `
    <option value="ALL">All markets</option>
    ${markets.map((market) => `<option value="${safe(market)}">${safe(market)}</option>`).join("")}
  `;
  els.marketFilter.innerHTML = options;
  els.reportMarket.innerHTML = options;
  els.dashboardMarket.innerHTML = options;
  els.marketFilter.value = [...els.marketFilter.options].some((option) => option.value === currentTradeMarket) ? currentTradeMarket : "ALL";
  els.reportMarket.value = [...els.reportMarket.options].some((option) => option.value === currentReportMarket) ? currentReportMarket : "ALL";
  els.dashboardMarket.value = [...els.dashboardMarket.options].some((option) => option.value === currentDashboardMarket) ? currentDashboardMarket : "ALL";
  if (summary.statuses?.length) {
    const statusOptions = `
      <option value="ALL">All statuses</option>
      ${summary.statuses.map((status) => `<option value="${safe(status)}">${safe(status)}</option>`).join("")}
    `;
    els.reportStatus.innerHTML = statusOptions;
    els.dashboardStatus.innerHTML = statusOptions;
    els.dashboardStatus.value = [...els.dashboardStatus.options].some((option) => option.value === currentDashboardStatus) ? currentDashboardStatus : "ALL";
  }
}

function renderTrades() {
  els.tradeCount.textContent = `${state.exceptions.length} current exceptions`;
  if (!state.exceptions.length) {
    els.tradeList.innerHTML = els.tradeSearch.value.trim()
      ? "<div class=\"ai-empty\">No current exception found for this trade ID.</div>"
      : "<div class=\"ai-empty\">No current exceptions matched.</div>";
    return;
  }
  els.tradeList.innerHTML = state.exceptions.map((exception) => {
    const isActive = exception.tradeId === state.selectedTradeId;
    const statusClass = exception.riskScore > 80 ? "breach" : exception.riskScore > 65 ? "risk" : "";
    return `
      <button class="trade-card ${isActive ? "active" : ""}" data-trade-id="${safe(exception.tradeId)}">
        <div class="trade-title">
          <span>${safe(exception.tradeId)}</span>
          <span>${safe(exception.market)}</span>
        </div>
        <div class="trade-meta">${safe(exception.client)} · ${safe(exception.queue || "Operations queue")}</div>
        <div class="pill-row">
          <span class="pill ${statusClass}">${safe(exception.status || "OPEN")}</span>
          <span class="pill">${safe(exception.exceptionLabel || exception.exceptionType || "Exception")}</span>
          <span class="pill">Risk ${exception.riskScore}</span>
          <span class="pill">${exception.operatorMinutes} min</span>
          <span class="pill">${exception.ageDays}d</span>
        </div>
      </button>
    `;
  }).join("");

  document.querySelectorAll(".trade-card").forEach((card) => {
    card.addEventListener("click", () => selectException(card.dataset.tradeId));
  });
}

async function loadTrades() {
  const rawTradeId = els.tradeSearch.value.trim();
  const tradeId = rawTradeId.match(/\b(?:DEMO-\d+|A[A-Z0-9]{9,24})\b/i)?.[0]?.toUpperCase() || "";
  if (rawTradeId && !tradeId) {
    state.exceptions = [];
    state.selectedException = null;
    state.selectedTradeId = null;
    state.selectedTrade = null;
    state.selectedTradeDetails = null;
    state.investigation = null;
    renderTrades();
    renderInvestigationEmpty();
    clearRag();
    return;
  }
  const params = new URLSearchParams({ limit: "80" });
  if (tradeId) params.set("tradeId", tradeId);
  state.exceptions = await api(`/api/exceptions?${params}`);
  if (!state.exceptions.some((exception) => exception.tradeId === state.selectedTradeId)) {
    state.selectedException = null;
    state.selectedTradeId = null;
    state.selectedTrade = null;
    state.selectedTradeDetails = null;
    state.investigation = null;
    renderInvestigationEmpty();
    clearRag();
  }
  renderTrades();
}

async function selectTrade(tradeId, options = {}) {
  const normalizedTradeId = tradeId.trim().toUpperCase();
  const details = await api(`/api/trades/${encodeURIComponent(normalizedTradeId)}`);
  const selectedException = state.exceptions.find((exception) => exception.tradeId === normalizedTradeId) || null;
  state.selectedTradeId = normalizedTradeId;
  state.selectedTradeDetails = details;
  state.selectedTrade = state.selectedTradeDetails.trade;
  state.selectedException = options.fromExceptionWorkbench ? selectedException : null;
  state.investigation = null;
  state.auditPackage = null;
  if (!options.preserveSelectedEvent) state.selectedEvent = null;
  els.trade360TradeId.value = normalizedTradeId;
  renderTrades();
  renderTrade360();
  renderInvestigationEmpty();
  clearRag();
  if (state.selectedEvent) {
    renderSelectedEvent();
  } else {
    renderAuditEmpty();
  }
  if (!options.silentView) switchView("trade360");
}

async function selectException(tradeId) {
  await selectTrade(tradeId, { silentView: true, fromExceptionWorkbench: true });
}

async function loadTrade360Trade() {
  const rawTradeId = els.trade360TradeId.value.trim();
  const tradeId = extractTradeId(rawTradeId) || rawTradeId.toUpperCase();
  if (!tradeId) return;
  els.loadTrade360Trade.disabled = true;
  els.loadTrade360Trade.textContent = "Loading...";
  try {
    await selectTrade(tradeId, { silentView: true });
    switchView("trade360");
  } catch (error) {
    els.selectedTradeLabel.textContent = `No trade found for ${tradeId}`;
    els.tradeDocument.textContent = `No trade found for ${tradeId}.\n\nPaste an TradeStore reference such as DEMO-000001.`;
    els.timeline.innerHTML = "";
  } finally {
    els.loadTrade360Trade.disabled = false;
    els.loadTrade360Trade.textContent = "Load Trade";
  }
}

function renderTrade360() {
  const details = state.selectedTradeDetails;
  if (!details) {
    els.selectedTradeLabel.textContent = "No trade selected";
    els.tradeDocument.textContent = "";
    els.timeline.innerHTML = "";
    return;
  }

  const { newUseCases, ...tradeForDisplay } = details.trade;
  const doc = {
    dataModel: {
      trades: "One document per trade with current state and business attributes.",
      trade_events: "Append-only lifecycle events keyed by tradeId.",
      note: "Trade 360 composes both collections at read time; lifecycle events are not physically embedded in the trade document."
    },
    trade: tradeForDisplay,
    lifecycleEvents: details.events.map((event) => ({
      source: event.source,
      type: event.type,
      status: event.status,
      timestamp: event.timestamp,
      summary: event.summary
    })),
    agentActions: details.agentActions
  };

  els.selectedTradeLabel.textContent = `${details.trade.id} · ${details.trade.market} · ${details.trade.status}`;
  els.tradeDocument.textContent = JSON.stringify(doc, null, 2);
  els.timeline.innerHTML = details.events.map((event) => `
    <div class="timeline-item">
      <div class="timeline-time">${fmtDate(event.timestamp)}</div>
      <div class="timeline-body">
        <strong>${safe(event.source)} · ${safe(event.type)}</strong>
        <p>${safe(event.summary)}</p>
        <div class="pill-row"><span class="pill">${safe(event.status)}</span></div>
        ${event.payload ? `<pre class="event-payload">${safe(JSON.stringify(event.payload, null, 2))}</pre>` : ""}
      </div>
    </div>
  `).join("");
}

function populateEventFilters(facets) {
  const options = (items) => items.map((item) => `<option value="${safe(item)}">${safe(item)}</option>`).join("");
  const countedOptions = (items) => (items || [])
    .map((item) => `<option value="${safe(item.value)}">${safe(item.value)}${item.count == null ? "" : ` (${fmtNumber(item.count)})`}</option>`)
    .join("");
  const sourceItems = facets.sourceCounts?.length
    ? facets.sourceCounts
    : (facets.sources || []).map((value) => ({ value, count: null }));
  els.eventSourceFilter.innerHTML = `<option value="ALL">All audit sources</option>${countedOptions(sourceItems)}`;
  els.eventProcessFilter.innerHTML = `<option value="ALL">All processes</option>${countedOptions(facets.processCounts)}`;
  els.eventSettlementPlatformFilter.innerHTML = `<option value="ALL">All settlement platforms</option>${countedOptions(facets.settlementPlatformCounts)}`;
  els.eventMediaInFilter.innerHTML = `<option value="ALL">All input channels</option>${countedOptions(facets.mediaInCounts)}`;
  els.eventStatusFilter.innerHTML = `<option value="ALL">All statuses</option>${options(facets.statuses)}`;
  els.eventTypeFilter.innerHTML = `<option value="ALL">All types</option>${options(facets.types)}`;
}

async function runEventQuery() {
  const query = els.eventQueryText.value.trim();
  const params = new URLSearchParams({
    q: query,
    source: els.eventSourceFilter.value,
    process: els.eventProcessFilter.value,
    settlementPlatform: els.eventSettlementPlatformFilter.value,
    mediaIn: els.eventMediaInFilter.value,
    status: els.eventStatusFilter.value,
    type: els.eventTypeFilter.value,
    start: isoFromDateTimeLocal(els.eventStartFilter.value),
    end: isoFromDateTimeLocal(els.eventEndFilter.value),
    limit: "80"
  });
  const explicitTradeId = query.match(/\b(?:DEMO-\d+|A[A-Z0-9]{9,24})\b/i)?.[0]?.toUpperCase();
  if (explicitTradeId) params.set("tradeId", explicitTradeId);
  state.eventResults = await api(`/api/events?${params}`);
  renderEventResults();
}

function renderEventResults() {
  if (!state.eventResults.length) {
    els.eventResults.innerHTML = "<div class=\"ai-empty\">No events matched this query.</div>";
    return;
  }

  els.eventResults.innerHTML = `
    <div class="event-table">
      <div class="event-row event-head">
        <span>Time</span>
        <span>Trade</span>
        <span>Source</span>
        <span>Type</span>
        <span>Event status after</span>
        <span>Current trade status</span>
      </div>
      ${state.eventResults.map((event) => `
        <button class="event-row event-hit ${state.selectedEvent?.id === event.id ? "active" : ""}" data-event-id="${safe(event.id)}">
          <span>${safe(fmtDate(event.timestamp))}</span>
          <span class="event-trade-id">${safe(event.tradeId)}</span>
          <span>${safe(event.source)}</span>
          <span>${safe(event.type)}</span>
          <span class="event-status-chip has-tooltip ${eventRequiresAttention(event) ? "non-ok" : ""}" data-tooltip="${safe(nonOkTooltip(event))}" tabindex="0">${safe(event.status)}</span>
          <span class="event-status-chip trade-state">${safe(event.tradeStatus || "UNKNOWN")}</span>
          <small>${safe(event.summary)}</small>
          ${event.payload ? `<small class="event-json">${safe(JSON.stringify(event.payload))}</small>` : ""}
        </button>
      `).join("")}
    </div>
  `;

  document.querySelectorAll(".event-hit").forEach((row) => {
    row.addEventListener("click", () => selectEvent(row.dataset.eventId));
  });
}

async function selectEvent(eventId) {
  const event = state.eventResults.find((item) => item.id === eventId);
  if (!event) return;
  state.selectedEvent = event;
  await selectTrade(event.tradeId, { silentView: true, preserveSelectedEvent: true });
  renderEventResults();
  renderSelectedEvent();
}

function renderSelectedEvent() {
  const event = state.selectedEvent;
  if (!event) return renderAuditEmpty();
  if (els.auditTradeLabel) {
    els.auditTradeLabel.textContent = `${event.tradeId} · ${event.type}`;
  }
  els.auditOutput.innerHTML = `
    <div class="event-detail">
      <div class="event-detail-header">
        <strong>${safe(event.source)} · ${safe(event.type)}</strong>
        <span class="status-badge has-tooltip ${eventRequiresAttention(event) ? "non-ok" : ""}" data-tooltip="${safe(nonOkTooltip(event))}" tabindex="0">${safe(event.status)}</span>
      </div>
      <p>${safe(event.summary)}</p>
      <div class="audit-summary">
        <div>
          <span>Trade</span>
          <strong>${safe(event.tradeId)}</strong>
        </div>
        <div>
          <span>Trade status</span>
          <strong>${safe(event.tradeStatus || state.selectedTrade?.status || "UNKNOWN")}</strong>
        </div>
        <div>
          <span>Timestamp</span>
          <strong>${safe(fmtDate(event.timestamp))}</strong>
        </div>
        <div>
          <span>Event id</span>
          <strong>${safe(event.id)}</strong>
        </div>
      </div>
      ${event.payload ? `<pre class="event-payload">${safe(JSON.stringify(event.payload, null, 2))}</pre>` : ""}
      <button id="auditFromEvent" class="button primary">Audit Selected Trade</button>
    </div>
  `;
  document.querySelector("#auditFromEvent")?.addEventListener("click", auditSelectedTrade);
}

function renderAuditEmpty() {
  if (els.auditTradeLabel) {
    els.auditTradeLabel.textContent = state.selectedTradeId || "Selected trade";
  }
  if (!state.auditPackage && els.auditOutput) {
    els.auditOutput.innerHTML = state.selectedTradeId
      ? `Ready to audit ${safe(state.selectedTradeId)}.`
      : "Select a trade and generate an audit package.";
  }
}

async function auditSelectedTrade() {
  if (!state.selectedTradeId) return;
  state.auditPackage = await api(`/api/trades/${encodeURIComponent(state.selectedTradeId)}/audit`);
  renderAuditPackage();
  switchView("querylab");
}

function renderAuditPackage() {
  const audit = state.auditPackage;
  if (!audit) return renderAuditEmpty();
  els.auditTradeLabel.textContent = audit.tradeId;
  els.auditOutput.innerHTML = `
    <div class="audit-summary">
      <div class="metric">
        <span>Events</span>
        <strong>${audit.summary.eventCount}</strong>
      </div>
      <div class="metric">
        <span>Sources</span>
        <strong>${audit.summary.sourceCount}</strong>
      </div>
      <div class="metric">
        <span>Non-OK events <span class="metric-info has-tooltip" data-tooltip="${safe(nonOkMetricTooltip())}" tabindex="0">?</span></span>
        <strong>${audit.summary.exceptionEventCount}</strong>
      </div>
      <div class="metric">
        <span>Status</span>
        <strong>${safe(audit.summary.currentStatus)}</strong>
      </div>
    </div>
    <div class="audit-query">
      <strong>Collections used by the audit package</strong>
      <p class="audit-query-note">Two collections are used: <code>trades</code> for the trade state and <code>trade_events</code> for the ordered lifecycle history.</p>
      <details class="query-details">
        <summary>Audit summary aggregation</summary>
        <pre>db.trade_events.aggregate([
  { $match: { tradeId: "${safe(audit.tradeId)}" } },
  {
    $group: {
      _id: "$tradeId",
      eventCount: { $sum: 1 },
      sources: { $addToSet: "$source" },
      nonOkEvents: {
        $sum: { $cond: ["$requiresAttention", 1, 0] }
      },
      firstEventAt: { $min: "$timestamp" },
      lastEventAt: { $max: "$timestamp" }
    }
  },
  {
    $project: {
      _id: 0,
      tradeId: "$_id",
      eventCount: 1,
      sourceCount: { $size: "$sources" },
      sources: 1,
      nonOkEvents: 1,
      firstEventAt: 1,
      lastEventAt: 1
    }
  }
])</pre>
      </details>
      <details class="query-details">
        <summary>Source and non-OK breakdown</summary>
        <pre>db.trade_events.aggregate([
  { $match: { tradeId: "${safe(audit.tradeId)}" } },
  {
    $group: {
      _id: "$source",
      events: { $sum: 1 },
      nonOkEvents: {
        $sum: { $cond: ["$requiresAttention", 1, 0] }
      }
    }
  },
  { $sort: { _id: 1 } }
])</pre>
      </details>
      <details class="query-details">
        <summary>Lifecycle events list</summary>
        <pre>db.trade_events
  .find({ tradeId: "${safe(audit.tradeId)}" })
  .sort({ timestamp: 1, id: 1 })</pre>
      </details>
    </div>
    <div class="audit-list-heading">Lifecycle Events</div>
    <div class="audit-events">
      ${renderAuditEvents(audit.events)}
    </div>
  `;
}

function renderInvestigationEmpty() {
  els.aiPanel.className = "ai-empty";
  els.aiPanel.innerHTML = state.selectedException && state.selectedTrade
    ? `
      <p>Selected exception ${safe(state.selectedException.id || state.selectedException.exceptionType)} for ${safe(state.selectedTrade.id)}. Run the investigation to retrieve evidence and propose an action.</p>
      <button id="runInvestigationInline" class="button primary">Run AI Investigation</button>
    `
    : "Select a current exception on the left to run an AI investigation.";
  document.querySelector("#runInvestigationInline")?.addEventListener("click", runInvestigation);
}

function buildMongoInteraction(result) {
  const trade = result.trade;
  const exceptionFilter = trade.exceptionType
    ? `,\n        filter: { exceptionType: ${JSON.stringify(trade.exceptionType)} }`
    : "";
  const knowledgeFilter = trade.exceptionType
    ? `,\n        filter: { "metadata.exceptionType": ${JSON.stringify(trade.exceptionType)} }`
    : "";
  const promptContext = {
    trade: {
      tradeId: trade.id,
      status: trade.status,
      market: trade.market,
      currentQueue: trade.currentQueue,
      exceptionType: trade.exceptionType || null,
      rootCause: trade.rootCause || null
    },
    lifecycleEvents: "Loaded from trade_events and ordered by timestamp",
    similarCases: result.similarCases.map((item) => ({
      id: item.id,
      title: item.title,
      similarity: Math.round(item.similarity * 100) / 100
    })),
    runbookEvidence: result.knowledge.map((item) => ({
      id: item.id,
      title: item.title,
      score: Math.round(item.score * 100) / 100
    })),
    guardrails: result.guardrails
  };

  return [
    {
      title: "1. Read the selected trade",
      text: "The investigation starts with the current trade state from the trade document.",
      query: `db.trades.findOne({ tradeId: ${JSON.stringify(trade.id)} })`
    },
    {
      title: "2. Read the lifecycle audit trail",
      text: "Lifecycle evidence is loaded from the append-only event stream and sorted by immutable event time.",
      query: `db.trade_events
  .find({ tradeId: ${JSON.stringify(trade.id)} })
  .sort({ timestamp: 1 })`
    },
    {
      title: "3. Retrieve similar resolved cases",
      text: "In the live Atlas demo this can be backed by VoyageAI embeddings and MongoDB Atlas Vector Search.",
      query: `db.resolved_cases.aggregate([
  {
    $vectorSearch: {
      index: "resolved_cases_vector_index",
      path: "embedding",
      queryVector: <VoyageAI embedding for trade exception>,
      numCandidates: 100,
      limit: 4${exceptionFilter}
    }
  },
  {
    $project: {
      title: 1,
      lifecycleSummary: 1,
      resolutionSummary: 1,
      score: { $meta: "vectorSearchScore" }
    }
  }
])`
    },
    {
      title: "4. Retrieve procedures and runbook chunks",
      text: "The same pattern retrieves policy and operating procedure chunks for grounded recommendations.",
      query: `db.knowledge_chunks.aggregate([
  {
    $vectorSearch: {
      index: "knowledge_vector_index",
      path: "embedding",
      queryVector: <VoyageAI embedding for investigation question>,
      numCandidates: 100,
      limit: 4${knowledgeFilter}
    }
  },
  {
    $project: {
      title: 1,
      text: 1,
      metadata: 1,
      score: { $meta: "vectorSearchScore" }
    }
  }
])`
    },
    {
      title: "5. Send grounded context to the LLM",
      text: "Only the selected trade, lifecycle events, retrieved evidence, and guardrails are used to produce the recommendation.",
      query: JSON.stringify(promptContext, null, 2)
    },
    {
      title: "6. Write only after operator approval",
      text: "The LLM proposes the action, but the application writes the approved action back to MongoDB after the operator clicks approve.",
      query: `db.agent_actions.insertOne({
  tradeId: ${JSON.stringify(trade.id)},
  title: ${JSON.stringify(result.proposedAction.title)},
  queue: ${JSON.stringify(result.proposedAction.queue)},
  status: "APPROVED_FOR_EXECUTION",
  evidence: ${JSON.stringify(result.similarCases.slice(0, 2).map((item) => item.id))},
  draftMessage: ${JSON.stringify(result.proposedAction.draftMessage)}
})`
    }
  ];
}

function renderMongoInteraction(result) {
  return `
    <div class="llm-mongo-flow">
      <div>
        <strong>How the LLM interacts with MongoDB</strong>
        <p>The application retrieves evidence from MongoDB, passes a grounded context package to the model, then writes back only the approved action.</p>
      </div>
      <div class="llm-step-list">
        ${buildMongoInteraction(result).map((step) => `
          <details class="query-details">
            <summary>${safe(step.title)}</summary>
            <p>${safe(step.text)}</p>
            <pre><code>${safe(step.query)}</code></pre>
          </details>
        `).join("")}
      </div>
    </div>
  `;
}

async function runInvestigation(event) {
  if (!state.selectedTradeId || !state.selectedException) return;
  const trigger = event?.currentTarget;
  const originalLabel = trigger?.textContent;
  if (trigger) {
    trigger.disabled = true;
    trigger.textContent = "Investigating...";
  }
  els.aiPanel.className = "ai-empty";
  els.aiPanel.textContent = "Investigating lifecycle evidence, similar cases, and runbooks...";
  try {
    state.investigation = await api("/api/copilot/investigate", {
      method: "POST",
      body: JSON.stringify({ tradeId: state.selectedTradeId })
    });
    renderInvestigation();
    renderRag();
  } catch (error) {
    els.aiPanel.className = "ai-callout error";
    els.aiPanel.innerHTML = `
      <strong>Investigation failed</strong>
      <p>${safe(error.message)}</p>
    `;
    if (trigger && originalLabel) trigger.textContent = originalLabel;
  } finally {
    if (trigger) trigger.disabled = false;
  }
}

function renderInvestigation() {
  const result = state.investigation;
  if (!result) return renderInvestigationEmpty();
  els.aiPanel.className = "ai-result";
  els.aiPanel.innerHTML = `
    <div class="ai-callout">
      <strong>LLM grounding</strong>
      <div class="pill-row">
        <span class="pill">${result.llm?.used ? "LLM used" : "LLM fallback"}</span>
      </div>
      ${result.llm?.error ? `<p class="assistant-error">${safe(result.llm.error)}</p>` : ""}
    </div>
    <div class="ai-callout">
      <strong>Root cause</strong>
      <p>${safe(result.rootCause)}</p>
    </div>
    <div class="ai-callout">
      <strong>AI summary</strong>
      <p>${safe(result.aiSummary)}</p>
    </div>
    ${renderMongoInteraction(result)}
    <div class="ai-metrics">
      <div class="metric">
        <span>Confidence</span>
        <strong>${Math.round(result.confidence * 100)}%</strong>
      </div>
      <div class="metric">
        <span>Similar cases</span>
        <strong>${result.similarCases.length}</strong>
      </div>
    </div>
    <div class="ai-callout">
      <strong>Operational impact</strong>
      <p>${safe(result.impact)}</p>
    </div>
    <div class="agent-action">
      <strong>${safe(result.proposedAction.title)}</strong>
      <p>${safe(result.proposedAction.draftMessage)}</p>
      <div class="pill-row">
        <span class="pill">${safe(result.proposedAction.queue)}</span>
        <span class="pill">Approval required</span>
      </div>
      <button id="approveAction" class="button primary">Approve Agent Action</button>
    </div>
  `;
  document.querySelector("#approveAction").addEventListener("click", approveAction);
}

function clearRag() {
  els.similarCases.innerHTML = "";
  els.knowledgeChunks.innerHTML = "";
  els.guardrails.innerHTML = "";
}

function renderRag() {
  const result = state.investigation;
  if (!result) return clearRag();
  if (!state.selectedException) return clearRag();
  if (result.trade?.id !== state.selectedTradeId) return clearRag();
  els.similarCases.innerHTML = result.similarCases.map((item) => `
    <div class="evidence-card">
      <strong>${safe(item.title)}</strong>
      <p>${safe(item.lifecycleSummary)}</p>
      <p>${safe(item.resolutionSummary)}</p>
      <span class="score">Similarity ${Math.round(item.similarity * 100)}% · resolved in ${item.resolutionTimeHours}h</span>
    </div>
  `).join("");
  els.knowledgeChunks.innerHTML = result.knowledge.map((item) => `
    <div class="evidence-card">
      <strong>${safe(item.title)}</strong>
      <p>${safe(item.text)}</p>
      <span class="score">${safe(item.type)} · score ${Math.round(item.score * 100)}%</span>
    </div>
  `).join("");
  els.guardrails.innerHTML = result.guardrails.map((item) => `
    <div class="guardrail">${safe(item)}</div>
  `).join("");
}

async function approveAction() {
  if (!state.selectedTradeId) return;
  const button = document.querySelector("#approveAction");
  button.disabled = true;
  button.textContent = "Approving...";
  const action = await api("/api/agent/approve", {
    method: "POST",
    body: JSON.stringify({
      tradeId: state.selectedTradeId,
      approvedBy: "Workshop operator"
    })
  });
  button.textContent = "Approved";
  const confirmation = document.createElement("div");
  confirmation.className = "ai-callout";
  confirmation.innerHTML = `
    <strong>Audit trail updated</strong>
    <p>${safe(action.title)} was approved for ${safe(action.queue)}. Evidence: ${safe(action.evidence.join(", "))}.</p>
  `;
  els.aiPanel.appendChild(confirmation);
  state.selectedTradeDetails = await api(`/api/trades/${encodeURIComponent(state.selectedTradeId)}`);
  renderTrade360();
}

function renderAssistantMessages() {
  if (!state.assistantMessages.length) {
    els.assistantMessages.innerHTML = `
      <div class="assistant-message assistant">
        Ask about an TradeStore trade ID such as DEMO-000001, current exceptions, ownership, non-OK lifecycle events, or automation candidates.
      </div>
    `;
    return;
  }

  els.assistantMessages.innerHTML = state.assistantMessages.map((message) => `
    <div class="assistant-message ${safe(message.role)}">
      ${safe(message.text)}
    </div>
  `).join("");
  els.assistantMessages.scrollTop = els.assistantMessages.scrollHeight;
}

function renderAssistantEvidence(result) {
  els.assistantEvidence.innerHTML = `
    <div class="assistant-grounding">
      <strong>LLM response</strong>
      <div class="pill-row">
        <span class="pill">${result.llm?.used ? "LLM used" : "LLM fallback"}</span>
      </div>
      ${result.llm?.error ? `<p class="assistant-error">${safe(result.llm.error)}</p>` : ""}
    </div>
    <div class="assistant-grounding">
      <strong>MongoDB queries used</strong>
      ${result.queries.map((item) => `
        <details class="query-details">
          <summary>${safe(item.title)}</summary>
          <pre><code>${safe(item.query)}</code></pre>
        </details>
      `).join("")}
    </div>
    <div class="assistant-grounding">
      <strong>Evidence</strong>
      ${result.evidence.length ? result.evidence.map((event) => `
        <div class="evidence-card">
          <strong>${safe(event.source || event.id)} · ${safe(event.type || event.title || "")}</strong>
          <p>${safe(event.summary || event.text || "")}</p>
          <span class="score">${safe(event.status || "")}${event.timestamp ? ` · ${safe(fmtDate(event.timestamp))}` : ""}</span>
        </div>
      `).join("") : "<div class=\"ai-empty\">No lifecycle events were required for this answer.</div>"}
    </div>
    <div class="assistant-grounding">
      <strong>Records</strong>
      ${result.records.slice(0, 6).map((record) => `
        <div class="evidence-card">
          <strong>${safe(record.tradeId || record.id || record.title)}${record.market ? ` · ${safe(record.market)}` : ""}${record.status ? ` · ${safe(record.status)}` : ""}</strong>
          <p>${safe(record.exceptionLabel || record.securityName || record.text || "")}</p>
          ${record.operatorMinutes ? `<span class="score">${record.operatorMinutes} operator minutes</span>` : ""}
        </div>
      `).join("") || "<div class=\"ai-empty\">No records returned.</div>"}
    </div>
  `;
}

function resolveAssistantQuestion(question) {
  const trimmed = question.trim();
  if (/this position/i.test(trimmed) && !/\b(?:DEMO-\d+|A[A-Z0-9]{9,24})\b/i.test(trimmed)) {
    return `${trimmed} ${state.selectedTradeId || "DEMO-000001"}`;
  }
  return trimmed;
}

async function askAssistant(questionOverride) {
  const question = resolveAssistantQuestion(questionOverride || els.assistantQuestion.value);
  if (!question) return;
  state.assistantMessages.push({ role: "user", text: question });
  state.assistantMessages.push({ role: "assistant", text: "Reading MongoDB evidence..." });
  renderAssistantMessages();
  els.askAssistant.disabled = true;
  try {
    const result = await api("/api/assistant/ask", {
      method: "POST",
      body: JSON.stringify({ question })
    });
    state.assistantMessages.pop();
    state.assistantMessages.push({ role: "assistant", text: result.answer });
    renderAssistantMessages();
    renderAssistantEvidence(result);
    els.assistantQuestion.value = "";
  } catch (error) {
    state.assistantMessages.pop();
    state.assistantMessages.push({ role: "assistant", text: `Assistant failed: ${error.message}` });
    renderAssistantMessages();
  } finally {
    els.askAssistant.disabled = false;
  }
}

async function generateReport() {
  els.reportOutput.textContent = "Generating packet from TradeStore evidence...";
  els.downloadReport.disabled = true;
  const report = await api("/api/reports/generate", {
    method: "POST",
    body: JSON.stringify({
      scope: els.reportScope.value,
      market: els.reportMarket.value,
      status: els.reportStatus.value,
      start: isoFromDateTimeLocal(els.reportStart.value),
      end: isoFromDateTimeLocal(els.reportEnd.value),
      limit: 80
    })
  });
  state.report = report;
  els.downloadReport.disabled = false;
  els.reportOutput.innerHTML = `
    <div class="report-card">
      <div>
        <h3>${safe(report.title)}</h3>
        <p>${safe(report.summary)}</p>
      </div>
      <div class="audit-summary">
        <div><span>Trades</span><strong>${fmtNumber(report.metrics.tradeCount)}</strong></div>
        <div><span>Events</span><strong>${fmtNumber(report.metrics.eventCount)}</strong></div>
        <div><span>Non-OK events</span><strong>${fmtNumber(report.metrics.nonOkEventCount)}</strong></div>
        <div><span>Markets</span><strong>${fmtNumber(report.metrics.marketCount)}</strong></div>
      </div>
      <div class="pill-row">
        ${Object.entries(report.filters).map(([key, value]) => `<span class="pill">${safe(key)}: ${safe(value || "ALL")}</span>`).join("")}
      </div>
      <div class="report-records">
        ${report.records.map((record) => `
          <div class="report-record">
            <div class="report-record-top">
              <strong>${safe(record.tradeId)} · ${safe(record.market)} · ${safe(record.status)}</strong>
              <span>${safe(record.client)}</span>
            </div>
            <p>${safe(record.securityName)} · ${safe(record.exceptionLabel || "No exception")}</p>
            <div class="mini-event-list">
              ${record.events.map((event) => `
                <div>
                  <span>${safe(fmtDate(event.timestamp))}</span>
                  <strong>${safe(event.source)} · ${safe(event.type)}</strong>
                  <span>${safe(event.status)}</span>
                  <p>${safe(event.summary)}</p>
                </div>
              `).join("")}
            </div>
          </div>
        `).join("") || "<div class=\"ai-empty\">No records matched these filters.</div>"}
      </div>
      <details class="query-details">
        <summary>Report query pattern</summary>
        <pre><code>${safe(report.queryPattern)}</code></pre>
      </details>
      <div class="pill-row">
        ${report.sourceCollections.map((item) => `<span class="pill">${safe(item)}</span>`).join("")}
      </div>
    </div>
  `;
}

function downloadReport() {
  if (!state.report) return;
  const blob = new Blob([JSON.stringify(state.report, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${state.report.id}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

async function init() {
  if (window.location.protocol === "file:") {
    throw new Error("Open the demo through the Node server at http://127.0.0.1:4173. Atlas writes do not run from file://.");
  }

  document.querySelectorAll(".nav-item").forEach((button) => {
    button.addEventListener("click", () => switchView(button.dataset.view));
  });
  els.refreshTrades.addEventListener("click", loadTrades);
  els.tradeSearch.addEventListener("input", () => {
    els.tradeSearch.value = els.tradeSearch.value.toUpperCase();
    window.clearTimeout(els.tradeSearch._timer);
    els.tradeSearch._timer = window.setTimeout(loadTrades, 180);
  });
  els.marketFilter.closest(".filters")?.classList.add("workbench-filters");
  els.marketFilter.style.display = "none";
  els.marketFilter.addEventListener("change", loadTrades);
  els.marketFilter.addEventListener("focus", () => ensureSummary());
  els.loadTrade360Trade.addEventListener("click", loadTrade360Trade);
  els.trade360TradeId.addEventListener("keydown", (event) => {
    if (event.key === "Enter") loadTrade360Trade();
  });
  els.auditSelectedTrade.addEventListener("click", auditSelectedTrade);
  els.runEventQuery.addEventListener("click", runEventQuery);
  els.eventQueryText.addEventListener("input", () => {
    window.clearTimeout(els.eventQueryText._timer);
    els.eventQueryText._timer = window.setTimeout(runEventQuery, 180);
  });
  els.eventSourceFilter.addEventListener("change", runEventQuery);
  els.eventProcessFilter.addEventListener("change", runEventQuery);
  els.eventSettlementPlatformFilter.addEventListener("change", runEventQuery);
  els.eventMediaInFilter.addEventListener("change", runEventQuery);
  els.eventStatusFilter.addEventListener("change", runEventQuery);
  els.eventTypeFilter.addEventListener("change", runEventQuery);
  els.eventSourceFilter.addEventListener("focus", () => ensureEventFacets());
  els.eventProcessFilter.addEventListener("focus", () => ensureEventFacets());
  els.eventSettlementPlatformFilter.addEventListener("focus", () => ensureEventFacets());
  els.eventMediaInFilter.addEventListener("focus", () => ensureEventFacets());
  els.eventStatusFilter.addEventListener("focus", () => ensureEventFacets());
  els.eventTypeFilter.addEventListener("focus", () => ensureEventFacets());
  els.eventStartFilter.addEventListener("change", runEventQuery);
  els.eventEndFilter.addEventListener("change", runEventQuery);
  [els.dashboardMarket, els.dashboardStatus, els.dashboardStart, els.dashboardEnd].forEach((control) => {
    control.addEventListener("change", refreshDashboard);
  });
  els.resetDashboardFilters.addEventListener("click", () => {
    els.dashboardMarket.value = "ALL";
    els.dashboardStatus.value = "ALL";
    els.dashboardStart.value = "";
    els.dashboardEnd.value = "";
    refreshDashboard();
  });
  els.askAssistant.addEventListener("click", () => askAssistant());
  els.assistantQuestion.addEventListener("keydown", (event) => {
    if (event.key === "Enter") askAssistant();
  });
  document.querySelectorAll(".assistant-prompt").forEach((button) => {
    button.addEventListener("click", () => askAssistant(button.dataset.question));
  });
  els.generateReport.addEventListener("click", generateReport);
  els.downloadReport.addEventListener("click", downloadReport);

  const mode = await api("/api/mode");
  els.modeLabel.textContent = mode.mode === "atlas" ? "Atlas mode" : "Mock mode";
  await ensureEventFacets();
  clearRag();
}

init().catch((error) => {
  console.error(error);
  document.body.innerHTML = `
    <main class="main">
      <section class="panel">
        <h1>Demo failed to start</h1>
        <p>${safe(error.message)}</p>
      </section>
    </main>
  `;
});
