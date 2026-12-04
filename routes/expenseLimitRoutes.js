const express = require("express");
const router = express.Router();
const { getActiveExpenseLimit } = require("../controllers/expenseLimitController");

router.get("/active", getActiveExpenseLimit);

module.exports = router;
