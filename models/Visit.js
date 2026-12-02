const mongoose = require("mongoose");

const visitSchema = new mongoose.Schema(
  {
    visitId: { type: String, unique: true, index: true },
    salesPersonId: { type: String, required: true, index: true },
    employeeId: { type: String, index: true, default: "" },
    salesPersonName: { type: String, default: "" },
    partyId: { type: String, default: "" },
    partyName: { type: String, default: "" },
    city: { type: String, default: "" },
    cityId: { type: String, default: "" },
    address: { type: String, default: "" },
    visitType: { type: String, default: "Planned" }, // Planned, Unplanned, Unplanned Visit
    isUnplanned: { type: Boolean, default: false, index: true },
    scheduledDate: { type: String, index: true, default: "" },
    date: { type: String, default: "" },
    time: { type: String, default: "" },
    typeOfSite: { type: String, default: "1" },
    typeOfSiteName: { type: String, default: "" },
    sourceOfVisit: { type: String, default: "1" },
    sourceOfVisitName: { type: String, default: "" },
    meetingPriority: { type: String, default: "2" },
    purpose: { type: String, default: "" },
    remarks: { type: String, default: "" },
    rescheduleReason: { type: String, default: "" },
    reschedule_reason: { type: String, default: "" },
    gstPan: { type: String, default: "" },
    status: {
      type: String,
      enum: ["Scheduled", "In-Progress", "Completed", "Cancelled", "Rescheduled"],
      default: "Scheduled",
      index: true,
    },
    // Check-in details
    checkIn: {
      time: { type: Date, default: null },
      latitude: { type: Number, default: 0 },
      longitude: { type: Number, default: 0 },
      startKm: { type: Number, default: 0 },
      startKmImage: { type: String, default: "" },
      address: { type: String, default: "" },
    },
    // Check-out details
    checkOut: {
      time: { type: Date, default: null },
      latitude: { type: Number, default: 0 },
      longitude: { type: Number, default: 0 },
      endKm: { type: Number, default: 0 },
      endKmImage: { type: String, default: "" },
      address: { type: String, default: "" },
    },
    discussionSummary: { type: String, default: "" },
    contactPerson: { type: String, default: "" },
    contact_person_name: { type: String, default: "" },
    mobileNumber: { type: String, default: "" },
    mobile: { type: String, default: "" },
    statusOfVisit: { type: String, default: "Scheduled" },
    natureOfBusiness: { type: String, default: "" },
    nature_of_business_id: { type: String, default: "" },
    nextFollowUpDate: { type: String, default: "" },
    isDeleted: { type: Boolean, default: false, index: true },
    // ERP sync audit trail
    syncStatus: {
      type: String,
      enum: ["PENDING", "SYNCED", "FAILED"],
      default: "PENDING",
      index: true,
    },
    erpId: { type: String, default: null },
    erpError: { type: String, default: null },
  },
  { timestamps: true, strict: false }
);

module.exports = mongoose.model("Visit", visitSchema);
