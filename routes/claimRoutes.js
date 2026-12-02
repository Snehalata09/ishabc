const express = require("express");
const router = express.Router();
const requirePrivilege = require("../middleware/requirePrivilege");
const {
  getClaims,
  saveClaim,
  updateClaimStatus,
  getTodayClaimsCount,
} = require("../controllers/claimController");

router.use(requirePrivilege("replacement_claim"));

router.get("/list", getClaims);
router.post("/save", saveClaim);
router.put("/status/:id", updateClaimStatus);
router.get("/count/today", getTodayClaimsCount);

module.exports = router;
