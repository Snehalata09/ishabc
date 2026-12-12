const Party = require("../models/Party");

const BASE_URL = process.env.KRIVISHA_API_BASE || "https://krivishaind.in/";

// Get parties for Phase 2 from MongoDB (with optional sync from Phase 1 if collection empty)
exports.getParties = async (req, res) => {
  try {
    const { salesPersonId } = req.query;
    const query = { isActive: true };

    if (salesPersonId) {
      const spId = String(salesPersonId).trim();
      query.$or = [
        { salesPersonId: spId },
        { "rawPartyData.attending_salesperson_id": spId },
        { "rawPartyData.dg_id": spId },
        { "rawPartyData.asm_id": spId },
        { "rawPartyData.state_head_id": spId },
        { "rawPartyData.telecaller_id": spId },
      ];
    }

    let parties = await Party.find(query).sort({ partyName: 1 }).lean();

    // If no parties in MongoDB yet, fetch and sync from Phase 1 automatically
    if (parties.length === 0) {
      try {
        const response = await fetch(`${BASE_URL}get_site_visit_party_api`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sales_person_id: salesPersonId || "" }),
        });
        const json = await response.json();
        if (json && (json.status === "true" || json.status === true) && Array.isArray(json.data)) {
          const bulkOps = json.data.map((p) => ({
            updateOne: {
              filter: { partyId: String(p.id || p.party_id) },
              update: {
                $set: {
                  partyId: String(p.id || p.party_id),
                  partyName: p.name || p.party_name || "",
                  mobileNumber: p.mobile_no || p.mobile_number || "",
                  address: p.address || "",
                  cityName: p.city || "",
                  salesPersonId: String(salesPersonId || ""),
                  rawPartyData: p,
                },
              },
              upsert: true,
            },
          }));
          if (bulkOps.length > 0) {
            await Party.bulkWrite(bulkOps);
            parties = await Party.find(query).sort({ partyName: 1 }).lean();
          }
        }
      } catch (err) {
        console.error("Notice: Could not sync parties from Phase 1:", err.message);
      }
    }

    return res.status(200).json({
      success: true,
      count: parties.length,
      data: parties,
    });
  } catch (error) {
    console.error("Error fetching parties from MongoDB:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};
