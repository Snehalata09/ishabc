const mongoose = require("mongoose");
const User = require("../models/User");
const LoginLog = require("../models/LoginLog");
const {
  syncNewUsersFromPhase1,
  syncSingleUser,
} = require("../services/userSyncService");
const { resolveUserAndPermissions } = require("../services/privilegeService");

/**
 * @desc    Sync login data from Flutter app into MongoDB
 * @route   POST /api/auth/sync-login
 * @access  Public / App Service
 */
exports.syncLogin = async (req, res) => {
  try {
    const {
      userId,
      employeeId,
      name,
      mobileNumber,
      email,
      departmentId,
      plantId,
      designation,
      isAdmin,
      privileges,
      pushToken,
      deviceId,
    } = req.body;

    if (!userId) {
      return res.status(400).json({
        success: false,
        message: "userId is required for sync",
      });
    }

    const ipAddress =
      req.headers["x-forwarded-for"] || req.socket.remoteAddress || "";

    const loginEntry = {
      loggedInAt: new Date(),
      deviceId: deviceId || "",
      pushToken: pushToken || "",
      ipAddress: ipAddress,
    };

    // Upsert User: Update user profile if exists, create if not
    const updateData = {
      userId: String(userId),
      employeeId: employeeId ? String(employeeId) : "",
      name: name || "",
      mobileNumber: mobileNumber || "",
      departmentId: departmentId ? String(departmentId) : "",
      plantId: plantId ? String(plantId) : "",
      designation: designation || "",
      isAdmin: Boolean(isAdmin),
      lastLoginAt: new Date(),
      isActive: true,
    };

    if (email) updateData.email = email;
    if (pushToken) updateData.pushToken = pushToken;
    if (Array.isArray(privileges)) updateData.privileges = privileges;

    const user = await User.findOneAndUpdate(
      { userId: String(userId) },
      {
        $set: updateData,
        $push: {
          loginHistory: {
            $each: [loginEntry],
            $slice: -20, // Keep last 20 login sessions
          },
        },
      },
      {
        new: true,
        upsert: true,
        setDefaultsOnInsert: true,
      }
    );

    // Record login audit log
    await LoginLog.create({
      userId: String(userId),
      employeeId: employeeId ? String(employeeId) : "",
      name: name || "",
      mobileNumber: mobileNumber || "",
      departmentId: departmentId ? String(departmentId) : "",
      plantId: plantId ? String(plantId) : "",
      designation: designation || "",
      isAdmin: Boolean(isAdmin),
      pushToken: pushToken || "",
      deviceId: deviceId || "",
      ipAddress: ipAddress,
      loginTimestamp: new Date(),
    });

    const resolvedPrivileges = await resolveUserAndPermissions(user.userId);

    return res.status(200).json({
      success: true,
      message: "User login data synced successfully with MongoDB",
      data: {
        userId: user.userId,
        employeeId: user.employeeId,
        name: user.name,
        mobileNumber: user.mobileNumber,
        departmentId: user.departmentId,
        plantId: user.plantId,
        designation: user.designation,
        isAdmin: user.isAdmin,
        phase2Role: user.phase2Role,
        phase2Permissions: resolvedPrivileges.permissions,
        permissions: resolvedPrivileges.permissions,
        lastLoginAt: user.lastLoginAt,
      },
    });
  } catch (error) {
    console.error("❌ Error syncing login to MongoDB:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to sync user login data",
      error: error.message,
    });
  }
};

/**
 * @desc    Get user Phase 2 profile by userId
 * @route   GET /api/auth/user/:userId
 * @access  Public / App Service
 */
exports.getUserProfile = async (req, res) => {
  try {
    const { userId } = req.params;

    let user = await User.findOne({ userId: String(userId) });

    // JIT Auto-Provisioning: If not yet in MongoDB, fetch and save from Phase 1 immediately
    if (!user) {
      console.log(`ℹ️ [Auth] User ${userId} not in MongoDB. Triggering JIT sync from Phase 1...`);
      user = await syncSingleUser(userId);
    }

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found in Phase 1 or MongoDB Phase 2 database",
      });
    }

    const resolvedPrivileges = await resolveUserAndPermissions(user.userId);
    const userObj = user.toObject ? user.toObject() : { ...user };
    userObj.permissions = resolvedPrivileges.permissions;

    return res.status(200).json({
      success: true,
      data: userObj,
    });
  } catch (error) {
    console.error("❌ Error fetching user from MongoDB:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch user data",
      error: error.message,
    });
  }
};

/**
 * @desc    Trigger sync of new users from Phase 1 into MongoDB
 * @route   POST /api/auth/sync-new-users
 */
exports.syncNewUsers = async (req, res) => {
  try {
    const result = await syncNewUsersFromPhase1();
    return res.status(200).json(result);
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "Failed to sync new users from Phase 1",
      error: error.message,
    });
  }
};

/**
 * @desc    Get all users in Phase 2 MongoDB
 * @route   GET /api/auth/users
 * @access  Public / App Service
 */
exports.getAllUsers = async (req, res) => {
  try {
    const { departmentId, plantId, isAdmin } = req.query;
    const filter = {};

    if (departmentId) filter.departmentId = departmentId;
    if (plantId) filter.plantId = plantId;
    if (isAdmin !== undefined) filter.isAdmin = isAdmin === "true";

    const users = await User.find(filter)
      .select("-loginHistory")
      .sort({ updatedAt: -1 });

    return res.status(200).json({
      success: true,
      count: users.length,
      data: users,
    });
  } catch (error) {
    console.error("❌ Error fetching users:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch users",
      error: error.message,
    });
  }
};

/**
 * @desc    Health check for auth service
 * @route   GET /api/auth/health
 */
exports.healthCheck = (req, res) => {
  const isMongoReady = mongoose.connection.readyState === 1;
  res.status(200).json({
    success: true,
    message: "Phase 2 Auth API is operational",
    mongoConnected: isMongoReady,
    mongoState: isMongoReady ? "connected" : "connecting_or_disconnected",
    timestamp: new Date().toISOString(),
  });
};
