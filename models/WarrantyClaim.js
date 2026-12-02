const mongoose = require("mongoose");

const warrantyClaimSchema = new mongoose.Schema(
  {
    claimId: { type: String, unique: true, index: true },
    salesPersonId: { type: String, required: true, index: true },
    employeeId: { type: String, index: true, default: "" },
    salesPersonName: { type: String, default: "" },
    partyId: { type: String, default: "" },
    partyName: { type: String, default: "" },
    orderNumber: { type: String, default: "" },
    invoiceNumber: { type: String, default: "" },
    articleGroupId: { type: String, default: "" },
    articleGroupName: { type: String, default: "" },
    articleId: { type: String, default: "" },
    articleName: { type: String, default: "" },
    batchNumber: { type: String, default: "" },
    brandName: { type: String, default: "" },
    quantityDefective: { type: Number, default: 0 },
    defectReason: { type: String, default: "" },
    photos: [{ type: String }],
    status: {
      type: String,
      enum: ["Submitted", "Under Inspection", "Approved", "Rejected"],
      default: "Submitted",
      index: true,
    },
    actionTaken: { type: String, default: "" },
    // ERP sync audit trail
    syncStatus: {
      type: String,
      enum: ["PENDING", "SYNCED", "FAILED"],
      default: "PENDING",
      index: true,
    },
    erpClaimId: { type: String, default: null },
  },
  { timestamps: true, strict: false }
);

module.exports = mongoose.model("WarrantyClaim", warrantyClaimSchema);
