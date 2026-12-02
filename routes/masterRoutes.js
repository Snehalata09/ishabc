const express = require("express");
const router = express.Router();
const { getParties } = require("../controllers/masterController");

router.get("/parties", getParties);

module.exports = router;
