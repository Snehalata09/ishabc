const mongoose = require("mongoose");

const phase2PartyGpsPointSchema = new mongoose.Schema(
  {
    trackingSessionId: {
      type: String,
      required: true,
      trim: true,
    },
    salespersonId: {
      type: String,
      required: true,
      trim: true,
    },
    visitId: {
      type: String,
      required: true,
      trim: true,
    },
    seq: {
      type: Number,
      required: true,
      min: 1,
    },
    latitude: {
      type: Number,
      required: true,
    },
    longitude: {
      type: Number,
      required: true,
    },
    accuracy: {
      type: Number,
      required: true,
    },
    speed: {
      type: Number,
      default: null,
    },
    timestamp: {
      type: Date,
      required: true,
    },
    isMocked: {
      type: Boolean,
      default: false,
    },
    accepted: {
      type: Boolean,
      default: null,
    },
    rejectionReason: {
      type: String,
      default: "",
      trim: true,
    },
    segmentDistanceKm: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  {
    timestamps: true,
    collection: "phase2_party_gps_points",
  }
);

phase2PartyGpsPointSchema.index(
  { trackingSessionId: 1, seq: 1 },
  { unique: true }
);

phase2PartyGpsPointSchema.index({ trackingSessionId: 1, timestamp: 1 });

module.exports = mongoose.model(
  "Phase2PartyGpsPoint",
  phase2PartyGpsPointSchema
);
