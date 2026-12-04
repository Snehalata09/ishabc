const mongoose = require("mongoose");
const {
  normalizeClaimDate,
  findActiveExpenseLimit,
  getDb,
} = require("../services/expenseLimitService");

/**
 * GET /api/expense-limits/active?employee_id=12&date=2026-12-04
 * Fetches the active expense limit for the employee and claim date from Krivisha.expense_limits.
 */
exports.getActiveExpenseLimit = async (req, res) => {
  try {
    const rawEmployeeId =
      req.query.employee_id ??
      req.query.employeeId ??
      req.query.salesPersonId ??
      req.headers["x-staff-id"];

    if (
      rawEmployeeId === undefined ||
      rawEmployeeId === null ||
      String(rawEmployeeId).trim() === ""
    ) {
      return res.status(400).json({
        success: false,
        message: "Query parameter 'employee_id' is required.",
      });
    }

    const employeeId = Number(String(rawEmployeeId).trim());
    if (Number.isNaN(employeeId) || !Number.isFinite(employeeId)) {
      return res.status(400).json({
        success: false,
        message: "Query parameter 'employee_id' must be a valid number.",
      });
    }

    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({
        success: false,
        message: "Database connection is not ready.",
      });
    }

    const claimDate = normalizeClaimDate(req.query.date);
    const db = getDb();
    const activeLimit = await findActiveExpenseLimit(db, employeeId, claimDate);

    if (!activeLimit) {
      const warning = `No active expense limit configured for employee ${employeeId} on ${claimDate}. Claims will be placed on Hold for Accountant review.`;
      return res.status(200).json({
        success: true,
        hasActiveLimit: false,
        employee_id: employeeId,
        date: claimDate,
        message: warning,
        warning,
        data: null,
      });
    }

    return res.status(200).json({
      success: true,
      hasActiveLimit: true,
      employee_id: employeeId,
      date: claimDate,
      message: "Active expense limit found",
      warning: null,
      data: activeLimit,
    });
  } catch (error) {
    console.error("Error fetching active expense limit:", error);
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};
