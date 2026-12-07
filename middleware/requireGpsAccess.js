const User = require("../models/User");
const {
  evaluateSalespersonGpsEligibility,
  evaluateAdminGpsAccess,
} = require("../services/gpsEligibilityService");
const { validateDeviceOwnership } = require("./requireDeviceSession");

/**
 * Extracts caller identity strictly from request headers (`x-staff-id` / `x-user-id`).
 * Never trusts query parameters or request body employee IDs as authorization.
 */
function extractHeaderStaffId(req) {
  const raw = req?.headers?.["x-staff-id"] ?? req?.headers?.["x-user-id"];
  if (raw === undefined || raw === null) {
    return null;
  }
  const clean = String(raw).trim();
  if (!clean || clean === "undefined" || clean === "null") {
    return null;
  }
  return clean;
}

/**
 * Authorizes Salesperson GPS Tracking endpoints using MongoDB User records only.
 * Never calls Phase 1 APIs.
 */
function createRequireSalespersonGps({ findUserById } = {}) {
  const lookupUser =
    findUserById ||
    ((userId) => User.findOne({ userId: String(userId).trim() }).lean());

  return async (req, res, next) => {
    try {
      const staffId = extractHeaderStaffId(req);
      if (!staffId) {
        return res.status(401).json({
          success: false,
          code: "AUTH_HEADER_MISSING",
          message: "Authentication required: x-staff-id header is missing",
        });
      }

      const user = await lookupUser(staffId);
      const evaluation = evaluateSalespersonGpsEligibility(user);
      if (!evaluation.eligible) {
        return res.status(evaluation.statusCode).json({
          success: false,
          code: evaluation.code,
          message: evaluation.message,
        });
      }

      const deviceCheck = validateDeviceOwnership(req, user);
      if (!deviceCheck.valid) {
        return res.status(deviceCheck.statusCode).json({
          success: false,
          code: deviceCheck.code,
          error: deviceCheck.code,
          message: deviceCheck.message,
        });
      }

      req.gpsAuth = {
        salespersonId: evaluation.salespersonId,
        employeeCode: evaluation.employeeCode,
        salespersonName: evaluation.salespersonName,
        departmentIds: evaluation.departmentIds,
        activeProof: evaluation.activeProof,
        isAdmin: false,
      };

      return next();
    } catch (error) {
      console.error("❌ Error verifying salesperson GPS access:", error);
      return res.status(500).json({
        success: false,
        message: "Failed to verify salesperson GPS tracking access",
        error: error.message,
      });
    }
  };
}

/**
 * Authorizes read-only Admin GPS Report and Expense Audit endpoints.
 */
function createRequireAdminGpsReadOnly({ findUserById } = {}) {
  const lookupUser =
    findUserById ||
    ((userId) => User.findOne({ userId: String(userId).trim() }).lean());

  return async (req, res, next) => {
    try {
      const staffId = extractHeaderStaffId(req);
      if (!staffId) {
        return res.status(401).json({
          success: false,
          code: "AUTH_HEADER_MISSING",
          message: "Authentication required: x-staff-id header is missing",
        });
      }

      const user = await lookupUser(staffId);
      const evaluation = evaluateAdminGpsAccess(user);
      if (!evaluation.authorized) {
        return res.status(evaluation.statusCode).json({
          success: false,
          code: evaluation.code,
          message: evaluation.message,
        });
      }

      req.gpsAuth = {
        adminUserId: evaluation.adminUserId,
        adminName: evaluation.adminName,
        isAdmin: true,
      };

      return next();
    } catch (error) {
      console.error("❌ Error verifying admin GPS access:", error);
      return res.status(500).json({
        success: false,
        message: "Failed to verify Admin GPS access",
        error: error.message,
      });
    }
  };
}

module.exports = {
  extractHeaderStaffId,
  createRequireSalespersonGps,
  createRequireAdminGpsReadOnly,
  requireSalespersonGps: createRequireSalespersonGps(),
  requireAdminGpsReadOnly: createRequireAdminGpsReadOnly(),
};
