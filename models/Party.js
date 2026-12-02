const mongoose = require("mongoose");

const partySchema = new mongoose.Schema(
  {
    partyId: { type: String, unique: true, index: true },
    partyName: { type: String, required: true, index: true },
    contactPerson: { type: String, default: "" },
    mobileNumber: { type: String, default: "" },
    email: { type: String, default: "" },
    address: { type: String, default: "" },
    cityId: { type: String, default: "" },
    cityName: { type: String, default: "" },
    salesPersonId: { type: String, index: true, default: "" },
    natureOfBusiness: { type: String, default: "" },
    isActive: { type: Boolean, default: true },
    rawPartyData: { type: Object, default: {} },
  },
  { timestamps: true }
);

module.exports = mongoose.model("Party", partySchema);
