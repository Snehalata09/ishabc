const express = require("express");
const router = express.Router();
const requirePrivilege = require("../middleware/requirePrivilege");
const {
  getFeedbacks,
  saveFeedback,
  updateFeedbackStatus,
  getTodayFeedbacksCount,
  getFormContext,
  savePublicFeedback,
} = require("../controllers/feedbackController");

// Public routes for customer web form (no staff auth required)
router.get("/form-context", getFormContext);
router.post("/public-submit", savePublicFeedback);

router.use(requirePrivilege("market_feedback"));

router.get("/list", getFeedbacks);
router.post("/save", saveFeedback);
router.put("/status/:id", updateFeedbackStatus);
router.get("/count/today", getTodayFeedbacksCount);

module.exports = router;
