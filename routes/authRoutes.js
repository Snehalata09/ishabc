const express = require("express");
const router = express.Router();
const {
  syncLogin,
  getUserProfile,
  getAllUsers,
  healthCheck,
  syncNewUsers,
} = require("../controllers/authController");

router.get("/health", healthCheck);
router.post("/sync-login", syncLogin);
router.post("/sync-new-users", syncNewUsers);
router.get("/user/:userId", getUserProfile);
router.get("/users", getAllUsers);

module.exports = router;
