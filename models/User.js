const mongoose = require("mongoose");

const userSchema = new mongoose.Schema(
  {
    userId: {
      type: String,
      required: [true, "userId is required"],
      unique: true,
      trim: true,
      index: true,
    },
    employeeId: {
      type: String,
      trim: true,
      index: true,
      default: "",
    },
    name: {
      type: String,
      trim: true,
      default: "",
    },
    mobileNumber: {
      type: String,
      trim: true,
      index: true,
      default: "",
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      default: "",
    },
    departmentId: {
      type: String,
      trim: true,
      index: true,
      default: "",
    },
    plantId: {
      type: String,
      trim: true,
      default: "",
    },
    designation: {
      type: String,
      trim: true,
      default: "",
    },
    isAdmin: {
      type: Boolean,
      default: false,
    },
    privileges: {
      type: [String],
      default: [],
    },
    pushToken: {
      type: String,
      default: "",
    },
    lastLoginAt: {
      type: Date,
      default: Date.now,
    },
    activeDeviceId: {
      type: String,
      trim: true,
      default: "",
      index: true,
    },
    activeDeviceSessionId: {
      type: String,
      trim: true,
      default: "",
    },
    deviceLoginAt: {
      type: Date,
      default: null,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    phase2Role: {
      type: String,
      enum: ["admin", "manager", "supervisor", "operator", "user"],
      default: "user",
    },
    phase2Permissions: {
      type: [String],
      default: [],
    },
    loginHistory: [
      {
        loggedInAt: {
          type: Date,
          default: Date.now,
        },
        deviceId: {
          type: String,
          default: "",
        },
        pushToken: {
          type: String,
          default: "",
        },
        ipAddress: {
          type: String,
          default: "",
        },
      },
    ],
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.model("User", userSchema);
