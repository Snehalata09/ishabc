const Expense = require("../models/Expense");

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

// Create or update expense in MongoDB
exports.saveExpense = async (req, res) => {
  try {
    const data = req.body;
    let expenseId = data.expenseId || data.id;

    if (!expenseId) {
      expenseId = `EXP-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
      data.expenseId = expenseId;
    }

    const saved = await Expense.findOneAndUpdate(
      { expenseId },
      { $set: data },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    return res.status(200).json({
      success: true,
      message: "Expense saved successfully in MongoDB",
      data: saved,
    });
  } catch (error) {
    console.error("Error saving expense to MongoDB:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Update expense status (Approve / Reject)
exports.updateExpenseStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, comments } = req.body;

    const updated = await Expense.findOneAndUpdate(
      { $or: [{ expenseId: id }, { _id: id }] },
      { $set: { status, comments } },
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
