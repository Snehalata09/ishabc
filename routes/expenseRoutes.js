const express = require("express");
const router = express.Router();
const requirePrivilege = require("../middleware/requirePrivilege");
const {
  getExpenses,
  saveExpense,
  updateExpenseStatus,
  getPendingExpensesCount,
} = require("../controllers/expenseController");

router.use(requirePrivilege("expense_tracker"));

router.get("/list", getExpenses);
router.post("/", saveExpense);
router.post("/save", saveExpense);
router.put("/status/:id", updateExpenseStatus);
router.get("/count/pending", getPendingExpensesCount);

module.exports = router;
