const Expense = require("../models/Expense");
const Phase2PartyGpsTracking = require("../models/Phase2PartyGpsTracking");
const { normalizeClaimDate } = require("./expenseLimitService");

const AUDIT_STATUS_RECORDED = "GPS KM Recorded";
const AUDIT_STATUS_PARTIAL = "GPS KM Partially Recorded";
const AUDIT_STATUS_INCOMPLETE = "GPS Verification Incomplete";
const AUDIT_STATUS_NOT_RECORDED = "GPS KM Not Recorded";

/**
 * Builds an Admin-only Travel Expense GPS audit summary for one salesperson
 * on one Asia/Kolkata date from `phase2_party_gps_tracking` session records.
 *
 * Strictly audit-only:
 * - Never invents or compares against an unconfirmed `claimedKm` field.
 * - Never counts duplicate trackingSessionIds more than once.
 * - Keeps incomplete/suspicious sessions separate from verified KM.
 */
function buildDailyGpsAuditSummary(sessions = []) {
  const uniqueBySessionId = new Map();
  for (const s of sessions) {
    if (!s || !s.trackingSessionId) continue;
    if (!uniqueBySessionId.has(s.trackingSessionId)) {
      uniqueBySessionId.set(s.trackingSessionId, s);
    }
  }

  const dedupedSessions = Array.from(uniqueBySessionId.values());

  let verifiedTotalKm = 0;
  let verifiedSessionsCount = 0;
  let incompleteSessionsCount = 0;
  let suspiciousSessionsCount = 0;
  const partyBreakdown = [];

  for (const s of dedupedSessions) {
    const isVerifiedCompleted =
      s.status === "COMPLETED" && s.verificationStatus === "VERIFIED";
    const isSuspicious = s.verificationStatus === "SUSPICIOUS";
    const isIncomplete =
      s.status === "ACTIVE" ||
      s.status === "INTERRUPTED" ||
      s.verificationStatus === "INCOMPLETE" ||
      s.verificationStatus === "PENDING";

    if (isVerifiedCompleted) {
      verifiedSessionsCount++;
      verifiedTotalKm += Number(s.verifiedDistanceKm || 0);
    } else if (isSuspicious) {
      suspiciousSessionsCount++;
    } else if (isIncomplete) {
      incompleteSessionsCount++;
    }

    partyBreakdown.push({
      trackingSessionId: s.trackingSessionId,
      visitId: s.visitId,
      visitType: s.visitType,
      partyId: s.partyId || "",
      partyName: s.partyName || "",
      status: s.status,
      verificationStatus: s.verificationStatus,
      verifiedDistanceKm: Number((Number(s.verifiedDistanceKm || 0)).toFixed(2)),
      durationSeconds: Number(s.durationSeconds || 0),
      qualityFlags: Array.isArray(s.qualityFlags) ? s.qualityFlags : [],
    });
  }

  verifiedTotalKm = Number(verifiedTotalKm.toFixed(2));

  let auditStatus = AUDIT_STATUS_NOT_RECORDED;
  if (dedupedSessions.length === 0) {
    auditStatus = AUDIT_STATUS_NOT_RECORDED;
  } else if (
    verifiedSessionsCount > 0 &&
    incompleteSessionsCount === 0 &&
    suspiciousSessionsCount === 0
  ) {
    auditStatus = AUDIT_STATUS_RECORDED;
  } else if (
    verifiedSessionsCount > 0 &&
    (incompleteSessionsCount > 0 || suspiciousSessionsCount > 0)
  ) {
    auditStatus = AUDIT_STATUS_PARTIAL;
  } else {
    auditStatus = AUDIT_STATUS_INCOMPLETE;
  }

  return {
    auditStatus,
    verifiedTotalKm,
    verifiedSessionsCount,
    incompleteSessionsCount,
    suspiciousSessionsCount,
    totalSessionsCount: dedupedSessions.length,
    partyBreakdown,
  };
}

/**
 * Extracts Travel category amount safely from MongoDB Expense documents.
 */
function extractTravelAmount(expense) {
  if (
    expense?.categories &&
    typeof expense.categories === "object" &&
    expense.categories.Travel
  ) {
    return Number(expense.categories.Travel.amount || 0);
  }
  if (Array.isArray(expense?.items)) {
    return expense.items
      .filter((i) => String(i?.category || "").toLowerCase().includes("travel"))
      .reduce((sum, i) => sum + Number(i?.amount || 0), 0);
  }
  return 0;
}

/**
 * Generates paginated read-only Expense-to-GPS audit rows without altering any
 * Expense records, status, account_status, or limit decisions.
 */
async function getAdminExpenseGpsAudit({
  date,
  fromDate,
  toDate,
  salespersonId,
  auditStatus,
  page = 1,
  limit = 25,
} = {}) {
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 25));

  const expenseFilter = {};
  if (salespersonId && String(salespersonId).trim()) {
    const cleanId = String(salespersonId).trim();
    expenseFilter.salesPersonId = cleanId;
  }

  const allExpenses = await Expense.find(expenseFilter)
    .sort({ createdAt: -1 })
    .lean();

  const targetDate = date ? normalizeClaimDate(date) : null;
  const targetFrom = fromDate ? normalizeClaimDate(fromDate) : null;
  const targetTo = toDate ? normalizeClaimDate(toDate) : null;

  const filteredExpenses = allExpenses.filter((exp) => {
    const expIstDate = normalizeClaimDate(exp.expenseDate || exp.createdAt);
    if (targetDate && expIstDate !== targetDate) return false;
    if (targetFrom && expIstDate < targetFrom) return false;
    if (targetTo && expIstDate > targetTo) return false;
    return true;
  });

  // Fetch matching GPS sessions in bulk for involved (salespersonId, trackingDate) pairs
  const spIds = Array.from(
    new Set(
      filteredExpenses
        .map((e) => String(e.salesPersonId || "").trim())
        .filter(Boolean)
    )
  );
  const istDates = Array.from(
    new Set(filteredExpenses.map((e) => normalizeClaimDate(e.expenseDate || e.createdAt)))
  );

  const sessionMap = new Map();
  if (spIds.length > 0 && istDates.length > 0) {
    const sessions = await Phase2PartyGpsTracking.find({
      salespersonId: { $in: spIds },
      trackingDate: { $in: istDates },
    })
      .sort({ startTime: 1 })
      .lean();

    for (const s of sessions) {
      const key = `${s.salespersonId}::${s.trackingDate}`;
      if (!sessionMap.has(key)) sessionMap.set(key, []);
      sessionMap.get(key).push(s);
    }
  }

  let rows = filteredExpenses.map((exp) => {
    const spId = String(exp.salesPersonId || "").trim();
    const expDateIst = normalizeClaimDate(exp.expenseDate || exp.createdAt);
    const matchingSessions = sessionMap.get(`${spId}::${expDateIst}`) || [];
    const gpsAudit = buildDailyGpsAuditSummary(matchingSessions);

    return {
      expenseId: exp.expenseId || exp.id || String(exp._id),
      salesPersonId: spId,
      salesPersonName: exp.salesPersonName || "",
      expenseDateIST: expDateIst,
      travelAmount: extractTravelAmount(exp),
      totalAmount: Number(exp.totalAmount || 0),
      expenseStatus: exp.status || "Pending",
      accountStatus: exp.account_status || "Pending",
      gpsAudit,
    };
  });

  if (auditStatus && String(auditStatus).trim()) {
    const want = String(auditStatus).trim().toLowerCase();
    rows = rows.filter(
      (r) => r.gpsAudit.auditStatus.toLowerCase() === want
    );
  }

  const total = rows.length;
  const startIdx = (safePage - 1) * safeLimit;
  const pagedRows = rows.slice(startIdx, startIdx + safeLimit);

  return {
    page: safePage,
    limit: safeLimit,
    total,
    data: pagedRows,
  };
}

module.exports = {
  AUDIT_STATUS_RECORDED,
  AUDIT_STATUS_PARTIAL,
  AUDIT_STATUS_INCOMPLETE,
  AUDIT_STATUS_NOT_RECORDED,
  buildDailyGpsAuditSummary,
  extractTravelAmount,
  getAdminExpenseGpsAudit,
};
