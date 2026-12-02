const fs = require('fs');

const dateStr = "2026-11-23";
const timestamp = new Date();

// 1. Visit Tracker Document (matches models/Visit.js)
const visitDoc = {
  visitId: "VISIT-20261123-001",
  salesPersonId: "14",
  employeeId: "EMP-14",
  salesPersonName: "SANJAY KAMBLE",
  partyId: "14",
  partyName: "BALAJI TRADERS",
  city: "Jaysingpur",
  cityId: "5",
  address: "OPP BIYANI PAPERS , SHIROL WADI ROAD, AGAR BHAG, JAYSINGPUR.",
  visitType: "Planned",
  isUnplanned: false,
  scheduledDate: dateStr,
  date: dateStr,
  time: "10:30 AM",
  typeOfSite: "1",
  typeOfSiteName: "Customer Outlet",
  sourceOfVisit: "1",
  sourceOfVisitName: "Routine Follow-up",
  meetingPriority: "1",
  purpose: "Order Discussion & Product Samples Showcase",
  remarks: "Client agreed to place bulk order by next week.",
  gstPan: "27ASXPK4357P1ZM",
  status: "Completed",
  checkIn: {
    time: new Date("2026-11-23T10:30:00.000Z"),
    latitude: 16.7050,
    longitude: 74.2433,
    startKm: 1250,
    startKmImage: "",
    address: "Shirol Wadi Road, Jaysingpur, Maharashtra"
  },
  checkOut: {
    time: new Date("2026-11-23T11:45:00.000Z"),
    latitude: 16.7052,
    longitude: 74.2435,
    endKm: 1262,
    endKmImage: "",
    address: "Shirol Wadi Road, Jaysingpur, Maharashtra"
  },
  outcome: {
    dealStatus: "Interested",
    notes: "Reviewed catalogue and requested updated price list."
  },
  syncStatus: "SYNCED",
  createdAt: timestamp,
  updatedAt: timestamp
};

// 2. Expense Tracker Document (matches models/Expense.js)
const expenseDoc = {
  expenseId: "EXP-20261123-001",
  salesPersonId: "14",
  employeeId: "EMP-14",
  salesPersonName: "SANJAY KAMBLE",
  visitId: "VISIT-20261123-001",
  expenseDate: dateStr,
  totalAmount: 450,
  categories: {
    Travel: {
      amount: 250,
      proofPhotos: [],
      photoDetails: {}
    },
    Food: {
      amount: 200,
      proofPhotos: [],
      photoDetails: {}
    }
  },
  items: [
    {
      category: "Travel",
      amount: 250,
      description: "Fuel expense for Jaysingpur client visit",
      billUrl: ""
    },
    {
      category: "Food",
      amount: 200,
      description: "Lunch during client visit",
      billUrl: ""
    }
  ],
  latitude: 16.7050,
  longitude: 74.2433,
  address: "Shirol Wadi Road, Jaysingpur",
  city: "Jaysingpur",
  remark: "Routine field visit travel & meal allowance",
  comments: "Submitted from field visit tracker",
  visitedPincodes: ["416101"],
  selectedParties: [
    {
      id: "14",
      name: "BALAJI TRADERS",
      pincode: "416101",
      address: "OPP BIYANI PAPERS , SHIROL WADI ROAD, AGAR BHAG, JAYSINGPUR."
    }
  ],
  status: "Pending",
  syncStatus: "SYNCED",
  createdAt: timestamp,
  updatedAt: timestamp
};

// 3. Warranty Replacement Claim Document (matches models/WarrantyClaim.js)
const claimDoc = {
  claimId: "CLM-20261123-001",
  salesPersonId: "14",
  employeeId: "EMP-14",
  salesPersonName: "SANJAY KAMBLE",
  partyId: "14",
  partyName: "BALAJI TRADERS",
  orderNumber: "ORD-2026-8842",
  invoiceNumber: "INV-2026-9912",
  articleGroupId: "GRP-01",
  articleGroupName: "Plastic Containers",
  articleId: "ART-101",
  articleName: "20L Industrial Container",
  batchNumber: "B2611-04",
  brandName: "Krivisha Dura",
  quantityDefective: 5,
  defectReason: "Handle breakage observed during unloading",
  photos: [],
  status: "Submitted",
  actionTaken: "Under initial inspection by QC team",
  syncStatus: "SYNCED",
  createdAt: timestamp,
  updatedAt: timestamp
};

// 4. Market Feedback Document (matches models/MarketFeedback.js)
const feedbackDoc = {
  feedbackId: "MFB-20261123-001",
  salesPersonId: "14",
  employeeId: "EMP-14",
  salesPersonName: "SANJAY KAMBLE",
  partyId: "14",
  partyName: "BALAJI TRADERS",
  city: "Jaysingpur",
  productCategory: "Rigid Packaging",
  competitorName: "National Polytech",
  competitorPrice: "₹185 per unit",
  clientRequirement: "Requested 10% volume discount on orders exceeding 500 units.",
  feedbackNote: "Client prefers Krivisha quality but cited competitor offering extended 45-day credit terms.",
  priority: "High",
  status: "New",
  syncStatus: "SYNCED",
  createdAt: timestamp,
  updatedAt: timestamp
};

// Execute MongoDB operations
const vRes = db.visits.updateOne({ visitId: visitDoc.visitId }, { $set: visitDoc }, { upsert: true });
const eRes = db.expenses.updateOne({ expenseId: expenseDoc.expenseId }, { $set: expenseDoc }, { upsert: true });
const cRes = db.warrantyclaims.updateOne({ claimId: claimDoc.claimId }, { $set: claimDoc }, { upsert: true });
const fRes = db.marketfeedbacks.updateOne({ feedbackId: feedbackDoc.feedbackId }, { $set: feedbackDoc }, { upsert: true });

print(JSON.stringify({
  visits: vRes,
  expenses: eRes,
  claims: cRes,
  feedbacks: fRes,
  currentCounts: {
    visits: db.visits.countDocuments(),
    expenses: db.expenses.countDocuments(),
    claims: db.warrantyclaims.countDocuments(),
    feedbacks: db.marketfeedbacks.countDocuments()
  }
}));
