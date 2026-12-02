const mongoose = require("mongoose");

const loginLogSchema = new mongoose.Schema(
  {
    userId: {
      type: String,
      required: true,
      index: true,
    },
    employeeId: {
      type: String,
      default: "",
    },
    name: {
      type: String,
      default: "",
    },
    mobileNumber: {
      type: String,
      default: "",
    },
    departmentId: {
      type: String,
      default: "",
    },
    plantId: {
      type: String,
      default: "",
    },
    designation: {
      type: String,
      default: "",
    },
    isAdmin: {
      type: Boolean,
      default: false,
    },
    pushToken: {
      type: String,
      default: "",
    },
    deviceId: {
      type: String,
      default: "",
    },
    ipAddress: {
      type: String,
      default: "",
    },
    loginTimestamp: {
      type: Date,
      default: Date.now,
      index: true,
    },
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.model("LoginLog", loginLogSchema);
