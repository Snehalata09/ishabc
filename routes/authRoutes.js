const express = require("express");
const router = express.Router();
const { requireDeviceSession } = require("../middleware/requireDeviceSession");
const {
  syncLogin,
  getUserProfile,
  getAllUsers,
  healthCheck,
  syncNewUsers,
  validateDevice,
} = require("../controllers/authController");

router.get("/health", healthCheck);
router.post("/sync-login", syncLogin);
router.post("/validate-device", requireDeviceSession, validateDevice);
router.get("/validate-device", requireDeviceSession, validateDevice);
router.post("/sync-new-users", syncNewUsers);
router.get("/user/:userId", getUserProfile);
router.get("/users", getAllUsers);

module.exports = router;
