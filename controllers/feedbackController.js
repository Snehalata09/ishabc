const MarketFeedback = require("../models/MarketFeedback");
const Party = require("../models/Party");
const User = require("../models/User");

// Public: Fetch party & salesperson referral context for the customer web form
exports.getFormContext = async (req, res) => {
  try {
    const partyId = String(req.query.partyId || req.query.customerId || "").trim();
    const refId = String(req.query.ref || req.query.salesPersonId || "").trim();
    const refNameParam = String(req.query.refName || "").trim();

    if (!partyId) {
      return res.status(400).json({
        success: false,
        message: "Missing partyId in feedback link",
      });
    }

    const party = await Party.findOne({ partyId }).lean();
    if (!party) {
      return res.status(404).json({
        success: false,
        message: "Party not found for this feedback link",
      });
    }

    let salesPersonName = refNameParam;
    if (refId) {
      const user = await User.findOne({
        $or: [{ userId: refId }, { employeeId: refId }],
      }).lean();
      if (user && user.name) {
        salesPersonName = user.name;
      }
    }

    const raw = party.rawPartyData || {};
    const pincode = String(
      raw.pincode || raw.pin_code || raw.pinCode || ""
    ).trim();

    return res.status(200).json({
      success: true,
      data: {
        customerId: party.partyId || partyId,
        customerName: party.partyName || "",
        customerAddress: party.address || "",
        city: party.cityName || "",
        pincode,
        phone: party.mobileNumber || "",
        email: party.email || "",
        assignedSalesPersonId: party.salesPersonId || "",
        salesPersonId: refId || party.salesPersonId || "",
        salesPersonName: salesPersonName || "",
        isUsed: false,
      },
    });
  } catch (error) {
    console.error("Error fetching form context:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Public: Save customer web-form feedback submission to MongoDB
exports.savePublicFeedback = async (req, res) => {
  try {
    const data = { ...req.body };
    const partyId = String(data.customerId || data.partyId || "").trim();

    if (!data.feedback || !String(data.feedback).trim()) {
      return res.status(400).json({
        success: false,
        message: "Feedback text is required",
      });
    }

    // Attach party ownership (who the party belongs under) from master Party record
    if (partyId) {
      const party = await Party.findOne({ partyId }).lean();
      if (party) {
        data.partyId = party.partyId;
        data.partyName = data.partyName || party.partyName || "";
        data.customerId = data.customerId || party.partyId;
        data.customerName = data.customerName || party.partyName || "";
        data.assignedSalesPersonId = party.salesPersonId || "";
        if (!data.salesPersonId) {
          data.salesPersonId = party.salesPersonId || "WEB";
        }
      }
    }

    if (!data.salesPersonId) {
      data.salesPersonId = "WEB";
    }

    const feedbackId =
      data.feedbackId ||
      data.id ||
      `MFB-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    data.feedbackId = feedbackId;
    data.id = feedbackId;
    data.status = data.status || "Submitted";

    const saved = await MarketFeedback.findOneAndUpdate(
      { feedbackId },
      { $set: data },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    return res.status(200).json({
      success: true,
      message: "Feedback submitted successfully",
      data: saved,
    });
  } catch (error) {
    console.error("Error saving public feedback:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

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
