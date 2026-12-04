const SALES_DEPARTMENT_ID = "23";

/**
 * Splits a comma-separated departmentId string (e.g. "11,23") into trimmed tokens.
 */
function parseDepartmentIds(rawDepartmentId) {
  if (rawDepartmentId === undefined || rawDepartmentId === null) {
    return [];
  }
  return String(rawDepartmentId)
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

/**
 * Returns true strictly when departmentId contains Sales department "23".
 * Does not grant Sales department membership by designation alone.
 */
function isSalesDepartmentUser(user) {
  if (!user || typeof user !== "object") {
    return false;
  }
  return parseDepartmentIds(user.departmentId).includes(SALES_DEPARTMENT_ID);
}

/**
 * Determines whether a MongoDB User record is proven active without assuming
 * that a missing `isActive` field means active.
 *
 * Evidence order:
 * 1. Explicit `isActive === false` -> inactive.
 * 2. Phase 1 `rawProfile` (`is_deleted === "1"` or non-"1" `status`) -> inactive.
 * 3. Explicit `isActive === true` -> active.
 * 4. Missing `isActive` is accepted ONLY when `rawProfile` explicitly shows
 *    `is_deleted === "0"` and `status === "1"`.
 * 5. Indeterminate records fail closed.
 */
function resolveUserActiveStatus(user) {
  if (!user || typeof user !== "object") {
    return { active: false, reason: "USER_NOT_FOUND" };
  }

  if (user.isActive === false) {
    return { active: false, reason: "USER_INACTIVE" };
  }

  const raw =
    user.rawProfile && typeof user.rawProfile === "object"
      ? user.rawProfile
      : null;

  if (raw) {
    if (String(raw.is_deleted ?? "").trim() === "1") {
      return { active: false, reason: "PHASE1_PROFILE_DELETED" };
    }
    if (
      raw.status !== undefined &&
      raw.status !== null &&
      String(raw.status).trim() !== "" &&
      String(raw.status).trim() !== "1"
    ) {
      return { active: false, reason: "PHASE1_PROFILE_INACTIVE" };
    }
  }

  if (user.isActive === true) {
    return { active: true, reason: "USER_ACTIVE_TRUE" };
  }

  if (
    raw &&
    String(raw.is_deleted ?? "").trim() === "0" &&
    String(raw.status ?? "").trim() === "1"
  ) {
    return { active: true, reason: "PHASE1_RAW_PROFILE_ACTIVE" };
  }

  return { active: false, reason: "ACTIVE_STATUS_UNVERIFIED" };
}

/**
 * Authorizes Salesperson eligibility for Party-wise GPS Tracking:
 * - User exists and is proven active
 * - Admin accounts are excluded
 * - Must belong to Sales department "23" (including comma-separated "11,23" and Telecallers)
 */
function evaluateSalespersonGpsEligibility(user) {
  if (!user || typeof user !== "object") {
    return {
      eligible: false,
      statusCode: 401,
      code: "USER_NOT_FOUND",
      message: "Authenticated employee record not found",
    };
  }

  const activeCheck = resolveUserActiveStatus(user);
  if (!activeCheck.active) {
    return {
      eligible: false,
      statusCode: 403,
      code: activeCheck.reason,
      message:
        activeCheck.reason === "ACTIVE_STATUS_UNVERIFIED"
          ? "Employee active status could not be verified"
          : "Inactive employee cannot use Party-wise GPS Tracking",
    };
  }

  if (user.isAdmin === true) {
    return {
      eligible: false,
      statusCode: 403,
      code: "ADMIN_EXCLUDED",
      message: "Admin accounts are excluded from salesperson GPS tracking",
    };
  }

  if (!isSalesDepartmentUser(user)) {
    return {
      eligible: false,
      statusCode: 403,
      code: "NON_SALES_DEPARTMENT",
      message: "GPS Tracking is restricted to active Sales department employees",
    };
  }

  return {
    eligible: true,
    statusCode: 200,
    code: "ELIGIBLE",
    salespersonId: String(user.userId || "").trim(),
    employeeCode: String(user.employeeId || "").trim(),
    salespersonName: String(user.name || "").trim(),
    departmentIds: parseDepartmentIds(user.departmentId),
    activeProof: activeCheck.reason,
  };
}

/**
 * Authorizes read-only Admin access for GPS reports and Expense Audit APIs.
 */
function evaluateAdminGpsAccess(user) {
  if (!user || typeof user !== "object") {
    return {
      authorized: false,
      statusCode: 401,
      code: "USER_NOT_FOUND",
      message: "Authenticated user record not found",
    };
  }

  const activeCheck = resolveUserActiveStatus(user);
  if (!activeCheck.active) {
    return {
      authorized: false,
      statusCode: 403,
      code: activeCheck.reason,
      message: "Inactive account cannot access Admin GPS reports",
    };
  }

  if (user.isAdmin !== true) {
    return {
      authorized: false,
      statusCode: 403,
      code: "ADMIN_REQUIRED",
      message: "Forbidden: Admin privileges required for GPS reports",
    };
  }

  return {
    authorized: true,
    statusCode: 200,
    code: "ADMIN_AUTHORIZED",
    adminUserId: String(user.userId || "").trim(),
    adminName: String(user.name || "").trim(),
  };
}

module.exports = {
  SALES_DEPARTMENT_ID,
  parseDepartmentIds,
  isSalesDepartmentUser,
  resolveUserActiveStatus,
  evaluateSalespersonGpsEligibility,
  evaluateAdminGpsAccess,
};
