const WarrantyClaim = require("../models/WarrantyClaim");

// Get warranty claims (user-wise)
exports.getClaims = async (req, res) => {
  try {
    const { salesPersonId, isAdmin } = req.query;
    const filter = {};

    if (isAdmin !== "true" && salesPersonId) {
      filter.$or = [
        { salesPersonId: String(salesPersonId) },
        { createdBy: String(salesPersonId) },
      ];
    } else if (salesPersonId) {
      filter.$or = [
        { salesPersonId: String(salesPersonId) },
        { createdBy: String(salesPersonId) },
      ];
    }

    const claims = await WarrantyClaim.find(filter).sort({ createdAt: -1 });

    return res.status(200).json({
      success: true,
      count: claims.length,
      data: claims,
    });
  } catch (error) {
    console.error("Error fetching claims from MongoDB:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Create or update claim in MongoDB
exports.saveClaim = async (req, res) => {
  try {
    const data = req.body;
    let claimId = data.claimId || data.id;

    if (!claimId) {
      claimId = `CLM-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
      data.claimId = claimId;
    }

    const saved = await WarrantyClaim.findOneAndUpdate(
      { claimId },
      { $set: data },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    return res.status(200).json({
      success: true,
      message: "Warranty claim saved successfully in MongoDB",
      data: saved,
    });
  } catch (error) {
    console.error("Error saving claim to MongoDB:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Update warranty claim status / actionTaken (Admin)
exports.updateClaimStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, actionTaken } = req.body;

    const updateFields = {};
    if (status !== undefined) updateFields.status = status;
    if (actionTaken !== undefined) updateFields.actionTaken = actionTaken;

    const updated = await WarrantyClaim.findOneAndUpdate(
      { $or: [{ claimId: id }, { id: id }] },
      { $set: updateFields },
      { new: true }
    );

    if (!updated) {
      return res.status(404).json({ success: false, message: "Claim not found" });
    }

    return res.status(200).json({ success: true, data: updated });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Get today's claims count (for Phase 2 Dashboard)
exports.getTodayClaimsCount = async (req, res) => {
  try {
    const { salesPersonId, isAdmin, date } = req.query;
    const todayStr = date || new Date().toISOString().slice(0, 10);
    const startOfDay = new Date(`${todayStr}T00:00:00.000Z`);
    const endOfDay = new Date(`${todayStr}T23:59:59.999Z`);

    const filter = { createdAt: { $gte: startOfDay, $lte: endOfDay } };

    if (isAdmin !== "true" && salesPersonId) {
      filter.salesPersonId = String(salesPersonId);
    }

    const count = await WarrantyClaim.countDocuments(filter);
    return res.status(200).json({ success: true, count, date: todayStr });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};
