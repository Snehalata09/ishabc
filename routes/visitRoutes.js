const express = require("express");
const router = express.Router();
const requirePrivilege = require("../middleware/requirePrivilege");
const {
  getVisits,
  saveVisit,
  getTodayVisitsCount,
  rescheduleVisit,
} = require("../controllers/visitController");

router.use(requirePrivilege("visit_tracker"));

router.get("/list", getVisits);
router.post("/save", saveVisit);
router.post("/reschedule", rescheduleVisit);
router.get("/count/today", getTodayVisitsCount);

module.exports = router;
