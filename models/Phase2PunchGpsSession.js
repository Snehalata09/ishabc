const mongoose = require("mongoose");

const punchPointSnapshotSchema = new mongoose.Schema(
  {
    lat: { type: Number, required: true },
    lng: { type: Number, required: true },
    accuracy: { type: Number, default: 0 },
    timestamp: { type: Date, required: true },
  },
  { _id: false }
);

const phase2PunchGpsSessionSchema = new mongoose.Schema(
  {
    sessionId: {
      type: String,
      required: true,
      trim: true,
    },
    salespersonId: {
      type: String,
      required: true,
      trim: true,
    },
    employeeCode: {
      type: String,
      default: "",
      trim: true,
    },
    salespersonName: {
      type: String,
      default: "",
      trim: true,
    },
    trackingDate: {
      type: String,
      required: true,
      trim: true,
    },
    initiatedVisitId: {
      type: String,
      default: "",
      trim: true,
    },
    initiatedVisitType: {
      type: String,
      enum: ["", "SCHEDULED", "UNPLANNED"],
      default: "",
    },
    initiatedPartyId: {
      type: String,
      default: "",
      trim: true,
    },
    initiatedPartyName: {
      type: String,
      default: "",
      trim: true,
    },
    status: {
      type: String,
      enum: ["ACTIVE", "COMPLETED", "INTERRUPTED"],
      default: "ACTIVE",
    },
    punchInTime: {
      type: Date,
      required: true,
    },
    punchOutTime: {
      type: Date,
      default: null,
    },
    durationSeconds: {
      type: Number,
      default: 0,
      min: 0,
    },
    startPoint: {
      type: punchPointSnapshotSchema,
      default: null,
    },
    endPoint: {
      type: punchPointSnapshotSchema,
      default: null,
    },
    rawDistanceKm: {
      type: Number,
      default: 0,
      min: 0,
    },
    verifiedDistanceKm: {
      type: Number,
      default: 0,
      min: 0,
    },
    totalPointsCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    acceptedPointsCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    rejectedPointsCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    lastAcceptedSeq: {
      type: Number,
      default: 0,
      min: 0,
    },
    lastPointAt: {
      type: Date,
      default: null,
    },
    verificationStatus: {
      type: String,
      enum: ["PENDING", "VERIFIED", "INCOMPLETE", "SUSPICIOUS"],
      default: "PENDING",
    },
    qualityFlags: {
      type: [String],
      default: [],
    },
    calculationVersion: {
      type: String,
      default: "haversine-v1",
    },
    finalizingAt: {
      type: Date,
      default: null,
    },
    finalizingToken: {
      type: String,
      default: "",
      trim: true,
    },
  },
  {
    timestamps: true,
    collection: "phase2_punch_gps_sessions",
  }
);

phase2PunchGpsSessionSchema.index({ sessionId: 1 }, { unique: true });
phase2PunchGpsSessionSchema.index(
  { salespersonId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: "ACTIVE" },
  }
);
phase2PunchGpsSessionSchema.index({
  salespersonId: 1,
  trackingDate: -1,
  punchInTime: -1,
});
phase2PunchGpsSessionSchema.index({ trackingDate: -1, verificationStatus: 1 });

module.exports = mongoose.model(
  "Phase2PunchGpsSession",
  phase2PunchGpsSessionSchema
);
