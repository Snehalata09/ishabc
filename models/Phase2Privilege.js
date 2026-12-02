const mongoose = require("mongoose");

const ALL_PHASE2_PERMISSIONS = [
  "visit_tracker",
  "replacement_claim",
  "expense_tracker",
  "market_feedback",
];

const phase2PrivilegeSchema = new mongoose.Schema(
  {
    staff_id: {
      type: Number,
      required: true,
      index: true,
    },
    permissions: {
      type: [String],
      default: [],
    },
    created_at: {
      type: Date,
    },
    updated_at: {
      type: Date,
    },
  },
  {
    collection: "phase2_privileges",
    versionKey: false,
    strict: false,
  }
);

const Phase2Privilege = mongoose.model(
  "Phase2Privilege",
  phase2PrivilegeSchema,
  "phase2_privileges"
);

module.exports = {
  Phase2Privilege,
  ALL_PHASE2_PERMISSIONS,
};
