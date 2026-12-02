const Visit = require("../models/Visit");

// Get visits (scoped user-wise)
exports.getVisits = async (req, res) => {
  try {
    const { salesPersonId, isAdmin, date, fromDate, toDate, status, visitType } = req.query;
    const filter = { isDeleted: false };

    // Scoped strictly to salesPersonId unless admin
    if (isAdmin !== "true") {
      if (!salesPersonId) {
        return res.status(200).json({
          success: true,
          count: 0,
          data: [],
          message: "salesPersonId required for non-admin",
        });
      }
      const sId = String(salesPersonId).trim();
      const numId = Number(sId);
      filter.salesPersonId = { $in: isNaN(numId) ? [sId] : [sId, numId] };
    } else if (salesPersonId) {
      const sId = String(salesPersonId).trim();
      const numId = Number(sId);
      filter.salesPersonId = { $in: isNaN(numId) ? [sId] : [sId, numId] };
    }

    if (date) {
      filter.$or = [{ scheduledDate: date }, { date: date }];
    } else if (fromDate && toDate) {
      filter.$or = [
        { scheduledDate: { $gte: fromDate, $lte: toDate } },
        { date: { $gte: fromDate, $lte: toDate } },
      ];
    }

    if (status) {
      filter.status = status;
    }

    if (visitType) {
      if (visitType.toLowerCase().includes("unplanned")) {
        filter.$or = [
          { visitType: { $regex: /unplanned/i } },
          { isUnplanned: true },
          { is_unplanned: "1" },
        ];
      } else if (visitType.toLowerCase() === "planned") {
        filter.isUnplanned = { $ne: true };
        filter.is_unplanned = { $ne: "1" };
        filter.visitType = { $not: /unplanned/i };
      } else {
        filter.visitType = visitType;
      }
    }

    const visits = await Visit.find(filter).sort({ scheduledDate: -1, createdAt: -1 });

    return res.status(200).json({
      success: true,
      count: visits.length,
      data: visits,
    });
  } catch (error) {
    console.error("Error fetching visits from MongoDB:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Create or update visit in MongoDB
exports.saveVisit = async (req, res) => {
  try {
    const data = req.body;
    let visitId = data.visitId;

    if (!data.salesPersonId) {
      return res.status(400).json({
        success: false,
        message: "salesPersonId is required to save a visit",
      });
    }

    data.salesPersonId = String(data.salesPersonId).trim();

    // Ensure visit date is synchronized across scheduledDate and date
    const rawVisitDate = data.scheduledDate || data.date || data.scheduled_date;
    if (rawVisitDate && String(rawVisitDate).trim().length > 0) {
      const cleanDate = String(rawVisitDate).trim();
      data.scheduledDate = cleanDate;
      data.date = cleanDate;
    }

    const explicitPlanned =
      data.visitType === "Planned" ||
      data.isUnplanned === false ||
      data.is_unplanned === "0" ||
      data.is_unplanned === 0 ||
      (visitId && String(visitId).startsWith("PV-"));

    let isUnplanned = false;
    if (!explicitPlanned) {
      isUnplanned = Boolean(
        data.isUnplanned === true ||
        data.is_unplanned === "1" ||
        data.is_unplanned === 1 ||
        (data.visitType && String(data.visitType).toLowerCase().includes("unplanned")) ||
        (visitId && (String(visitId).startsWith("UV-") || String(visitId).startsWith("UNP-")))
      );
    }

    if (isUnplanned) {
      data.isUnplanned = true;
      data.is_unplanned = "1";
      data.visitType = (data.visitType && String(data.visitType).toLowerCase().includes("unplanned"))
        ? data.visitType
        : "Unplanned Visit";
    } else {
      data.isUnplanned = false;
      data.is_unplanned = "0";
      data.visitType = "Planned";
    }

    if (!visitId) {
      const prefix = isUnplanned ? "UV" : "PV";
      visitId = `${prefix}-${data.salesPersonId}-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`;
      data.visitId = visitId;
    }

    data.isDeleted = false;

    const saved = await Visit.findOneAndUpdate(
      { visitId },
      { $set: data },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    return res.status(200).json({
      success: true,
      message: "Visit saved successfully in MongoDB",
      visitId: saved.visitId,
      data: saved,
    });
  } catch (error) {
    console.error("Error saving visit to MongoDB:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Reschedule existing visit in MongoDB
exports.rescheduleVisit = async (req, res) => {
  try {
    const data = req.body;
    const visitId = data.visitId;

    if (!visitId) {
      return res.status(400).json({
        success: false,
        message: "visitId is required to reschedule a visit",
      });
    }

    const newDate = (data.scheduledDate || data.date || data.scheduled_date || "").toString().trim();
    if (!newDate) {
      return res.status(400).json({
        success: false,
        message: "New visit date is required",
      });
    }

    const updateFields = {
      ...data,
      scheduledDate: newDate,
      date: newDate,
      updatedAt: new Date(),
      status: "Rescheduled",
      statusOfVisit: "Rescheduled",
    };

    if (data.time) {
      updateFields.time = data.time;
    }

    if (data.rescheduleReason !== undefined) {
      updateFields.rescheduleReason = data.rescheduleReason;
      updateFields.reschedule_reason = data.rescheduleReason;
    }

    const saved = await Visit.findOneAndUpdate(
      { visitId },
      { $set: updateFields },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    return res.status(200).json({
      success: true,
      message: "Visit Rescheduled Successfully!",
      visitId: saved.visitId,
      data: saved,
    });
  } catch (error) {
    console.error("Error rescheduling visit in MongoDB:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Get today's visits count (for Phase 2 Dashboard)
exports.getTodayVisitsCount = async (req, res) => {
  try {
    const { salesPersonId, isAdmin, date } = req.query;
    const todayStr = date || new Date().toISOString().slice(0, 10);
    const filter = {
      isDeleted: false,
      $or: [{ scheduledDate: todayStr }, { date: todayStr }],
    };

    if (isAdmin !== "true") {
      if (!salesPersonId) {
        return res.status(200).json({ success: true, count: 0, date: todayStr });
      }
      const sId = String(salesPersonId).trim();
      const numId = Number(sId);
      filter.salesPersonId = { $in: isNaN(numId) ? [sId] : [sId, numId] };
    } else if (salesPersonId) {
      const sId = String(salesPersonId).trim();
      const numId = Number(sId);
      filter.salesPersonId = { $in: isNaN(numId) ? [sId] : [sId, numId] };
    }

    const count = await Visit.countDocuments(filter);
    return res.status(200).json({ success: true, count, date: todayStr });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};
