const mongoose = require("mongoose");

const marketFeedbackSchema = new mongoose.Schema(
  {
    feedbackId: { type: String, unique: true, index: true },
    salesPersonId: { type: String, required: true, index: true },
    employeeId: { type: String, index: true, default: "" },
    salesPersonName: { type: String, default: "" },
    partyId: { type: String, default: "" },
    partyName: { type: String, default: "" },
    city: { type: String, default: "" },
    productCategory: { type: String, default: "" },
    competitorName: { type: String, default: "" },
    competitorPrice: { type: String, default: "" },
    clientRequirement: { type: String, default: "" },
    feedbackNote: { type: String, default: "" },
    priority: {
      type: String,
      enum: ["Low", "Medium", "High", "Critical"],
      default: "Medium",
    },
    status: {
      type: String,
      enum: ["New", "Submitted", "Reviewed", "Action Taken"],
      default: "New",
      index: true,
    },
    // ERP sync audit trail
    syncStatus: {
      type: String,
      enum: ["PENDING", "SYNCED", "FAILED"],
      default: "PENDING",
      index: true,
    },
  },
  { timestamps: true, strict: false }
);

module.exports = mongoose.model("MarketFeedback", marketFeedbackSchema);
