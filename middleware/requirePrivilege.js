const {
  extractStaffId,
  resolveUserAndPermissions,
} = require("../services/privilegeService");
const { validateDeviceOwnership } = require("./requireDeviceSession");

/**
 * Express middleware factory that verifies the requesting user
 * holds the required Phase 2 permission key and active device ownership.
 */
function requirePrivilege(permissionKey) {
  return async (req, res, next) => {
    try {
      const staffId = extractStaffId(req);
      if (!staffId) {
        return res.status(401).json({
          success: false,
          message: "Authentication required: staff_id / userId is missing",
        });
      }

      const { isAdmin, permissions, user } = await resolveUserAndPermissions(staffId);
      if (user) {
        const deviceCheck = validateDeviceOwnership(req, user);
        if (!deviceCheck.valid) {
          return res.status(deviceCheck.statusCode).json({
            success: false,
            code: deviceCheck.code,
            error: deviceCheck.code,
            message: deviceCheck.message,
          });
        }
      }
      req.phase2Auth = { staffId, isAdmin, permissions };

      if (isAdmin || permissions.includes(permissionKey)) {
        return next();
      }

      return res.status(403).json({
        success: false,
        message: `Forbidden: Missing required permission '${permissionKey}'`,
        requiredPermission: permissionKey,
      });
    } catch (error) {
      console.error(
        `❌ Error verifying privilege '${permissionKey}':`,
        error
      );
      return res.status(500).json({
        success: false,
        message: "Failed to verify user privileges",
        error: error.message,
      });
    }
  };
}

module.exports = requirePrivilege;
