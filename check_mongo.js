const mongoose = require("mongoose");
const dotenv = require("dotenv");
dotenv.config();

mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 })
  .then(async () => {
    console.log("SUCCESS: Connected to MongoDB Atlas!");
    const db = mongoose.connection.db;
    const collections = await db.listCollections().toArray();
    console.log("Collections present:", collections.map(c => c.name));
    
    for (const col of collections) {
      const count = await db.collection(col.name).countDocuments();
      console.log(`- Collection "${col.name}": ${count} documents`);
    }

    const User = require("./models/User");
    const users = await User.find({}).lean();
    console.log("\n================ USER RECORDS IN MONGODB ================");
    console.log(`Total records: ${users.length}`);
    users.forEach((u, idx) => {
      console.log(`[User ${idx + 1}] ID: ${u.userId}, EmpID: ${u.employeeId}, Name: ${u.name}, Designation: "${u.designation}", DeptID: ${u.departmentId}, PlantID: ${u.plantId}, IsAdmin: ${u.isAdmin}, LastLogin: ${u.lastLogin}`);
    });
    console.log("=========================================================\n");
    process.exit(0);
  })
  .catch(err => {
    console.error("CONNECTION ERROR:", err.message);
    process.exit(1);
  });
