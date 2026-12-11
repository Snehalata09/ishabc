const mongoose = require("mongoose");

/**
 * Normalizes a date input to YYYY-MM-DD (using Asia/Kolkata for defaults).
 */
function normalizeClaimDate(rawDate) {
  if (typeof rawDate === "string") {
    const trimmed = rawDate.trim();
    const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) {
      return match[1];
    }
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      return new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Kolkata",
      }).format(parsed);
    }
  } else if (rawDate instanceof Date && !Number.isNaN(rawDate.getTime())) {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
    }).format(rawDate);
  }

  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
  }).format(new Date());
}

/**
 * Resolves numeric employee_id from request payload or headers.
 */
function resolveEmployeeId(data = {}, req = null) {
  const candidates = [
    data.employee_id,
    data.employeeId,
    data.salesPersonId,
    req?.query?.employee_id,
    req?.query?.salesPersonId,
    req?.headers?.["x-staff-id"],
    req?.headers?.["x-user-id"],
    req?.phase2Auth?.staffId,
  ];

  for (const val of candidates) {
    if (val !== undefined && val !== null) {
      const str = String(val).trim();
      if (str.length > 0 && str !== "undefined" && str !== "null") {
        const num = Number(str);
        if (!Number.isNaN(num) && Number.isFinite(num)) {
          return num;
        }
      }
    }
  }
  return null;
}

/**
 * Queries Krivisha.expense_limits for the active rule matching employee_id and claimDate.
 */
async function findActiveExpenseLimit(db, employeeId, claimDate) {
  if (employeeId === null || employeeId === undefined) return null;
  const numId = Number(employeeId);
  if (Number.isNaN(numId) || !Number.isFinite(numId)) return null;

  return db.collection("expense_limits").findOne(
    {
      employee_id: numId,
      effective_from: { $lte: claimDate },
      $or: [
        { effective_to: null },
        { effective_to: "" },
        { effective_to: { $gte: claimDate } },
      ],
    },
    { sort: { effective_from: -1, updatedAt: -1 } }
  );
}

/**
 * Maps category name variants to canonical keys: Travel, Lodging, Food, Other.
 */
function normalizeCategoryKey(rawKey) {
  const lower = String(rawKey || "").trim().toLowerCase();
  if (lower.includes("travel")) return "Travel";
  if (lower.includes("lodg") || lower.includes("hotel")) return "Lodging";
  if (lower.includes("food") || lower.includes("meal")) return "Food";
  if (lower.includes("other") || lower.includes("misc")) return "Other";
  return String(rawKey || "").trim() || "Other";
}

/**
 * Extracts claimed categories (> 0 amount) and their bill URLs from either
 * Flutter's `categories` map, `items` array, or single-category payload.
 */
function extractClaimedCategories(data = {}) {
  const claimed = [];
  let hasNegativeAmount = false;

  const collectBills = (obj) => {
    const raw = [];
    if (Array.isArray(obj?.proofPhotos)) raw.push(...obj.proofPhotos);
    if (Array.isArray(obj?.billUrls)) raw.push(...obj.billUrls);
    if (typeof obj?.billUrl === "string") raw.push(obj.billUrl);
    if (typeof obj?.bill_url === "string") raw.push(obj.bill_url);
    if (typeof obj?.billPhoto === "string") raw.push(obj.billPhoto);
    return raw
      .map((u) => (typeof u === "string" ? u.trim() : ""))
      .filter((u) => u.length > 0);
  };

  if (data.categories && typeof data.categories === "object" && !Array.isArray(data.categories)) {
    for (const [rawKey, item] of Object.entries(data.categories)) {
      if (!item || typeof item !== "object") continue;
      const amount = Number(item.amount ?? 0);
      if (Number.isNaN(amount) || amount < 0) {
        hasNegativeAmount = true;
        continue;
      }
      if (amount > 0) {
        claimed.push({
          key: normalizeCategoryKey(rawKey),
          rawKey,
          amount,
          bills: collectBills(item),
        });
      }
    }
  } else if (Array.isArray(data.items) && data.items.length > 0) {
    for (const item of data.items) {
      if (!item || typeof item !== "object") continue;
      const amount = Number(item.amount ?? 0);
      if (Number.isNaN(amount) || amount < 0) {
        hasNegativeAmount = true;
        continue;
      }
      if (amount > 0) {
        claimed.push({
          key: normalizeCategoryKey(item.category),
          rawKey: item.category || "Other",
          amount,
          bills: collectBills(item),
        });
      }
    }
  } else if (data.category !== undefined || data.amount !== undefined) {
    const amount = Number(data.amount ?? 0);
    if (Number.isNaN(amount) || amount < 0) {
      hasNegativeAmount = true;
    } else if (amount > 0) {
      claimed.push({
        key: normalizeCategoryKey(data.category),
        rawKey: data.category || "Other",
        amount,
        bills: collectBills(data),
      });
    }
  }

  return { claimed, hasNegativeAmount };
}

/**
 * Checks for duplicate bills within the same submission or across existing non-rejected expenses.
 */
async function findDuplicateBill(db, allBills, excludeExpenseId) {
  const seenInSubmission = new Set();
  for (const bill of allBills) {
    if (seenInSubmission.has(bill)) {
      return { duplicate: true, bill, scope: "within_submission" };
    }
    seenInSubmission.add(bill);
  }

  if (allBills.length === 0) {
    return { duplicate: false };
  }

  const query = {
    account_status: { $ne: "Rejected" },
    status: { $ne: "Rejected" },
    $or: [
      { "categories.Travel.proofPhotos": { $in: allBills } },
      { "categories.Lodging.proofPhotos": { $in: allBills } },
      { "categories.Food.proofPhotos": { $in: allBills } },
      { "categories.Others.proofPhotos": { $in: allBills } },
      { "categories.Other.proofPhotos": { $in: allBills } },
      { "items.billUrl": { $in: allBills } },
    ],
  };

  if (excludeExpenseId) {
    query.expenseId = { $ne: excludeExpenseId };
  }

  const existing = await db.collection("expenses").findOne(query, {
    projection: { expenseId: 1 },
  });

  if (existing) {
    return {
      duplicate: true,
      bill: allBills[0],
      scope: "existing_expense",
      existingExpenseId: existing.expenseId,
    };
  }

  return { duplicate: false };
}

/**
 * Evaluates an expense submission against active employee expense_limits and bill rules.
 * Never trusts client-provided status or hardcoded limits.
 */
async function evaluateExpenseAgainstLimits(db, data, req, excludeExpenseId) {
  const employeeId = resolveEmployeeId(data, req);
  const claimDate = normalizeClaimDate(
    data.expenseDate || data.date || data.claimDate
  );
  const { claimed, hasNegativeAmount } = extractClaimedCategories(data);

  if (hasNegativeAmount) {
    return {
      employeeId,
      claimDate,
      account_status: "Rejected",
      status: "Rejected",
      approval_date: null,
      status_reason: "Invalid negative expense amount.",
      configuration_warning: null,
      activeLimit: null,
    };
  }

  if (claimed.length === 0) {
    return {
      employeeId,
      claimDate,
      account_status: "Rejected",
      status: "Rejected",
      approval_date: null,
      status_reason: "No expense category with amount > 0 was provided.",
      configuration_warning: null,
      activeLimit: null,
    };
  }

  // 1. Check for missing bill photos (Food does not require bill photo; mandatory for Travel, Lodging, Other)
  const missingBillCategories = claimed
    .filter((c) => c.key !== "Food" && c.bills.length === 0)
    .map((c) => c.rawKey || c.key);

  if (missingBillCategories.length > 0) {
    return {
      employeeId,
      claimDate,
      account_status: "Rejected",
      status: "Rejected",
      approval_date: null,
      status_reason: `Missing bill/receipt photo for: ${missingBillCategories.join(", ")}`,
      configuration_warning: null,
      activeLimit: null,
    };
  }

  // 2. Check for duplicate bill photos
  const allBills = claimed.flatMap((c) => c.bills);
  const dupCheck = await findDuplicateBill(db, allBills, excludeExpenseId);
  if (dupCheck.duplicate) {
    const detail =
      dupCheck.scope === "existing_expense" && dupCheck.existingExpenseId
        ? `Duplicate bill/receipt already used in expense ${dupCheck.existingExpenseId}.`
        : "Duplicate bill/receipt photo attached across categories.";
    return {
      employeeId,
      claimDate,
      account_status: "Rejected",
      status: "Rejected",
      approval_date: null,
      status_reason: detail,
      configuration_warning: null,
      activeLimit: null,
    };
  }

  // 3. Look up active limit from Krivisha.expense_limits
  if (employeeId === null) {
    const warning =
      "Missing numeric employee_id; cannot verify configured limits. Held for Accountant review.";
    return {
      employeeId: null,
      claimDate,
      account_status: "Hold",
      status: "Pending Approval",
      approval_date: null,
      status_reason: warning,
      configuration_warning: warning,
      activeLimit: null,
    };
  }

  const activeLimit = await findActiveExpenseLimit(db, employeeId, claimDate);

  // 4. Safe review fallback when no active limit is configured (never auto-approve)
  if (!activeLimit) {
    const warning = `No active expense limit configured for employee ${employeeId} on ${claimDate}. Held for Accountant review.`;
    return {
      employeeId,
      claimDate,
      account_status: "Hold",
      status: "Pending Approval",
      approval_date: null,
      status_reason: warning,
      configuration_warning: warning,
      activeLimit: null,
    };
  }

  // 5. Evaluate each claimed category against activeLimit
  const holdReasons = [];

  for (const cat of claimed) {
    if (cat.key === "Food") {
      if (activeLimit.food_exempt === true) {
        continue;
      }
      const foodMin = Number(activeLimit.food_min ?? 0);
      const foodMax = Number(activeLimit.food_max ?? 0);
      const routeNote = activeLimit.food_route_dependent
        ? " (route-dependent limit)"
        : "";

      if (foodMin > 0 && cat.amount < foodMin) {
        holdReasons.push(
          `Food amount ₹${cat.amount} is below configured minimum ₹${foodMin}${routeNote}`
        );
      } else if (cat.amount > foodMax) {
        holdReasons.push(
          `Food amount ₹${cat.amount} exceeds configured limit ₹${foodMax}${routeNote}`
        );
      }
    } else if (cat.key === "Lodging") {
      const lodgingMax = Number(activeLimit.lodging_max ?? 0);
      const area = (activeLimit.lodging_area || "").trim();
      if (cat.amount > lodgingMax) {
        holdReasons.push(
          `Lodging amount ₹${cat.amount} exceeds configured limit ₹${lodgingMax}${
            area ? ` (${area})` : ""
          }`
        );
      }
    } else if (cat.key === "Travel") {
      const travelFixed = Number(activeLimit.travel_fixed_allowance ?? 0);
      const travelMax = Number(activeLimit.travel_max_limit ?? 0);
      const effectiveMax = travelMax > 0 ? travelMax : travelFixed;
      if (cat.amount > effectiveMax) {
        holdReasons.push(
          `Travel amount ₹${cat.amount} exceeds configured max limit ₹${effectiveMax}`
        );
      }
    } else if (cat.key === "Other") {
      const otherNote =
        (activeLimit.other_note && activeLimit.other_note.trim()) ||
        "Category 'Other' is always set to Hold for Accountant document verification.";
      holdReasons.push(otherNote);
    }
  }

  if (holdReasons.length > 0) {
    return {
      employeeId,
      claimDate,
      account_status: "Hold",
      status: "Pending Approval",
      approval_date: null,
      status_reason: holdReasons.join("; "),
      configuration_warning: null,
      activeLimit,
    };
  }

  return {
    employeeId,
    claimDate,
    account_status: "Approved",
    status: "Approved",
    approval_date: new Date(),
    status_reason: "Auto-approved within configured expense limits.",
    configuration_warning: null,
    activeLimit,
  };
}

function getDb() {
  return mongoose.connection.db;
}

module.exports = {
  normalizeClaimDate,
  resolveEmployeeId,
  findActiveExpenseLimit,
  extractClaimedCategories,
  evaluateExpenseAgainstLimits,
  getDb,
};
