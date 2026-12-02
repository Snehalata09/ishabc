const express = require("express");
const router = express.Router();
const requirePrivilege = require("../middleware/requirePrivilege");
const {
  getFeedbacks,
  saveFeedback,
  updateFeedbackStatus,
  getTodayFeedbacksCount,
} = require("../controllers/feedbackController");

router.use(requirePrivilege("market_feedback"));

router.get("/list", getFeedbacks);
router.post("/save", saveFeedback);
router.put("/status/:id", updateFeedbackStatus);
router.get("/count/today", getTodayFeedbacksCount);

module.exports = router;
