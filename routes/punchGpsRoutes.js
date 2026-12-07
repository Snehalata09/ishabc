const express = require("express");
const router = express.Router();
const {
  requireSalespersonGps,
  requireAdminGpsReadOnly,
} = require("../middleware/requireGpsAccess");
const {
  punchIn,
  uploadPoints,
  punchOut,
  interruptSession,
  getActiveSession,
  getHistory,
  getAdminReport,
  getAdminDailyAttendance,
} = require("../controllers/punchGpsController");

// Temporary Option A: Employee-level Punch In / Punch Out continuous GPS routes
router.post("/punch-in", requireSalespersonGps, punchIn);
router.post("/points", requireSalespersonGps, uploadPoints);
router.post("/punch-out", requireSalespersonGps, punchOut);
router.post("/interrupt", requireSalespersonGps, interruptSession);
router.get("/active", requireSalespersonGps, getActiveSession);
router.get("/history", requireSalespersonGps, getHistory);

// Admin read-only reports
router.get("/admin/report", requireAdminGpsReadOnly, getAdminReport);
router.get(
  "/admin/daily-attendance",
  requireAdminGpsReadOnly,
  getAdminDailyAttendance
);

module.exports = router;
