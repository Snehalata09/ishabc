const User = require("../models/User");

/**
 * Extracts caller identity from request headers (`x-staff-id` / `x-user-id`).
 */
function extractStaffIdHeader(req) {
  const raw = req?.headers?.["x-staff-id"] ?? req?.headers?.["x-user-id"];
  if (raw === undefined || raw === null) return null;
  const clean = String(raw).trim();
  if (!clean || clean === "undefined" || clean === "null") return null;
  return clean;
}

/**
 * Extracts the installation-unique device identifier from `x-device-id`.
 */
function extractDeviceIdHeader(req) {
  const raw = req?.headers?.["x-device-id"];
  if (raw === undefined || raw === null) return "";
  const clean = String(raw).trim();
  if (!clean || clean === "undefined" || clean === "null") return "";
  return clean;
}

/**
 * Extracts the active device session identifier from `x-device-session-id`
 * or `Authorization: Bearer <sessionId>`.
 */
function extractDeviceSessionIdHeader(req) {
  const direct = req?.headers?.["x-device-session-id"];
  if (direct !== undefined && direct !== null) {
    const clean = String(direct).trim();
    if (clean && clean !== "undefined" && clean !== "null") {
      return clean;
    }
  }
  const auth = req?.headers?.authorization;
  if (typeof auth === "string" && auth.toLowerCase().startsWith("bearer ")) {
    const token = auth.slice(7).trim();
    if (token && token !== "undefined" && token !== "null") {
      return token;
    }
  }
  return "";
}

/**
 * Validates that the incoming request's `x-device-id` and `x-device-session-id`
 * match the user's currently authorized single active device session.
 */
function validateDeviceOwnership(req, user, { requireRegisteredDevice = false } = {}) {
  if (!user || typeof user !== "object") {
    return {
      valid: false,
      statusCode: 401,
      code: "USER_NOT_FOUND",
      message: "Authenticated employee record not found",
    };
  }

  const storedDeviceId = String(user.activeDeviceId || "").trim();
  const storedSessionId = String(user.activeDeviceSessionId || "").trim();

  if (!storedDeviceId && !requireRegisteredDevice) {
    return { valid: true };
  }

  const reqDeviceId = extractDeviceIdHeader(req);
  const reqSessionId = extractDeviceSessionIdHeader(req);

  if (!storedDeviceId || !reqDeviceId || reqDeviceId !== storedDeviceId) {
    return {
      valid: false,
      statusCode: 401,
      code: "DEVICE_LOGGED_OUT",
      message:
        "Your Krivisha account has been logged in on another device. For security, your session on this phone has expired.",
    };
  }

  if (storedSessionId && (!reqSessionId || reqSessionId !== storedSessionId)) {
    return {
      valid: false,
      statusCode: 401,
      code: "DEVICE_LOGGED_OUT",
      message:
        "Your Krivisha account has been logged in on another device. For security, your session on this phone has expired.",
    };
  }

  return {
    valid: true,
    deviceId: reqDeviceId,
    deviceSessionId: reqSessionId,
  };
}

/**
 * Express middleware that enforces Single Active Device Login ownership.
 */
function createRequireDeviceSession({
  findUserById,
  requireRegisteredDevice = true,
} = {}) {
  const lookupUser =
    findUserById ||
    ((userId) => User.findOne({ userId: String(userId).trim() }).lean());

  return async (req, res, next) => {
    try {
      const staffId = extractStaffIdHeader(req);
      if (!staffId) {
        return res.status(401).json({
          success: false,
          code: "AUTH_HEADER_MISSING",
          message: "Authentication required: x-staff-id header is missing",
        });
      }

      const user = await lookupUser(staffId);
      const check = validateDeviceOwnership(req, user, {
        requireRegisteredDevice,
      });

      if (!check.valid) {
        return res.status(check.statusCode).json({
          success: false,
          code: check.code,
          error: check.code,
          message: check.message,
        });
      }

      req.deviceAuth = {
        userId: String(user.userId || staffId).trim(),
        deviceId: check.deviceId || extractDeviceIdHeader(req),
        deviceSessionId:
          check.deviceSessionId || extractDeviceSessionIdHeader(req),
      };

      return next();
    } catch (error) {
      console.error("❌ Error verifying Phase 2 device session:", error);
      return res.status(500).json({
        success: false,
        message: "Failed to verify device session",
        error: error.message,
      });
    }
  };
}

module.exports = {
  extractStaffIdHeader,
  extractDeviceIdHeader,
  extractDeviceSessionIdHeader,
  validateDeviceOwnership,
  createRequireDeviceSession,
  requireDeviceSession: createRequireDeviceSession({
    requireRegisteredDevice: true,
  }),
};
