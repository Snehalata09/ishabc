const {
  extractStaffId,
  resolveUserAndPermissions,
} = require("../services/privilegeService");
const { validateDeviceOwnership } = require("../middleware/requireDeviceSession");

/**
 * @desc    Get Phase 2 privileges for the authenticated user
 * @route   GET /api/privileges
 * @access  Authenticated (x-staff-id / x-user-id header or staff_id / userId query)
 */
exports.getPrivileges = async (req, res) => {
  try {
    const staffId =
      req.headers["x-staff-id"] ||
      req.headers["x-user-id"] ||
      req.query.staff_id ||
      req.query.userId ||
      extractStaffId(req);

    if (!staffId) {
      return res.status(401).json({
        success: false,
        message: "Authentication required: staff_id / userId is missing",
      });
    }

    const result = await resolveUserAndPermissions(staffId);
    if (result.user) {
      const deviceCheck = validateDeviceOwnership(req, result.user);
      if (!deviceCheck.valid) {
        return res.status(deviceCheck.statusCode).json({
          success: false,
          code: deviceCheck.code,
          error: deviceCheck.code,
          message: deviceCheck.message,
        });
      }
    }

    return res.status(200).json({
      success: true,
      staff_id: result.staffId,
      isAdmin: result.isAdmin,
      permissions: result.permissions,
    });
  } catch (error) {
    console.error("❌ Error fetching Phase 2 privileges:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch Phase 2 privileges",
      error: error.message,
    });
  }
};
