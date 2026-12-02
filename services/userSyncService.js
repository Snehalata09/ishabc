const User = require("../models/User");

const BASE_URL = process.env.KRIVISHA_API_BASE || "https://krivishaind.in/";

/**
 * Syncs any new or missing users from Phase 1 (Krivisha MySQL backend) to MongoDB
 */
async function syncNewUsersFromPhase1() {
  try {
    // 1. Fetch departments
    const deptRes = await fetch(`${BASE_URL}get_all_department_api`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const deptData = await deptRes.json();
    const departments = deptData.data || [];

    const deptMap = {};
    departments.forEach((d) => {
      deptMap[d.id] = d.department;
    });

    // 2. Fetch all employees across departments
    const employeesToSync = [];
    const seenEmpIds = new Set();

    for (const dept of departments) {
      try {
        const empRes = await fetch(
          `${BASE_URL}get_employee_according_department_api`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ department_id: dept.id }),
          }
        );
        const empData = await empRes.json();
        const emps = empData.data || [];

        for (const e of emps) {
          const key = String(e.id || e.emp_id || "").trim();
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
        console.error(`[UserSync] Error in department ${dept.id}:`, err.message);
      }
    }

    if (employeesToSync.length === 0) {
      return { success: true, count: 0, message: "No employees fetched" };
    }

    // 3. Find existing user IDs in MongoDB
    const existingUsers = await User.find({}, { userId: 1, employeeId: 1 }).lean();
    const existingUserIds = new Set(
      existingUsers.map((u) => String(u.userId).trim())
    );

    // 4. Filter users that are not in MongoDB
    const newUsers = employeesToSync.filter(
      (e) => !existingUserIds.has(String(e.id || "").trim())
    );

    let savedCount = 0;
    const batch = newUsers.length > 0 ? newUsers : [];

    for (const emp of batch) {
      try {
        let fullData = { ...emp };
        if (emp.emp_id) {
          try {
            const profileRes = await fetch(
              `${BASE_URL}get_user_profile_api`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ emp_id: emp.emp_id }),
              }
            );
            const profileJson = await profileRes.json();
            if (
              profileJson.status === "true" &&
              profileJson.data &&
              profileJson.data.length > 0
            ) {
              fullData = { ...fullData, ...profileJson.data[0] };
            }
          } catch (_) {}
        }

        const userId = String(fullData.id || emp.id || "").trim();
        if (!userId) continue;

        const employeeId = String(fullData.emp_id || emp.emp_id || "").trim();
        const name = String(fullData.first_name || fullData.name || "").trim();
        const designation = String(fullData.designation || "").trim().toUpperCase();
        const deptId = String(
          fullData.department_id || emp.departmentId || ""
        ).trim();
        const deptName = deptMap[deptId] || emp.departmentName || "";
        const plantId = String(fullData.plant_id || "").trim();
        const mobile = String(fullData.mobile_number || "").trim();
        const email = String(fullData.email || "").trim();
        const isAdmin =
          fullData.is_admin === "1" || fullData.isAdmin === true;
        const pushToken = fullData.push_token || "";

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
              pushToken,
              rawProfile: fullData,
              lastSyncTimestamp: new Date(),
            },
          },
          { upsert: true, returnDocument: "after" }
        );

        savedCount++;
        console.log(
          `[UserSync] Added new user to MongoDB: ${name} (ID: ${userId}, Designation: ${designation})`
        );
      } catch (err) {
        console.error(`[UserSync] Error upserting user ${emp.id}:`, err.message);
      }
    }

    if (savedCount > 0) {
      console.log(`✅ [UserSync] Successfully synced ${savedCount} new user(s) to MongoDB.`);
    }

    return {
      success: true,
      syncedCount: savedCount,
      totalInKrivisha: employeesToSync.length,
      newlyAdded: newUsers.length,
    };
  } catch (error) {
    console.error("❌ [UserSync] Periodic user sync error:", error.message);
    return { success: false, error: error.message };
  }
}

/**
 * Just-in-Time (JIT) Provisioning:
 * Syncs a single user directly from Phase 1 if they exist in MySQL but not MongoDB
 */
async function syncSingleUser(userId) {
  try {
    const cleanId = String(userId).trim();
    if (!cleanId) return null;

    const deptRes = await fetch(`${BASE_URL}get_all_department_api`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const deptData = await deptRes.json();
    const departments = deptData.data || [];

    for (const dept of departments) {
      const empRes = await fetch(
        `${BASE_URL}get_employee_according_department_api`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ department_id: dept.id }),
        }
      );
      const empData = await empRes.json();
      const emps = empData.data || [];

      const match = emps.find(
        (e) => String(e.id).trim() === cleanId || String(e.emp_id).trim() === cleanId
      );

      if (match) {
        let fullData = { ...match };
        if (match.emp_id) {
          try {
            const profileRes = await fetch(`${BASE_URL}get_user_profile_api`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ emp_id: match.emp_id }),
            });
            const profileJson = await profileRes.json();
            if (
              profileJson.status === "true" &&
              profileJson.data &&
              profileJson.data.length > 0
            ) {
              fullData = { ...fullData, ...profileJson.data[0] };
            }
          } catch (_) {}
        }

        const employeeId = String(fullData.emp_id || match.emp_id || "").trim();
        const name = String(fullData.first_name || fullData.name || "").trim();
        const designation = String(fullData.designation || "").trim().toUpperCase();
        const deptId = String(fullData.department_id || dept.id || "").trim();
        const plantId = String(fullData.plant_id || "").trim();
        const mobile = String(fullData.mobile_number || "").trim();
        const email = String(fullData.email || "").trim();
        const isAdmin = fullData.is_admin === "1" || fullData.isAdmin === true;
        const pushToken = fullData.push_token || "";

        const savedUser = await User.findOneAndUpdate(
          { userId: cleanId },
          {
            $set: {
              userId: cleanId,
              employeeId,
              name,
              mobileNumber: mobile,
              email,
              departmentId: deptId,
              departmentName: dept.department || "",
              plantId,
              designation,
              isAdmin,
              pushToken,
              rawProfile: fullData,
              lastSyncTimestamp: new Date(),
            },
          },
          { upsert: true, returnDocument: "after" }
        );

        console.log(`✅ [UserSync] JIT provisioned user in MongoDB: ${name} (ID: ${cleanId})`);
        return savedUser;
      }
    }

    return null;
  } catch (err) {
    console.error(`❌ [UserSync] Error in JIT user sync for ${userId}:`, err.message);
    return null;
  }
}

/**
 * Starts automatic periodic sync
 */
function startPeriodicUserSync(intervalMinutes = 15) {
  const ms = intervalMinutes * 60 * 1000;
  console.log(`⏱️ [UserSync] Initializing automatic Phase 1 -> MongoDB user sync every ${intervalMinutes} min.`);

  setTimeout(() => {
    syncNewUsersFromPhase1();
  }, 5000);

  setInterval(() => {
    syncNewUsersFromPhase1();
  }, ms);
}

module.exports = {
  syncNewUsersFromPhase1,
  syncSingleUser,
  startPeriodicUserSync,
};
