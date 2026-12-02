const mongoose = require("mongoose");
const dotenv = require("dotenv");
dotenv.config();

const userSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, unique: true, index: true },
    employeeId: { type: String, index: true, default: "" },
    name: { type: String, default: "" },
    mobileNumber: { type: String, index: true, default: "" },
    email: { type: String, default: "" },
    departmentId: { type: String, index: true, default: "" },
    departmentName: { type: String, default: "" },
    plantId: { type: String, default: "" },
    designation: { type: String, index: true, default: "" },
    isAdmin: { type: Boolean, default: false },
    imagePath: { type: String, default: "" },
    pushToken: { type: String, default: "" },
    rawProfile: { type: Object, default: {} },
    lastSyncTimestamp: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

const User = mongoose.models.User || mongoose.model("User", userSchema);

async function syncAllToMongoDB() {
  const baseUrl = "https://krivishaind.in/";
  console.log("Connecting to MongoDB Atlas...");
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 15000 });
  console.log("Connected successfully to MongoDB Atlas!\n");

  console.log("Fetching departments from live Krivisha backend...");
  const deptRes = await fetch(`${baseUrl}get_all_department_api`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  const deptData = await deptRes.json();
  const departments = deptData.data || [];
  console.log(`Retrieved ${departments.length} departments.`);

  const deptMap = {};
  departments.forEach((d) => {
    deptMap[d.id] = d.department;
  });

  console.log("\nFetching employees across all departments...");
  let employeesToSync = [];
  const seenEmpIds = new Set();

  for (const dept of departments) {
    try {
      const empRes = await fetch(`${baseUrl}get_employee_according_department_api`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ department_id: dept.id }),
      });
      const empData = await empRes.json();
      const emps = empData.data || [];
      console.log(`- Dept [${dept.id}] "${dept.department}": ${emps.length} employees`);

      for (const e of emps) {
        const key = e.id || e.emp_id;
        if (key && !seenEmpIds.has(key)) {
          seenEmpIds.add(key);
          employeesToSync.push({
            ...e,
            departmentName: dept.department,
            departmentId: dept.id,
          });
        }
      }
    } catch (err) {
      console.error(`Error fetching department ${dept.id}:`, err.message);
    }
  }

  console.log(`\nFound total ${employeesToSync.length} employees to fetch full profile and save to MongoDB.\n`);

  // Fetch full profile and upsert into MongoDB
  let savedCount = 0;
  const designationsSet = new Set();
  const batchSize = 5;

  for (let i = 0; i < employeesToSync.length; i += batchSize) {
    const chunk = employeesToSync.slice(i, i + batchSize);
    await Promise.all(
      chunk.map(async (emp) => {
        let fullData = { ...emp };
        try {
          if (emp.emp_id) {
            const profileRes = await fetch(`${baseUrl}get_user_profile_api`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ emp_id: emp.emp_id }),
            });
            const profileJson = await profileRes.json();
            if (profileJson.status === "true" && profileJson.data && profileJson.data.length > 0) {
              fullData = { ...fullData, ...profileJson.data[0] };
            }
          }
        } catch (e) {
          // Fallback to emp data
        }

        const userId = String(fullData.id || emp.id || "").trim();
        if (!userId) return;

        const employeeId = String(fullData.emp_id || emp.emp_id || "").trim();
        const name = String(fullData.first_name || fullData.name || "").trim();
        const designation = String(fullData.designation || "").trim().toUpperCase();
        const deptId = String(fullData.department_id || emp.departmentId || "").trim();
        const deptName = deptMap[deptId] || emp.departmentName || "";
        const plantId = String(fullData.plant_id || "").trim();
        const mobile = String(fullData.mobile_number || "").trim();
        const email = String(fullData.email || "").trim();
        const isAdmin = fullData.is_admin === "1" || fullData.isAdmin === true;
        const imagePath = fullData.image_path || "";
        const pushToken = fullData.push_token || "";

        if (designation) designationsSet.add(designation);

        await User.findOneAndUpdate(
          { userId },
          {
            $set: {
              userId,
              employeeId,
              name,
              mobileNumber: mobile,
              email,
              departmentId: deptId,
              departmentName: deptName,
              plantId,
              designation,
              isAdmin,
              imagePath,
              pushToken,
              rawProfile: fullData,
              lastSyncTimestamp: new Date(),
            },
          },
          { upsert: true, new: true }
        );

        savedCount++;
        process.stdout.write(`Saved ${savedCount}/${employeesToSync.length}: ${name} (${designation || "NO DESIG"})\n`);
      })
    );
  }

  console.log("\n=================== MONGODB SYNC COMPLETE ===================");
  console.log(`Total employee records saved in MongoDB: ${savedCount}`);
  console.log(`Distinct designations found (${designationsSet.size}):`);
  Array.from(designationsSet).sort().forEach((d) => console.log(` - "${d}"`));
  console.log("=============================================================");

  await mongoose.disconnect();
}

syncAllToMongoDB().catch((e) => {
  console.error("Sync error:", e);
  process.exit(1);
});
