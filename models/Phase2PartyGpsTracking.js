const mongoose = require("mongoose");

const pointSnapshotSchema = new mongoose.Schema(
  {
    lat: { type: Number, required: true },
    lng: { type: Number, required: true },
    accuracy: { type: Number, default: 0 },
    timestamp: { type: Date, required: true },
  },
  { _id: false }
);

const phase2PartyGpsTrackingSchema = new mongoose.Schema(
  {
    trackingSessionId: {
      type: String,
      required: true,
      trim: true,
    },
    visitId: {
      type: String,
      required: true,
      trim: true,
    },
    erpId: {
      type: String,
      default: "",
      trim: true,
    },
    visitType: {
      type: String,
      enum: ["SCHEDULED", "UNPLANNED"],
      required: true,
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
    partyId: {
      type: String,
      default: "",
      trim: true,
    },
    partyName: {
      type: String,
      default: "",
      trim: true,
    },
    trackingDate: {
      type: String,
      required: true,
      trim: true,
    },
    status: {
      type: String,
      enum: ["ACTIVE", "COMPLETED", "INTERRUPTED"],
      default: "ACTIVE",
    },
    startTime: {
      type: Date,
      required: true,
    },
    stopTime: {
      type: Date,
      default: null,
    },
    durationSeconds: {
      type: Number,
      default: 0,
      min: 0,
    },
    startPoint: {
      type: pointSnapshotSchema,
      default: null,
    },
    endPoint: {
      type: pointSnapshotSchema,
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
    collection: "phase2_party_gps_tracking",
  }
);

phase2PartyGpsTrackingSchema.index(
  { trackingSessionId: 1 },
  { unique: true }
);

phase2PartyGpsTrackingSchema.index(
  { salespersonId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: "ACTIVE" },
  }
);

phase2PartyGpsTrackingSchema.index({ salespersonId: 1, trackingDate: -1 });
phase2PartyGpsTrackingSchema.index({ visitId: 1, salespersonId: 1, startTime: -1 });
phase2PartyGpsTrackingSchema.index({ partyId: 1, trackingDate: -1 });
phase2PartyGpsTrackingSchema.index({ trackingDate: -1, verificationStatus: 1 });

module.exports = mongoose.model(
  "Phase2PartyGpsTracking",
  phase2PartyGpsTrackingSchema
);
