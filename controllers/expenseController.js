const Expense = require("../models/Expense");
const {
  evaluateExpenseAgainstLimits,
  extractClaimedCategories,
  getDb,
} = require("../services/expenseLimitService");

// Get expenses (user-wise)
exports.getExpenses = async (req, res) => {
  try {
    const { salesPersonId, isAdmin, status } = req.query;
    const filter = {};

    if (isAdmin !== "true" && salesPersonId) {
      filter.salesPersonId = String(salesPersonId);
    } else if (salesPersonId) {
      filter.salesPersonId = String(salesPersonId);
    }

    if (status) {
      filter.status = status;
    }

    const expenses = await Expense.find(filter).sort({ createdAt: -1 });

    return res.status(200).json({
      success: true,
      count: expenses.length,
      data: expenses,
    });
  } catch (error) {
    console.error("Error fetching expenses from MongoDB:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Create or update expense in MongoDB with dynamic expense_limits validation
exports.saveExpense = async (req, res) => {
  try {
    const data = { ...req.body };
    let expenseId = data.expenseId || data.id;

    if (!expenseId) {
      expenseId = `EXP-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    } else {
      const existingExpense = await Expense.findOne({ expenseId });
      if (
        existingExpense &&
        (existingExpense.status === "Approved" ||
          existingExpense.status === "Rejected" ||
          existingExpense.account_status === "Approved" ||
          existingExpense.account_status === "Rejected")
      ) {
        return res.status(403).json({
          success: false,
          message: `Cannot edit expense that is already ${existingExpense.status}.`,
        });
      }
    }
    data.expenseId = expenseId;
    if (!data.id) {
      data.id = expenseId;
    }

    const db = getDb();
    const evaluation = await evaluateExpenseAgainstLimits(
      db,
      data,
      req,
      expenseId
    );

    if (evaluation.employeeId !== null && evaluation.employeeId !== undefined) {
      if (!data.salesPersonId) {
        data.salesPersonId = String(evaluation.employeeId);
      }
      if (!data.employeeId) {
        data.employeeId = String(evaluation.employeeId);
      }
      data.employee_id = evaluation.employeeId;
    }

    if (data.totalAmount === undefined || data.totalAmount === null) {
      const { claimed } = extractClaimedCategories(data);
      data.totalAmount = claimed.reduce((sum, item) => sum + item.amount, 0);
    }

    // Enforce backend decision; never trust client-submitted status
    data.account_status = evaluation.account_status;
    data.status = evaluation.status;
    data.status_reason = evaluation.status_reason;
    data.approval_date = evaluation.approval_date;
    data.configuration_warning = evaluation.configuration_warning;
    data.applied_limit_id = evaluation.activeLimit
      ? evaluation.activeLimit._id
      : null;
    if (!data.payment_status) {
      data.payment_status = "Pending";
    }

    const saved = await Expense.findOneAndUpdate(
      { expenseId },
      { $set: data },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    return res.status(200).json({
      success: true,
      message:
        evaluation.configuration_warning ||
        evaluation.status_reason ||
        "Expense saved successfully in MongoDB",
      account_status: evaluation.account_status,
      status: evaluation.status,
      status_reason: evaluation.status_reason,
      approval_date: evaluation.approval_date,
      configuration_warning: evaluation.configuration_warning,
      data: saved,
    });
  } catch (error) {
    console.error("Error saving expense to MongoDB:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Update expense status (Approve / Reject / Hold)
exports.updateExpenseStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, comments, status_reason, rejection_reason, reason } = req.body;

    const updateSet = { status };
    if (comments !== undefined) {
      updateSet.comments = comments;
    }
    const resolvedReason = status_reason ?? rejection_reason ?? reason;
    if (resolvedReason !== undefined) {
      updateSet.status_reason = resolvedReason;
    } else if (status === "Rejected" && comments) {
      updateSet.status_reason = comments;
    }
    if (status === "Approved") {
      updateSet.account_status = "Approved";
      updateSet.approval_date = new Date();
    } else if (status === "Rejected") {
      updateSet.account_status = "Rejected";
      updateSet.approval_date = null;
    } else if (status === "Hold") {
      updateSet.account_status = "Hold";
      updateSet.approval_date = null;
    }

    const updated = await Expense.findOneAndUpdate(
      { $or: [{ expenseId: id }, { _id: id }] },
      { $set: updateSet },
      { new: true }
    );

    return res.status(200).json({ success: true, data: updated });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Get pending expenses count (for Phase 2 Dashboard)
exports.getPendingExpensesCount = async (req, res) => {
  try {
    const { salesPersonId, isAdmin } = req.query;
    const filter = { status: "Pending" };

    if (isAdmin !== "true" && salesPersonId) {
      filter.salesPersonId = String(salesPersonId);
    }

    const count = await Expense.countDocuments(filter);
    return res.status(200).json({ success: true, count });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};
