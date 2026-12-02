const Expense = require('./models/Expense');
const mongoose = require('mongoose');
require('dotenv').config();

const exp1 = {
  id: 'EXP-13082593',
  expenseId: 'EXP-13082593',
  salesPersonId: '68',
  salesPersonName: 'ASHWINI WALE',
  expenseDate: '2026-11-24T15:06:07.394785',
  submittedAt: '2026-11-24T15:08:02.594145',
  latitude: 0.0,
  longitude: 0.0,
  address: 'Location Recorded',
  city: '',
  remark: 'Expense',
  comments: '',
  visitedPincodes: [],
  selectedParties: [
    {
      id: '17',
      name: 'SAMRUDDHI TRADERS',
      address: 'MAIN ROAD, ATHANI.',
      pincode: '',
    },
  ],
  categories: {
    Travel: { amount: 80.0, proofPhotos: [] },
    Lodging: { amount: 80.0, proofPhotos: [] },
    Food: { amount: 55.0, proofPhotos: [] },
    Others: { amount: 88.0, proofPhotos: [] },
  },
  totalAmount: 303.0,
  status: 'Pending Approval',
};

const exp2 = {
  id: 'EXP-05691769',
  expenseId: 'EXP-05691769',
  salesPersonId: '68',
  salesPersonName: 'ASHWINI WALE',
  expenseDate: '2026-11-24T13:04:09.032001',
  submittedAt: '2026-11-24T13:04:51.769263',
  latitude: 16.8463732,
  longitude: 74.5988687,
  address:
    'Pearl Enclave, 4, MSEB Rd, Sangli, Vishrambag, Sangli Miraj Kupwad, Maharashtra 416415, India',
  city: 'Sangli Miraj Kupwad',
  remark: 'Expense',
  comments: '',
  visitedPincodes: [],
  selectedParties: [
    {
      id: '17',
      name: 'SAMRUDDHI TRADERS',
      address: 'MAIN ROAD, ATHANI.',
      pincode: '',
    },
  ],
  categories: {
    Travel: { amount: 50.0, proofPhotos: [] },
    Lodging: { amount: 200.0, proofPhotos: [] },
    Food: { amount: 50.0, proofPhotos: [] },
    Others: { amount: 20.0, proofPhotos: [] },
  },
  totalAmount: 320.0,
  status: 'Pending Approval',
};

mongoose.connect(process.env.MONGODB_URI).then(async () => {
  await Expense.findOneAndUpdate(
    { expenseId: exp1.expenseId },
    { $set: exp1 },
    { upsert: true, new: true }
  );
  await Expense.findOneAndUpdate(
    { expenseId: exp2.expenseId },
    { $set: exp2 },
    { upsert: true, new: true }
  );
  const count = await Expense.countDocuments();
  console.log('SYNC_COMPLETE_COUNT:', count);
  process.exit(0);
});
