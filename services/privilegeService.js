const User = require("../models/User");
const {
  Phase2Privilege,
  ALL_PHASE2_PERMISSIONS,
} = require("../models/Phase2Privilege");
const { syncSingleUser } = require("./userSyncService");

/**
 * Extracts staff_id / userId from request headers, query params, or body.
 */
function extractStaffId(req) {
  const candidates = [
    req.headers["x-staff-id"],
    req.headers["x-user-id"],
    req.query?.staff_id,
    req.query?.userId,
    req.query?.salesPersonId,
    req.body?.staff_id,
    req.body?.userId,
    req.body?.salesPersonId,
    req.body?.createdBy,
  ];

  for (const val of candidates) {
    if (val !== undefined && val !== null) {
      const str = String(val).trim();
      if (str.length > 0 && str !== "undefined" && str !== "null") {
        return str;
      }
    }
  }
  return null;
}

/**
 * Resolves user admin status and Phase 2 permissions from MongoDB.
 * - If user is Admin in MongoDB `users` collection, returns all 4 permission keys.
 * - Otherwise queries `phase2_privileges` by `{ staff_id: Number(staffId) }`.
 */
async function resolveUserAndPermissions(staffId) {
  const rawId = String(staffId).trim();
  const numericId = Number(rawId);

  let user = await User.findOne({ userId: rawId }).lean();
  if (!user) {
    try {
      const synced = await syncSingleUser(rawId);
      if (synced) {
        user = synced.toObject ? synced.toObject() : synced;
      }
    } catch (_) {
      // Ignore JIT sync errors if Phase 1 API is unreachable
    }
  }

  const isAdmin = Boolean(user && user.isAdmin === true);
  if (isAdmin) {
    return {
      staffId: Number.isNaN(numericId) ? rawId : numericId,
      isAdmin: true,
      permissions: [...ALL_PHASE2_PERMISSIONS],
      user,
    };
  }

  if (Number.isNaN(numericId)) {
    return {
      staffId: rawId,
      isAdmin: false,
      permissions: [],
      user,
    };
  }

  const doc = await Phase2Privilege.findOne({ staff_id: numericId }).lean();
  const rawPermissions = Array.isArray(doc?.permissions) ? doc.permissions : [];
  const permissions = rawPermissions.filter(
    (p) => typeof p === "string" && ALL_PHASE2_PERMISSIONS.includes(p)
  );

  return {
    staffId: numericId,
    isAdmin: false,
    permissions,
    user,
  };
}

module.exports = {
  extractStaffId,
  resolveUserAndPermissions,
};
