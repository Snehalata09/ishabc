const express = require("express");
const router = express.Router();
const { getPrivileges } = require("../controllers/privilegeController");

router.get("/", getPrivileges);

module.exports = router;
