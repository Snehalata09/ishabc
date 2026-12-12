const MarketFeedback = require("../models/MarketFeedback");
const Party = require("../models/Party");
const User = require("../models/User");

const BASE_URL = process.env.KRIVISHA_API_BASE || "https://krivishaind.in/";

async function fetchPartyFromPhase1(partyId, refId) {
  const endpoints = [
    {
      url: `${BASE_URL}get_all_party_details_api`,
      options: {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          employee_id: refId || "",
          department_id: "",
          plant_id: "",
          sales_id_for_party: "",
        }),
      },
    },
    {
      url: `${BASE_URL}Api_controller/get_all_party_v2_api`,
      options: { method: "GET" },
    },
  ];

  for (const ep of endpoints) {
    try {
      const resp = await fetch(ep.url, ep.options);
      if (!resp.ok) continue;
      const json = await resp.json();
      const list = Array.isArray(json)
        ? json
        : Array.isArray(json?.data)
        ? json.data
        : null;
      if (!list) continue;

      const match = list.find(
        (p) => String(p.id ?? p.party_id ?? "").trim() === partyId
      );
      if (!match) continue;

      const normalized = {
        partyId,
        partyName: String(
          match.party_name ?? match.name ?? match.customer_name ?? ""
        ).trim(),
        mobileNumber: String(
          match.mobile ?? match.mobile_no ?? match.mobile_number ?? match.phone ?? ""
        ).trim(),
        address: String(match.address ?? "").trim(),
        cityName: String(match.city ?? match.city_name ?? "").trim(),
        email: String(match.email ?? "").trim(),
        salesPersonId: String(
          match.attending_salesperson_id ?? match.salesPersonId ?? refId ?? ""
        ).trim(),
        rawPartyData: match,
      };

      await Party.findOneAndUpdate(
        { partyId },
        { $set: normalized },
        { upsert: true, new: true }
      );
      return normalized;
    } catch (err) {
      console.warn("Phase 1 party lookup notice:", err.message);
    }
  }
  return null;
}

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

    let party = await Party.findOne({ partyId }).lean();
    if (!party) {
      party = await fetchPartyFromPhase1(partyId, refId);
    }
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
    const refSalesId = String(
      data.salesPersonId || data.ref || data.referralSalesPersonId || ""
    ).trim();

    if (!data.feedback || !String(data.feedback).trim()) {
      return res.status(400).json({
        success: false,
        message: "Feedback text is required",
      });
    }

    // 1. Resolve Party details (MongoDB -> Phase 1 fallback) so ERP Party/City never show "—"
    if (partyId) {
      let party = await Party.findOne({ partyId }).lean();
      if (!party) {
        party = await fetchPartyFromPhase1(partyId, refSalesId);
      }
      if (party) {
        data.partyId = party.partyId || partyId;
        data.customerId = data.customerId || party.partyId || partyId;
        data.partyName = data.partyName || data.customerName || party.partyName || "";
        data.customerName = data.customerName || data.partyName || party.partyName || "";
        data.customerAddress = data.customerAddress || party.address || "";
        data.city = data.city || party.cityName || "";
        data.phone = data.phone || party.mobileNumber || "";
        data.assignedSalesPersonId = party.salesPersonId || "";
        if (!refSalesId && party.salesPersonId) {
          data.salesPersonId = party.salesPersonId;
        }
      }
    }

    // Ensure partyName/customerName fallback to respondentName if still empty
    data.partyName = data.partyName || data.customerName || data.respondentName || "";
    data.customerName = data.customerName || data.partyName || data.respondentName || "";

    // 2. Resolve Salesperson Referral from User collection so ERP "SALES PERSON" syncs properly
    const finalSalesPersonId = String(data.salesPersonId || refSalesId || "").trim();
    if (finalSalesPersonId) {
      data.salesPersonId = finalSalesPersonId;
      data.referralSalesPersonId = finalSalesPersonId;

      const refUser = await User.findOne({
        $or: [{ userId: finalSalesPersonId }, { employeeId: finalSalesPersonId }],
      }).lean();

      if (refUser) {
        data.salesPersonName = refUser.name || data.salesPersonName || "";
        data.referralSalesPersonName = refUser.name || data.salesPersonName || "";
        data.employeeId = refUser.employeeId || data.employeeId || "";
      }
    } else {
      data.salesPersonId = "WEB";
    }

    // 3. Resolve Assigned Party Owner name (who the party belongs under)
    if (data.assignedSalesPersonId) {
      const ownerUser = await User.findOne({
        $or: [
          { userId: String(data.assignedSalesPersonId) },
          { employeeId: String(data.assignedSalesPersonId) },
        ],
      }).lean();
      if (ownerUser && ownerUser.name) {
        data.assignedSalesPersonName = ownerUser.name;
      }
    }

    // 4. Populate ERP table fields (Category, Feedback Note, Requirement, Priority)
    if (!data.productCategory && Array.isArray(data.categories)) {
      data.productCategory = data.categories.join(", ");
    }
    data.feedbackNote = data.feedbackNote || data.feedback || "";
    data.clientRequirement = data.clientRequirement || data.suggestions || "";
    data.priority =
      data.priority || (Number(data.rating) > 0 && Number(data.rating) <= 2 ? "High" : "Medium");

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
