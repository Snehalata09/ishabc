const mongoose = require("mongoose");

const expenseSchema = new mongoose.Schema(
  {
    expenseId: { type: String, unique: true, index: true },
    salesPersonId: { type: String, required: true, index: true },
    employeeId: { type: String, index: true, default: "" },
    salesPersonName: { type: String, default: "" },
    visitId: { type: String, default: "" },
    expenseDate: { type: String, index: true, default: "" },
    totalAmount: { type: Number, required: true, default: 0 },
    items: [
      {
        category: { type: String, default: "Travel" },
        amount: { type: Number, default: 0 },
        description: { type: String, default: "" },
        billUrl: { type: String, default: "" },
      },
    ],
    latitude: { type: Number, default: 0 },
    longitude: { type: Number, default: 0 },
    address: { type: String, default: "" },
    remark: { type: String, default: "" },
    comments: { type: String, default: "" },
    status: {
      type: String,
      enum: ["Pending", "Pending Approval", "Hold", "Approved", "Rejected"],
      default: "Pending",
      index: true,
    },
    account_status: {
      type: String,
      enum: ["Pending", "Hold", "Approved", "Rejected"],
      default: "Pending",
      index: true,
    },
    status_reason: { type: String, default: "" },
    approval_date: { type: Date, default: null },
    // ERP sync audit trail
    syncStatus: {
      type: String,
      enum: ["PENDING", "SYNCED", "FAILED"],
      default: "PENDING",
      index: true,
    },
    erpExpenseId: { type: String, default: null },
  },
  { timestamps: true, strict: false }
);

module.exports = mongoose.model("Expense", expenseSchema);
