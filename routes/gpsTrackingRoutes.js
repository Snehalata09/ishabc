const express = require("express");
const router = express.Router();
const {
  requireSalespersonGps,
  requireAdminGpsReadOnly,
} = require("../middleware/requireGpsAccess");
const {
  startTracking,
  uploadPoints,
  stopTracking,
  interruptSession,
  getActiveSession,
  getVisitTracking,
  getSalespersonHistory,
  getAdminDailyReport,
  getAdminPartyReport,
  getAdminSalespersonReport,
  getAdminExpenseAudit,
} = require("../controllers/gpsTrackingController");

// Salesperson Party-wise GPS Tracking routes
router.post("/start", requireSalespersonGps, startTracking);
router.post("/points", requireSalespersonGps, uploadPoints);
router.post("/stop", requireSalespersonGps, stopTracking);
router.post("/interrupt", requireSalespersonGps, interruptSession);
router.get("/active", requireSalespersonGps, getActiveSession);
router.get("/visit/:visitId", requireSalespersonGps, getVisitTracking);
router.get("/history", requireSalespersonGps, getSalespersonHistory);

// Read-only Admin / Web ERP GPS & Travel Expense Audit reports
router.get("/admin/daily-report", requireAdminGpsReadOnly, getAdminDailyReport);
router.get("/admin/party-report", requireAdminGpsReadOnly, getAdminPartyReport);
router.get(
  "/admin/salesperson-report",
  requireAdminGpsReadOnly,
  getAdminSalespersonReport
);
router.get(
  "/admin/expense-audit",
  requireAdminGpsReadOnly,
  getAdminExpenseAudit
);

module.exports = router;
