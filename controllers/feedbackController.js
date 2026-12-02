const MarketFeedback = require("../models/MarketFeedback");

// Get market feedbacks (user-wise)
exports.getFeedbacks = async (req, res) => {
  try {
    const { salesPersonId, isAdmin } = req.query;
    const filter = {};

    if (isAdmin !== "true" && salesPersonId) {
      filter.salesPersonId = String(salesPersonId);
    } else if (salesPersonId) {
      filter.salesPersonId = String(salesPersonId);
    }

    const feedbacks = await MarketFeedback.find(filter).sort({ createdAt: -1 });

    return res.status(200).json({
      success: true,
      count: feedbacks.length,
      data: feedbacks,
    });
  } catch (error) {
    console.error("Error fetching feedbacks from MongoDB:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Create or update feedback in MongoDB
exports.saveFeedback = async (req, res) => {
  try {
    const data = req.body;
    let feedbackId = data.feedbackId || data.id;

    if (!feedbackId) {
      feedbackId = `MFB-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
      data.feedbackId = feedbackId;
    }

    const saved = await MarketFeedback.findOneAndUpdate(
      { feedbackId },
      { $set: data },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    return res.status(200).json({
      success: true,
      message: "Market feedback saved successfully in MongoDB",
      data: saved,
    });
  } catch (error) {
    console.error("Error saving feedback to MongoDB:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Update market feedback status (Admin)
exports.updateFeedbackStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;

    const updated = await MarketFeedback.findOneAndUpdate(
      { $or: [{ feedbackId: id }, { id: id }] },
      { $set: { status } },
      { new: true }
    );

    if (!updated) {
      return res.status(404).json({ success: false, message: "Feedback not found" });
    }

    return res.status(200).json({ success: true, data: updated });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Get today's feedbacks count (for Phase 2 Dashboard)
exports.getTodayFeedbacksCount = async (req, res) => {
  try {
    const { salesPersonId, isAdmin, date } = req.query;
    const todayStr = date || new Date().toISOString().slice(0, 10);
    const startOfDay = new Date(`${todayStr}T00:00:00.000Z`);
    const endOfDay = new Date(`${todayStr}T23:59:59.999Z`);

    const filter = { createdAt: { $gte: startOfDay, $lte: endOfDay } };

    if (isAdmin !== "true" && salesPersonId) {
      filter.salesPersonId = String(salesPersonId);
    }

    const count = await MarketFeedback.countDocuments(filter);
    return res.status(200).json({ success: true, count, date: todayStr });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};
