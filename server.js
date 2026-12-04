const express = require("express");
const mongoose = require("mongoose");
const dotenv = require("dotenv");
const cors = require("cors");

dotenv.config();

const app = express();

app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 5000;

// Set fast timeout on operations when MongoDB is reconnecting/offline
mongoose.set("bufferTimeoutMS", 5000);

// Connect to MongoDB Atlas
const userSyncService = require("./services/userSyncService");

mongoose
  .connect(process.env.MONGODB_URI, {
    serverSelectionTimeoutMS: 5000,
  })
  .then(() => {
    console.log("✅ MongoDB connected successfully");
    // Automatically start periodic user sync from Phase 1 to MongoDB
    userSyncService.startPeriodicUserSync(15);
  })
  .catch((error) => {
    console.error("❌ MongoDB connection notice:");
    console.error(error.message);
    console.log(
      "👉 Tip: Ensure your current IP is whitelisted in MongoDB Atlas Network Access (or add 0.0.0.0/0)"
    );
  });

// Base Route
app.get("/", (req, res) => {
  res.json({
    success: true,
    message: "Krivisha Phase 2 Backend is running",
    version: "2.0.0",
    mongoConnected: mongoose.connection.readyState === 1,
  });
});

// Direct Test Route to verify write & view in MongoDB
const TestData = mongoose.model(
  "TestData",
  new mongoose.Schema(
    {
      title: String,
      message: String,
      createdVia: { type: String, default: "Node.js Test Endpoint" },
      timestamp: { type: Date, default: Date.now },
    },
    { timestamps: true }
  )
);

app.post("/api/test-data", async (req, res) => {
  try {
    const entry = await TestData.create({
      title: req.body.title || "Quick Test",
      message: req.body.message || "Hello from Krivisha Phase 2 Backend",
      createdVia: req.body.createdVia || "Test API",
    });
    return res.status(201).json({
      success: true,
      message: "Data successfully written to MongoDB Atlas!",
      data: entry,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.get("/api/test-data", async (req, res) => {
  try {
    const list = await TestData.find().sort({ createdAt: -1 });
    return res.json({ success: true, count: list.length, data: list });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

const path = require("path");
app.use("/uploads", express.static(path.join(__dirname, "uploads")));

// Phase 2 Routes
const authRoutes = require("./routes/authRoutes");
const visitRoutes = require("./routes/visitRoutes");
const expenseRoutes = require("./routes/expenseRoutes");
const expenseLimitRoutes = require("./routes/expenseLimitRoutes");
const feedbackRoutes = require("./routes/feedbackRoutes");
const claimRoutes = require("./routes/claimRoutes");
const masterRoutes = require("./routes/masterRoutes");
const uploadRoutes = require("./routes/uploadRoutes");
const privilegeRoutes = require("./routes/privilegeRoutes");
const gpsTrackingRoutes = require("./routes/gpsTrackingRoutes");
const punchGpsRoutes = require("./routes/punchGpsRoutes");

app.use("/api/auth", authRoutes);
app.use("/api/visits", visitRoutes);
app.use("/api/expenses", expenseRoutes);
app.use("/api/expense-limits", expenseLimitRoutes);
app.use("/api/feedback", feedbackRoutes);
app.use("/api/claims", claimRoutes);
app.use("/api/master", masterRoutes);
app.use("/api/upload", uploadRoutes);
app.use("/api/privileges", privilegeRoutes);
app.use("/api/gps-tracking", gpsTrackingRoutes);
app.use("/api/punch-gps", punchGpsRoutes);

app.listen(PORT, () => {
  console.log(`🚀 Server running on http://localhost:${PORT}`);
});