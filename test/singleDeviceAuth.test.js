const { describe, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");

const User = require("../models/User");
const LoginLog = require("../models/LoginLog");
const Phase2PunchGpsSession = require("../models/Phase2PunchGpsSession");
const Phase2PunchGpsPoint = require("../models/Phase2PunchGpsPoint");
const authController = require("../controllers/authController");
const {
  createRequireDeviceSession,
  validateDeviceOwnership,
} = require("../middleware/requireDeviceSession");
const { createRequireSalespersonGps } = require("../middleware/requireGpsAccess");
const { Phase2Privilege } = require("../models/Phase2Privilege");

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

const restores = [];
function stub(obj, method, fn) {
  const orig = obj[method];
  obj[method] = fn;
  restores.push(() => {
    obj[method] = orig;
  });
}

afterEach(() => {
  while (restores.length > 0) {
    restores.pop()();
  }
});

describe("Single Active Device Login & GPS Interruption", () => {
  it("User schema defines activeDeviceId (indexed), activeDeviceSessionId, and deviceLoginAt", () => {
    assert.ok(User.schema.path("activeDeviceId"));
    assert.ok(User.schema.path("activeDeviceSessionId"));
    assert.ok(User.schema.path("deviceLoginAt"));

    const indexes = User.schema.indexes();
    const hasDeviceIdx = indexes.some(([fields]) => fields.activeDeviceId === 1);
    assert.ok(hasDeviceIdx, "User schema should index activeDeviceId");
  });

  it("syncLogin requires x-device-id / deviceId and atomically registers activeDeviceId + activeDeviceSessionId", async () => {
    const missingRes = createMockRes();
    await authController.syncLogin({ headers: {}, body: { userId: "105" } }, missingRes);
    assert.equal(missingRes.statusCode, 400);
    assert.equal(missingRes.body.code, "DEVICE_ID_REQUIRED");

    let savedUpdate = null;
    stub(User, "findOne", () => ({
      select: () => ({ lean: async () => null }),
      lean: async () => ({ userId: "105", isAdmin: false }),
    }));
    stub(User, "findOneAndUpdate", (_filter, update) => {
      savedUpdate = update.$set;
      return {
        userId: "105",
        employeeId: "EMP-105",
        name: "Test User",
        isAdmin: false,
        phase2Role: "user",
        lastLoginAt: update.$set.lastLoginAt,
        activeDeviceId: update.$set.activeDeviceId,
        activeDeviceSessionId: update.$set.activeDeviceSessionId,
        deviceLoginAt: update.$set.deviceLoginAt,
      };
    });
    stub(LoginLog, "create", async (doc) => doc);
    stub(Phase2Privilege, "findOne", () => ({ lean: async () => ({ permissions: ["visit_tracker"] }) }));

    const res = createMockRes();
    await authController.syncLogin(
      {
        headers: { "x-device-id": "uuid-phone-a" },
        socket: { remoteAddress: "127.0.0.1" },
        body: { userId: "105", employeeId: "EMP-105", name: "Test User" },
      },
      res
    );

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data.activeDeviceId, "uuid-phone-a");
    assert.ok(res.body.data.activeDeviceSessionId.length > 10);
    assert.ok(res.body.data.deviceLoginAt);
    assert.equal(savedUpdate.activeDeviceId, "uuid-phone-a");
  });

  it("Phone B login interrupts Phone A active GPS session without fake punchOutTime and preserves points/KM", async () => {
    const t0 = new Date("2026-12-07T05:00:00.000Z");
    const t1 = new Date("2026-12-07T05:10:00.000Z");
    const sessionState = {
      sessionId: "PGPS-105-ACTIVE",
      salespersonId: "105",
      status: "ACTIVE",
      punchInTime: t0,
      lastPointAt: t1,
      finalizingAt: null,
      finalizingToken: "",
    };

    let userFindCalls = 0;
    stub(User, "findOne", () => {
      userFindCalls++;
      if (userFindCalls === 1) {
        return {
          select: () => ({
            lean: async () => ({
              userId: "105",
              activeDeviceId: "uuid-phone-a",
              activeDeviceSessionId: "sess-a",
            }),
          }),
        };
      }
      return {
        lean: async () => ({ userId: "105", isAdmin: false }),
      };
    });

    stub(User, "findOneAndUpdate", (_f, update) => ({
      userId: "105",
      employeeId: "EMP-105",
      name: "Test User",
      isAdmin: false,
      phase2Role: "user",
      lastLoginAt: update.$set.lastLoginAt,
      activeDeviceId: update.$set.activeDeviceId,
      activeDeviceSessionId: update.$set.activeDeviceSessionId,
      deviceLoginAt: update.$set.deviceLoginAt,
    }));
    stub(LoginLog, "create", async (doc) => doc);
    stub(Phase2Privilege, "findOne", () => ({ lean: async () => ({ permissions: [] }) }));

    stub(Phase2PunchGpsSession, "findOne", () => ({
      lean: async () => ({ ...sessionState }),
    }));
    stub(Phase2PunchGpsSession, "findOneAndUpdate", (_f, u) => ({
      lean: async () => {
        if (!u.$set.status) {
          sessionState.finalizingAt = u.$set.finalizingAt;
          sessionState.finalizingToken = u.$set.finalizingToken;
          return { ...sessionState };
        }
        Object.assign(sessionState, u.$set);
        return { ...sessionState };
      },
    }));
    stub(Phase2PunchGpsPoint, "find", () => ({
      sort: () => ({
        lean: async () => [
          { seq: 1, latitude: 16.8524, longitude: 74.5815, accuracy: 8, timestamp: t0, isMocked: false },
          { seq: 2, latitude: 16.8604, longitude: 74.5815, accuracy: 8, timestamp: t1, isMocked: false },
        ],
      }),
    }));
    stub(Phase2PunchGpsPoint, "bulkWrite", async () => ({ modifiedCount: 2 }));

    const res = createMockRes();
    await authController.syncLogin(
      {
        headers: { "x-device-id": "uuid-phone-b" },
        socket: { remoteAddress: "127.0.0.1" },
        body: { userId: "105", employeeId: "EMP-105", name: "Test User" },
      },
      res
    );

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data.activeDeviceId, "uuid-phone-b");
    assert.equal(res.body.data.interruptedPreviousGpsSession, true);
    assert.equal(sessionState.status, "INTERRUPTED");
    assert.equal(sessionState.punchOutTime, null);
    assert.equal(new Date(sessionState.lastPointAt).toISOString(), t1.toISOString());
    assert.ok(sessionState.verifiedDistanceKm > 0.8);
    assert.ok(sessionState.qualityFlags.includes("DEVICE_REPLACED"));
  });

  it("returns 401 DEVICE_LOGGED_OUT when Phone A accesses protected GPS or validate-device endpoints", async () => {
    const phoneBUser = {
      userId: "105",
      employeeId: "EMP-105",
      name: "Test User",
      departmentId: "23",
      isAdmin: false,
      isActive: true,
      activeDeviceId: "uuid-phone-b",
      activeDeviceSessionId: "sess-b",
    };

    const gpsMw = createRequireSalespersonGps({
      findUserById: async () => phoneBUser,
    });
    const deviceMw = createRequireDeviceSession({
      findUserById: async () => phoneBUser,
      requireRegisteredDevice: true,
    });

    // Phone A blocked on GPS endpoint
    const gpsResA = createMockRes();
    let nextCalled = false;
    await gpsMw(
      {
        headers: {
          "x-staff-id": "105",
          "x-device-id": "uuid-phone-a",
          "x-device-session-id": "sess-a",
        },
      },
      gpsResA,
      () => {
        nextCalled = true;
      }
    );
    assert.equal(nextCalled, false);
    assert.equal(gpsResA.statusCode, 401);
    assert.equal(gpsResA.body.code, "DEVICE_LOGGED_OUT");

    // Phone A blocked on validate-device endpoint
    const valResA = createMockRes();
    await deviceMw(
      {
        headers: {
          "x-staff-id": "105",
          "x-device-id": "uuid-phone-a",
          "x-device-session-id": "sess-a",
        },
      },
      valResA,
      () => {
        nextCalled = true;
      }
    );
    assert.equal(nextCalled, false);
    assert.equal(valResA.statusCode, 401);
    assert.equal(valResA.body.code, "DEVICE_LOGGED_OUT");

    // Phone B allowed on both
    const gpsResB = createMockRes();
    let gpsNextB = false;
    await gpsMw(
      {
        headers: {
          "x-staff-id": "105",
          "x-device-id": "uuid-phone-b",
          "x-device-session-id": "sess-b",
        },
      },
      gpsResB,
      () => {
        gpsNextB = true;
      }
    );
    assert.equal(gpsNextB, true);

    const checkB = validateDeviceOwnership(
      {
        headers: {
          "x-device-id": "uuid-phone-b",
          "x-device-session-id": "sess-b",
        },
      },
      phoneBUser,
      { requireRegisteredDevice: true }
    );
    assert.equal(checkB.valid, true);
  });
});
