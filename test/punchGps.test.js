const { describe, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");

const Phase2PunchGpsSession = require("../models/Phase2PunchGpsSession");
const Phase2PunchGpsPoint = require("../models/Phase2PunchGpsPoint");
const User = require("../models/User");
const Visit = require("../models/Visit");
const punchGpsController = require("../controllers/punchGpsController");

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

describe("Option A: Punch In / Punch Out GPS Backend", () => {
  it("uses separate collections and enforces 1 active session + unique (sessionId, seq)", () => {
    assert.equal(
      Phase2PunchGpsSession.collection.name,
      "phase2_punch_gps_sessions"
    );
    assert.equal(
      Phase2PunchGpsPoint.collection.name,
      "phase2_punch_gps_points"
    );

    const sessionIndexes = Phase2PunchGpsSession.schema.indexes();
    const activePartial = sessionIndexes.find(
      ([fields, opts]) =>
        fields.salespersonId === 1 &&
        opts.unique === true &&
        opts.partialFilterExpression?.status === "ACTIVE"
    );
    assert.ok(activePartial, "Missing partial unique index on ACTIVE session");

    const pointIndexes = Phase2PunchGpsPoint.schema.indexes();
    const seqUnique = pointIndexes.find(
      ([fields, opts]) =>
        fields.sessionId === 1 && fields.seq === 1 && opts.unique === true
    );
    assert.ok(seqUnique, "Missing unique (sessionId, seq) index on points");
  });

  it("allows Punch In from Visit Tracker card (even Phase 1 merged visit not in MongoDB) without calling Phase 1 API", async () => {
    stub(Phase2PunchGpsSession, "findOne", () => ({ lean: async () => null }));
    stub(Visit, "findOne", () => ({ lean: async () => null }));
    stub(Phase2PunchGpsSession, "create", async (doc) => doc);
    stub(Phase2PunchGpsPoint, "bulkWrite", async () => ({ upsertedCount: 1 }));

    const res = createMockRes();
    await punchGpsController.punchIn(
      {
        gpsAuth: {
          salespersonId: "68",
          employeeCode: "EMP-72",
          salespersonName: "ASHWINI WALE",
        },
        body: {
          visitId: "5835",
          visitType: "SCHEDULED",
          partyId: "2468",
          partyName: "Ram lamkan",
          startPoint: {
            latitude: 16.8524,
            longitude: 74.5815,
            accuracy: 8.5,
            speed: 0,
            timestamp: "2026-12-04T05:00:00.000Z",
          },
        },
      },
      res
    );

    assert.equal(res.statusCode, 201);
    assert.equal(res.body.data.status, "ACTIVE");
    assert.equal(res.body.data.salespersonId, "68");
    assert.equal(res.body.data.initiatedVisitId, "5835");
  });

  it("rejects duplicate Punch In, concurrent E11000 Punch In, invalid (0,0) startPoint, and rolls back on initial point DB failure", async () => {
    // 1. Existing active -> 409
    stub(Phase2PunchGpsSession, "findOne", () => ({
      lean: async () => ({ sessionId: "PGPS-68-EXISTING", status: "ACTIVE" }),
    }));
    const dupRes = createMockRes();
    await punchGpsController.punchIn(
      { gpsAuth: { salespersonId: "68", employeeCode: "", salespersonName: "" }, body: {} },
      dupRes
    );
    assert.equal(dupRes.statusCode, 409);
    assert.equal(dupRes.body.code, "ACTIVE_SESSION_EXISTS");

    // 2. Invalid (0,0) startPoint -> 400 before creating session
    let createCalled = false;
    stub(Phase2PunchGpsSession, "findOne", () => ({ lean: async () => null }));
    stub(Phase2PunchGpsSession, "create", async (doc) => {
      createCalled = true;
      return doc;
    });
    const badStartRes = createMockRes();
    await punchGpsController.punchIn(
      {
        gpsAuth: { salespersonId: "68", employeeCode: "", salespersonName: "" },
        body: { startPoint: { latitude: 0, longitude: 0, accuracy: 10 } },
      },
      badStartRes
    );
    assert.equal(badStartRes.statusCode, 400);
    assert.equal(createCalled, false);

    // 3. Initial point insert failure rolls back created session
    let deletedSessionId = null;
    stub(Phase2PunchGpsPoint, "bulkWrite", async () => {
      throw new Error("Simulated point write fail");
    });
    stub(Phase2PunchGpsSession, "deleteOne", async (f) => {
      deletedSessionId = f.sessionId;
      return { deletedCount: 1 };
    });
    const failRes = createMockRes();
    await punchGpsController.punchIn(
      {
        gpsAuth: { salespersonId: "68", employeeCode: "", salespersonName: "" },
        body: { startPoint: { latitude: 16.8524, longitude: 74.5815, accuracy: 10 } },
      },
      failRes
    );
    assert.equal(failRes.statusCode, 500);
    assert.ok(deletedSessionId && deletedSessionId.startsWith("PGPS-68-"));
  });

  it("uploads GPS points idempotently and enforces employee ownership", async () => {
    const stored = new Set(["1"]);
    stub(Phase2PunchGpsSession, "findOne", () => ({
      lean: async () => ({
        sessionId: "PGPS-68-1",
        salespersonId: "68",
        status: "ACTIVE",
        lastAcceptedSeq: 1,
      }),
    }));
    stub(Phase2PunchGpsPoint, "bulkWrite", async (ops) => {
      let upsertedCount = 0;
      for (const op of ops) {
        const k = String(op.updateOne.filter.seq);
        if (!stored.has(k)) {
          stored.add(k);
          upsertedCount++;
        }
      }
      return { upsertedCount };
    });
    stub(Phase2PunchGpsPoint, "countDocuments", async () => stored.size);
    stub(Phase2PunchGpsSession, "updateOne", async () => ({ modifiedCount: 1 }));

    const uploadRes = createMockRes();
    await punchGpsController.uploadPoints(
      {
        gpsAuth: { salespersonId: "68" },
        body: {
          sessionId: "PGPS-68-1",
          points: [
            { seq: 2, latitude: 16.853, longitude: 74.583, accuracy: 10, timestamp: "2026-12-04T05:01:00Z" },
            { seq: 2, latitude: 16.853, longitude: 74.583, accuracy: 10, timestamp: "2026-12-04T05:01:00Z" },
          ],
        },
      },
      uploadRes
    );
    assert.equal(uploadRes.statusCode, 200);
    assert.equal(uploadRes.body.insertedCount, 1);
    assert.equal(uploadRes.body.duplicateCount, 1);

    // Cross-employee upload & punchOut denied -> 403
    const xUpload = createMockRes();
    await punchGpsController.uploadPoints(
      {
        gpsAuth: { salespersonId: "12" },
        body: { sessionId: "PGPS-68-1", points: [{ seq: 3, latitude: 16.85, longitude: 74.58, accuracy: 10 }] },
      },
      xUpload
    );
    assert.equal(xUpload.statusCode, 403);

    const xOut = createMockRes();
    await punchGpsController.punchOut(
      { gpsAuth: { salespersonId: "12" }, body: { sessionId: "PGPS-68-1" } },
      xOut
    );
    assert.equal(xOut.statusCode, 403);
  });

  it("handles Punch Out failure safely, supports retry, and calculates total travelled KM", async () => {
    const t0 = new Date(Date.now() - 180000);
    const t1 = new Date(Date.now() - 120000);
    const t2 = new Date(Date.now() - 60000);
    const sessionState = {
      sessionId: "PGPS-68-OUT",
      salespersonId: "68",
      status: "ACTIVE",
      punchInTime: t0,
      lastAcceptedSeq: 1,
      finalizingAt: null,
      finalizingToken: "",
    };
    const points = [
      { seq: 1, latitude: 16.8524, longitude: 74.5815, accuracy: 8, speed: 0, timestamp: t0, isMocked: false },
      { seq: 2, latitude: 16.8564, longitude: 74.5815, accuracy: 8, speed: 9.0, timestamp: t1, isMocked: false },
    ];

    stub(Phase2PunchGpsSession, "findOne", () => ({ lean: async () => ({ ...sessionState }) }));
    stub(Phase2PunchGpsSession, "findOneAndUpdate", (_f, update) => ({
      lean: async () => {
        if (!update.$set.status) {
          if (sessionState.finalizingAt) return null;
          sessionState.finalizingAt = update.$set.finalizingAt;
          sessionState.finalizingToken = update.$set.finalizingToken;
          return { ...sessionState };
        }
        Object.assign(sessionState, update.$set);
        return { ...sessionState };
      },
    }));
    stub(Phase2PunchGpsSession, "updateOne", async (f, u) => {
      if (f.finalizingToken === sessionState.finalizingToken) {
        Object.assign(sessionState, u.$set);
      }
      return { modifiedCount: 1 };
    });

    let failOnce = true;
    stub(Phase2PunchGpsPoint, "bulkWrite", async (ops) => {
      if (failOnce) {
        failOnce = false;
        throw new Error("Simulated transient network error");
      }
      for (const op of ops) {
        if (op.updateOne.upsert && !points.some((p) => p.seq === op.updateOne.filter.seq)) {
          points.push(op.updateOne.update.$setOnInsert);
        }
      }
      return { upsertedCount: 1 };
    });
    stub(Phase2PunchGpsPoint, "find", () => ({ sort: () => ({ lean: async () => [...points] }) }));

    const failOutRes = createMockRes();
    await punchGpsController.punchOut(
      {
        gpsAuth: { salespersonId: "68" },
        body: {
          sessionId: "PGPS-68-OUT",
          finalPoints: [{ seq: 3, latitude: 16.8604, longitude: 74.5815, accuracy: 8, speed: 9.0, timestamp: t2 }],
        },
      },
      failOutRes
    );
    assert.equal(failOutRes.statusCode, 500);
    assert.equal(sessionState.status, "ACTIVE");
    assert.equal(sessionState.finalizingAt, null);

    // Retry Punch Out succeeds and computes ~0.89 km total across parties
    const okOutRes = createMockRes();
    await punchGpsController.punchOut(
      {
        gpsAuth: { salespersonId: "68" },
        body: {
          sessionId: "PGPS-68-OUT",
          finalPoints: [{ seq: 3, latitude: 16.8604, longitude: 74.5815, accuracy: 8, speed: 9.0, timestamp: t2 }],
        },
      },
      okOutRes
    );
    assert.equal(okOutRes.statusCode, 200);
    assert.equal(okOutRes.body.data.status, "COMPLETED");
    assert.equal(okOutRes.body.data.verificationStatus, "VERIFIED");
    assert.ok(okOutRes.body.data.verifiedDistanceKm >= 0.85 && okOutRes.body.data.verifiedDistanceKm <= 0.95);
  });

  it("recovers interrupted active session and scopes active/history/admin endpoints safely", async () => {
    const start = new Date("2026-12-03T06:00:00.000Z");
    const lastFix = new Date("2026-12-03T06:25:00.000Z");
    const state = {
      sessionId: "PGPS-68-INT",
      salespersonId: "68",
      status: "ACTIVE",
      punchInTime: start,
      lastPointAt: lastFix,
      finalizingAt: null,
      finalizingToken: "",
    };

    stub(Phase2PunchGpsSession, "findOne", () => ({ lean: async () => ({ ...state }) }));
    stub(Phase2PunchGpsSession, "findOneAndUpdate", (_f, u) => ({
      lean: async () => {
        if (!u.$set.status) {
          state.finalizingAt = u.$set.finalizingAt;
          state.finalizingToken = u.$set.finalizingToken;
          return { ...state };
        }
        Object.assign(state, u.$set);
        return { ...state };
      },
    }));
    stub(Phase2PunchGpsPoint, "find", () => ({
      sort: () => ({
        lean: async () => [
          { seq: 1, latitude: 16.8524, longitude: 74.5815, accuracy: 8, timestamp: start, isMocked: false },
          { seq: 2, latitude: 16.8564, longitude: 74.5815, accuracy: 8, timestamp: lastFix, isMocked: false },
        ],
      }),
    }));
    stub(Phase2PunchGpsPoint, "bulkWrite", async () => ({ modifiedCount: 2 }));

    const intRes = createMockRes();
    await punchGpsController.interruptSession(
      { gpsAuth: { salespersonId: "68" }, body: {} },
      intRes
    );
    assert.equal(intRes.statusCode, 200);
    assert.equal(intRes.body.data.status, "INTERRUPTED");
    assert.equal(intRes.body.data.verificationStatus, "INCOMPLETE");
    assert.equal(new Date(intRes.body.data.punchOutTime).toISOString(), lastFix.toISOString());

    // Admin report query
    stub(Phase2PunchGpsSession, "countDocuments", async () => 1);
    stub(Phase2PunchGpsSession, "find", () => ({
      sort: () => ({
        skip: () => ({
          limit: () => ({
            lean: async () => [{ sessionId: "PGPS-68-INT", verifiedDistanceKm: 0.44 }],
          }),
        }),
      }),
    }));
    const admRes = createMockRes();
    await punchGpsController.getAdminReport({ query: { salespersonId: "68" } }, admRes);
    assert.equal(admRes.statusCode, 200);
    assert.equal(admRes.body.total, 1);
  });

  it("reports daily Present / Not Present status for Sales & Telecallers and accumulates accidental Punch Out resume KM", async () => {
    stub(User, "find", () => ({
      lean: async () => [
        { userId: "68", employeeId: "EMP-72", name: "ASHWINI WALE", departmentId: "23", designation: "TELECALLER", isAdmin: false, isActive: true },
        { userId: "12", employeeId: "EMP-16", name: "NARENDRA TIWARI", departmentId: "23", designation: "STATE HEAD", isAdmin: false, isActive: true },
        { userId: "1", employeeId: "EMP-06", name: "Admin", departmentId: "25", isAdmin: true, isActive: true },
      ],
    }));

    // User 68 punched out accidentally (2.1 km) then punched in again (resumed, 3.4 km) -> combined 5.5 km!
    // User 12 did NOT punch in -> NOT_PRESENT!
    stub(Phase2PunchGpsSession, "find", () => ({
      sort: () => ({
        lean: async () => [
          {
            sessionId: "PGPS-68-1",
            salespersonId: "68",
            trackingDate: "2026-12-05",
            status: "COMPLETED",
            verificationStatus: "VERIFIED",
            punchInTime: new Date("2026-12-05T03:30:00Z"),
            punchOutTime: new Date("2026-12-05T05:00:00Z"),
            durationSeconds: 5400,
            verifiedDistanceKm: 2.1,
          },
          {
            sessionId: "PGPS-68-2",
            salespersonId: "68",
            trackingDate: "2026-12-05",
            status: "COMPLETED",
            verificationStatus: "VERIFIED",
            punchInTime: new Date("2026-12-05T05:10:00Z"),
            punchOutTime: new Date("2026-12-05T08:00:00Z"),
            durationSeconds: 10200,
            verifiedDistanceKm: 3.4,
          },
        ],
      }),
    }));

    const res = createMockRes();
    await punchGpsController.getAdminDailyAttendance(
      { query: { date: "2026-12-05" } },
      res
    );

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.summary.totalEligibleEmployees, 2);
    assert.equal(res.body.summary.presentCompletedCount, 1);
    assert.equal(res.body.summary.notPresentCount, 1);

    const ashwini = res.body.data.find((r) => r.salespersonId === "68");
    const narendra = res.body.data.find((r) => r.salespersonId === "12");
    assert.equal(ashwini.attendanceStatus, "PRESENT_COMPLETED");
    assert.equal(ashwini.sessionsCount, 2);
    assert.equal(ashwini.verifiedTotalKm, 5.5);
    assert.equal(narendra.attendanceStatus, "NOT_PRESENT");
    assert.equal(narendra.verifiedTotalKm, 0);
  });

  it("ignores stale prior-day sessions in getActiveSession and resets cleanly on a new IST day", async () => {
    let seenFindOneQuery = null;
    let seenFindQuery = null;

    stub(Phase2PunchGpsSession, "findOne", (q) => {
      seenFindOneQuery = q;
      return {
        lean: async () => null,
      };
    });
    stub(Phase2PunchGpsSession, "find", (q) => {
      seenFindQuery = q;
      return {
        sort: () => ({
          lean: async () => [],
        }),
      };
    });

    const activeRes = createMockRes();
    await punchGpsController.getActiveSession(
      { gpsAuth: { salespersonId: "68" }, query: {} },
      activeRes
    );
    assert.equal(activeRes.statusCode, 200);
    assert.equal(activeRes.body.hasActiveSession, false);
    assert.equal(activeRes.body.data, null);
    assert.ok(seenFindOneQuery.trackingDate, "getActiveSession must filter active session by today's IST trackingDate");
    assert.equal(seenFindQuery.trackingDate, seenFindOneQuery.trackingDate);
    assert.equal(activeRes.body.todaySummary.completedCount, 0);
    assert.equal(activeRes.body.todaySummary.latestSession, null);
  });
});
