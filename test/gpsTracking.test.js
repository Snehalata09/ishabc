const { describe, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");

const Phase2PartyGpsTracking = require("../models/Phase2PartyGpsTracking");
const Phase2PartyGpsPoint = require("../models/Phase2PartyGpsPoint");
const Visit = require("../models/Visit");
const Expense = require("../models/Expense");

const {
  parseDepartmentIds,
  isSalesDepartmentUser,
  resolveUserActiveStatus,
  evaluateSalespersonGpsEligibility,
  evaluateAdminGpsAccess,
} = require("../services/gpsEligibilityService");
const {
  haversineMeters,
  isValidCoordinate,
  formatIstDate,
  calculateSessionDistance,
} = require("../services/gpsDistanceService");
const {
  AUDIT_STATUS_RECORDED,
  AUDIT_STATUS_PARTIAL,
  AUDIT_STATUS_INCOMPLETE,
  AUDIT_STATUS_NOT_RECORDED,
  buildDailyGpsAuditSummary,
  getAdminExpenseGpsAudit,
} = require("../services/gpsExpenseAuditService");
const {
  extractHeaderStaffId,
  createRequireSalespersonGps,
  createRequireAdminGpsReadOnly,
} = require("../middleware/requireGpsAccess");
const gpsController = require("../controllers/gpsTrackingController");

function createMockRes() {
  const res = {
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
  return res;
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
    const restore = restores.pop();
    restore();
  }
});

describe("1. Schema & Index Definitions", () => {
  it("enforces required collection names and partial/unique indexes", () => {
    assert.equal(
      Phase2PartyGpsTracking.collection.name,
      "phase2_party_gps_tracking"
    );
    assert.equal(Phase2PartyGpsPoint.collection.name, "phase2_party_gps_points");

    const trackingIndexes = Phase2PartyGpsTracking.schema.indexes();
    const activePartialUnique = trackingIndexes.find(
      ([fields, opts]) =>
        fields.salespersonId === 1 &&
        opts.unique === true &&
        opts.partialFilterExpression &&
        opts.partialFilterExpression.status === "ACTIVE"
    );
    assert.ok(
      activePartialUnique,
      "Missing partial unique index enforcing 1 ACTIVE session per salesperson"
    );

    const pointIndexes = Phase2PartyGpsPoint.schema.indexes();
    const dedupPointIdx = pointIndexes.find(
      ([fields, opts]) =>
        fields.trackingSessionId === 1 && fields.seq === 1 && opts.unique === true
    );
    assert.ok(
      dedupPointIdx,
      "Missing unique (trackingSessionId, seq) index on gps points"
    );
  });
});

describe("2. Salesperson Eligibility & Active Status Evidence", () => {
  it("supports comma-separated department IDs like 11,23", () => {
    assert.deepEqual(parseDepartmentIds("11, 23"), ["11", "23"]);
    assert.equal(
      isSalesDepartmentUser({ departmentId: "11,23", designation: "SALES MANAGER" }),
      true
    );
    assert.equal(isSalesDepartmentUser({ departmentId: "11" }), false);
  });

  it("allows active Sales dept 23, Telecaller in dept 23, and multi-dept 11,23", () => {
    const standardSales = evaluateSalespersonGpsEligibility({
      userId: "12",
      employeeId: "EMP-16",
      name: "NARENDRA TIWARI",
      departmentId: "23",
      designation: "STATE HEAD",
      isAdmin: false,
      isActive: true,
    });
    assert.equal(standardSales.eligible, true);

    const telecaller = evaluateSalespersonGpsEligibility({
      userId: "68",
      employeeId: "EMP-72",
      name: "ASHWINI WALE",
      departmentId: "23",
      designation: "TELECALLER",
      isAdmin: false,
      isActive: true,
    });
    assert.equal(telecaller.eligible, true);

    const multiDeptWithRawProof = evaluateSalespersonGpsEligibility({
      userId: "11",
      employeeId: "EMP-15",
      name: "ALKA PULLUGUJU",
      departmentId: "11,23",
      designation: "SALES MANAGER",
      isAdmin: false,
      rawProfile: { is_deleted: "0", status: "1" },
    });
    assert.equal(multiDeptWithRawProof.eligible, true);
    assert.equal(multiDeptWithRawProof.activeProof, "PHASE1_RAW_PROFILE_ACTIVE");
  });

  it("denies non-Sales dept, Admin, inactive users, and unverified missing isActive", () => {
    // Non-sales dept even with sales-like designation
    const nonSales = evaluateSalespersonGpsEligibility({
      userId: "32",
      departmentId: "11",
      designation: "SALES EXECUTIVE",
      isAdmin: false,
      isActive: true,
    });
    assert.equal(nonSales.eligible, false);
    assert.equal(nonSales.code, "NON_SALES_DEPARTMENT");

    // Admin even if dept 23
    const adminUser = evaluateSalespersonGpsEligibility({
      userId: "1",
      departmentId: "23",
      isAdmin: true,
      isActive: true,
    });
    assert.equal(adminUser.eligible, false);
    assert.equal(adminUser.code, "ADMIN_EXCLUDED");

    // Inactive user
    const inactiveUser = evaluateSalespersonGpsEligibility({
      userId: "99",
      departmentId: "23",
      isAdmin: false,
      isActive: false,
    });
    assert.equal(inactiveUser.eligible, false);
    assert.equal(inactiveUser.code, "USER_INACTIVE");

    // Phase 1 deleted in rawProfile overrides missing isActive
    const phase1Deleted = resolveUserActiveStatus({
      userId: "99",
      departmentId: "23",
      rawProfile: { is_deleted: "1", status: "1" },
    });
    assert.equal(phase1Deleted.active, false);

    // Missing isActive WITHOUT rawProfile proof fails closed
    const missingBoth = evaluateSalespersonGpsEligibility({
      userId: "99",
      departmentId: "23",
      isAdmin: false,
    });
    assert.equal(missingBoth.eligible, false);
    assert.equal(missingBoth.code, "ACTIVE_STATUS_UNVERIFIED");
  });

  it("enforces header-only x-staff-id and Admin read-only authorization", async () => {
    const reqWithBodyOnly = { headers: {}, body: { salespersonId: "68" }, query: { staff_id: "68" } };
    assert.equal(extractHeaderStaffId(reqWithBodyOnly), null);

    const spMiddleware = createRequireSalespersonGps({
      findUserById: async (id) =>
        id === "68"
          ? { userId: "68", employeeId: "EMP-72", name: "ASHWINI", departmentId: "23", isAdmin: false, isActive: true }
          : null,
    });

    const req = { headers: { "x-staff-id": "68" }, body: { salespersonId: "12" } };
    const res = createMockRes();
    let nextCalled = false;
    await spMiddleware(req, res, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, true);
    assert.equal(req.gpsAuth.salespersonId, "68");

    const adminMw = createRequireAdminGpsReadOnly({
      findUserById: async () => ({
        userId: "68",
        departmentId: "23",
        isAdmin: false,
        isActive: true,
      }),
    });
    const adminRes = createMockRes();
    let adminNext = false;
    await adminMw({ headers: { "x-staff-id": "68" } }, adminRes, () => {
      adminNext = true;
    });
    assert.equal(adminNext, false);
    assert.equal(adminRes.statusCode, 403);
    assert.equal(evaluateAdminGpsAccess({ userId: "1", isAdmin: true, isActive: true }).authorized, true);
  });
});

describe("3. GPS Distance Calculation & Quality Filters", () => {
  it("computes accurate Haversine movement while filtering stationary drift", () => {
    const t0 = new Date("2026-12-04T05:00:00.000Z").getTime();
    const points = [
      // Start point (seq 1)
      { seq: 1, latitude: 16.8524, longitude: 74.5815, accuracy: 8, speed: 0, timestamp: new Date(t0), isMocked: false },
      // Small 4m drift while stationary (seq 2 -> ignored, anchor held)
      { seq: 2, latitude: 16.85243, longitude: 74.58152, accuracy: 8, speed: 0.1, timestamp: new Date(t0 + 15000), isMocked: false },
      // Legitimate move ~520m east (seq 3 -> counted)
      { seq: 3, latitude: 16.8524, longitude: 74.5864, accuracy: 8, speed: 8.5, timestamp: new Date(t0 + 75000), isMocked: false },
      // Another legitimate move ~530m east (seq 4 -> counted)
      { seq: 4, latitude: 16.8524, longitude: 74.5914, accuracy: 10, speed: 9.0, timestamp: new Date(t0 + 135000), isMocked: false },
    ];

    const res = calculateSessionDistance(points);
    const expectedMeters =
      haversineMeters(16.8524, 74.5815, 16.8524, 74.5864) +
      haversineMeters(16.8524, 74.5864, 16.8524, 74.5914);
    assert.equal(res.verificationStatus, "VERIFIED");
    assert.equal(res.verifiedDistanceKm, Number((expectedMeters / 1000).toFixed(2)));
    assert.equal(res.pointOutcomes[1].rejectionReason, "STATIONARY_DRIFT");
    assert.equal(res.pointOutcomes[1].segmentDistanceKm, 0);
  });

  it("rejects invalid coordinates, poor accuracy (>50m), and mock locations", () => {
    const t0 = new Date("2026-12-04T05:00:00.000Z").getTime();
    const points = [
      { seq: 1, latitude: 16.8524, longitude: 74.5815, accuracy: 10, timestamp: new Date(t0), isMocked: false },
      { seq: 2, latitude: 0, longitude: 0, accuracy: 5, timestamp: new Date(t0 + 10000), isMocked: false },
      { seq: 3, latitude: 16.855, longitude: 74.585, accuracy: 120, timestamp: new Date(t0 + 20000), isMocked: false },
      { seq: 4, latitude: 16.860, longitude: 74.590, accuracy: 5, timestamp: new Date(t0 + 30000), isMocked: true },
      { seq: 5, latitude: 16.8525, longitude: 74.5865, accuracy: 10, timestamp: new Date(t0 + 60000), isMocked: false },
    ];

    assert.equal(isValidCoordinate(0, 0), false);
    assert.equal(isValidCoordinate(95, 74), false);

    const res = calculateSessionDistance(points);
    assert.equal(res.verificationStatus, "SUSPICIOUS");
    assert.ok(res.qualityFlags.includes("INVALID_COORDINATES_IGNORED"));
    assert.ok(res.qualityFlags.includes("POOR_ACCURACY_FILTERED"));
    assert.ok(res.qualityFlags.includes("MOCK_LOCATION_DETECTED"));
  });

  it("detects timestamp reversals before sorting and rejects speed spikes", () => {
    const t0 = new Date("2026-12-04T05:00:00.000Z").getTime();
    const points = [
      { seq: 1, latitude: 16.8524, longitude: 74.5815, accuracy: 8, timestamp: new Date(t0 + 60000), isMocked: false },
      // seq 2 backdated 30s earlier -> must trigger TIMESTAMP_REVERSAL
      { seq: 2, latitude: 16.8600, longitude: 74.5900, accuracy: 8, timestamp: new Date(t0 + 30000), isMocked: false },
      // seq 3 impossible jump > 160 km/h in 5 seconds
      { seq: 3, latitude: 16.9500, longitude: 74.6500, accuracy: 8, timestamp: new Date(t0 + 65000), isMocked: false },
      // seq 4 normal move 500m in 60s
      { seq: 4, latitude: 16.8524, longitude: 74.5864, accuracy: 8, timestamp: new Date(t0 + 120000), isMocked: false },
    ];

    const res = calculateSessionDistance(points);
    assert.equal(res.pointOutcomes[1].rejectionReason, "TIMESTAMP_REVERSAL");
    assert.equal(res.pointOutcomes[2].rejectionReason, "SPEED_SPIKE");
    assert.ok(res.qualityFlags.includes("TIMESTAMP_REVERSAL"));
    assert.ok(res.qualityFlags.includes("SPEED_SPIKE_DETECTED"));
  });

  it("flags large GPS gaps and marks session INCOMPLETE without crediting gap KM", () => {
    const t0 = new Date("2026-12-04T05:00:00.000Z").getTime();
    const points = [
      { seq: 1, latitude: 16.8524, longitude: 74.5815, accuracy: 10, timestamp: new Date(t0), isMocked: false },
      // 10 minutes later and ~5 km away -> gap excluded
      { seq: 2, latitude: 16.8974, longitude: 74.5815, accuracy: 10, timestamp: new Date(t0 + 600000), isMocked: false },
    ];

    const res = calculateSessionDistance(points);
    assert.equal(res.verificationStatus, "INCOMPLETE");
    assert.equal(res.verifiedDistanceKm, 0);
    assert.ok(res.qualityFlags.includes("GPS_GAP_DETECTED"));
  });

  it("formats IST date accurately across UTC midnight boundary", () => {
    // 2026-12-04T20:00:00Z is 2026-12-05 01:30 IST
    assert.equal(formatIstDate(new Date("2026-12-04T20:00:00.000Z")), "2026-12-05");
  });

  it("M1 regression: continuous stationary points >5 min followed by >1km travel produces no false GPS_GAP_DETECTED", () => {
    const t0 = new Date("2026-12-04T05:00:00.000Z").getTime();
    const points = [
      // Start point at party
      { seq: 1, latitude: 16.8524, longitude: 74.5815, accuracy: 8, speed: 0, timestamp: new Date(t0), isMocked: false },
    ];
    // Continuous stationary points every 20 seconds for 6 minutes (18 fixes = 360s)
    for (let i = 1; i <= 18; i++) {
      points.push({
        seq: i + 1,
        latitude: 16.8524 + (i % 2 === 0 ? 0.00002 : -0.00002),
        longitude: 74.5815,
        accuracy: 8,
        speed: 0.1,
        timestamp: new Date(t0 + i * 20000),
        isMocked: false,
      });
    }
    // Subsequent legitimate travel >1.2 km across continuous 20-second points
    const travelCoords = [
      [16.8554, 74.5815], // ~333m
      [16.8594, 74.5815], // ~444m
      [16.8634, 74.5815], // ~444m
    ];
    travelCoords.forEach(([lat, lng], idx) => {
      points.push({
        seq: 20 + idx,
        latitude: lat,
        longitude: lng,
        accuracy: 8,
        speed: 12.0,
        timestamp: new Date(t0 + (19 + idx) * 20000),
        isMocked: false,
      });
    });

    const res = calculateSessionDistance(points);
    assert.equal(res.qualityFlags.includes("GPS_GAP_DETECTED"), false);
    assert.equal(res.verificationStatus, "VERIFIED");
    assert.ok(res.verifiedDistanceKm >= 1.15 && res.verifiedDistanceKm <= 1.3);
  });

  it("L3 regression: rejected speed-spike points cannot inflate rawDistanceKm or verifiedDistanceKm", () => {
    const t0 = new Date("2026-12-04T05:00:00.000Z").getTime();
    const points = [
      { seq: 1, latitude: 16.8524, longitude: 74.5815, accuracy: 8, timestamp: new Date(t0), isMocked: false },
      // Teleport 15 km in 2 seconds -> must be rejected from BOTH verified and raw
      { seq: 2, latitude: 16.9900, longitude: 74.5815, accuracy: 8, timestamp: new Date(t0 + 2000), isMocked: false },
      // Normal 520m move from seq 1 in 60s
      { seq: 3, latitude: 16.8524, longitude: 74.5864, accuracy: 8, timestamp: new Date(t0 + 60000), isMocked: false },
    ];

    const res = calculateSessionDistance(points);
    assert.equal(res.verifiedDistanceKm, 0.52);
    assert.equal(res.rawDistanceKm, 0.52);
    assert.equal(res.rejectedPointsCount, 1);
    assert.equal(res.pointOutcomes[1].rejectionReason, "SPEED_SPIKE");
  });
});

describe("4. Controller Ownership, Start/Stop, Duplicates & Idempotent Sync", () => {
  it("enforces visit ownership and rejects cross-employee start", async () => {
    stub(Visit, "findOne", () => ({
      lean: async () => ({
        visitId: "PV-12-100-1000",
        salesPersonId: "12",
        partyId: "28",
        partyName: "S V ENTERPRISES",
        visitType: "Planned",
        status: "Scheduled",
      }),
    }));

    const res = createMockRes();
    await gpsController.startTracking(
      {
        gpsAuth: { salespersonId: "68", employeeCode: "EMP-72", salespersonName: "ASHWINI" },
        body: { visitId: "PV-12-100-1000" },
      },
      res
    );

    assert.equal(res.statusCode, 403);
    assert.equal(res.body.code, "VISIT_OWNERSHIP_DENIED");
  });

  it("allows Unplanned visit with empty partyId anchored by unique visitId", async () => {
    let savedDoc = null;
    stub(Visit, "findOne", () => ({
      lean: async () => ({
        visitId: "UV-68-1796000-1234",
        salesPersonId: "68",
        partyId: "",
        partyName: "New Walk-in Party",
        visitType: "Unplanned Visit",
        isUnplanned: true,
        status: "Scheduled",
      }),
    }));
    stub(Phase2PartyGpsTracking, "findOne", () => ({ lean: async () => null }));
    stub(Phase2PartyGpsTracking, "create", async (doc) => {
      savedDoc = doc;
      return doc;
    });

    const res = createMockRes();
    await gpsController.startTracking(
      {
        gpsAuth: { salespersonId: "68", employeeCode: "EMP-72", salespersonName: "ASHWINI" },
        body: { visitId: "UV-68-1796000-1234" },
      },
      res
    );

    assert.equal(res.statusCode, 201);
    assert.equal(savedDoc.visitType, "UNPLANNED");
    assert.equal(savedDoc.partyId, "");
    assert.equal(savedDoc.visitId, "UV-68-1796000-1234");
    assert.equal(savedDoc.salespersonId, "68");
  });

  it("prevents duplicate active session and handles E11000 concurrent start race", async () => {
    stub(Visit, "findOne", () => ({
      lean: async () => ({
        visitId: "PV-68-100-1111",
        salesPersonId: "68",
        partyId: "2468",
        partyName: "Ram lamkan",
        visitType: "Planned",
        status: "Scheduled",
      }),
    }));

    // Simulate second start finding existing active session
    stub(Phase2PartyGpsTracking, "findOne", () => ({
      lean: async () => ({ trackingSessionId: "GPS-68-EXISTING", status: "ACTIVE" }),
    }));
    const res1 = createMockRes();
    await gpsController.startTracking(
      {
        gpsAuth: { salespersonId: "68", employeeCode: "EMP-72", salespersonName: "ASHWINI" },
        body: { visitId: "PV-68-100-1111" },
      },
      res1
    );
    assert.equal(res1.statusCode, 409);
    assert.equal(res1.body.code, "ACTIVE_SESSION_EXISTS");

    // Simulate race passing initial findOne, caught by partial unique index E11000
    let findCalls = 0;
    stub(Phase2PartyGpsTracking, "findOne", () => ({
      lean: async () => {
        findCalls++;
        return findCalls === 1 ? null : { trackingSessionId: "GPS-68-WINNING", status: "ACTIVE" };
      },
    }));
    stub(Phase2PartyGpsTracking, "create", async () => {
      const err = new Error("E11000 duplicate key");
      err.code = 11000;
      throw err;
    });
    const res2 = createMockRes();
    await gpsController.startTracking(
      {
        gpsAuth: { salespersonId: "68", employeeCode: "EMP-72", salespersonName: "ASHWINI" },
        body: { visitId: "PV-68-100-1111" },
      },
      res2
    );
    assert.equal(res2.statusCode, 409);
    assert.equal(res2.body.activeSession.trackingSessionId, "GPS-68-WINNING");
  });

  it("makes point uploads idempotent by (trackingSessionId, seq)", async () => {
    stub(Phase2PartyGpsTracking, "findOne", () => ({
      lean: async () => ({
        trackingSessionId: "GPS-68-1",
        salespersonId: "68",
        visitId: "PV-68-1",
        status: "ACTIVE",
        lastAcceptedSeq: 1,
      }),
    }));

    const stored = new Set(["1"]);
    stub(Phase2PartyGpsPoint, "bulkWrite", async (ops) => {
      let upsertedCount = 0;
      for (const op of ops) {
        const key = String(op.updateOne.filter.seq);
        if (!stored.has(key)) {
          stored.add(key);
          upsertedCount++;
        }
      }
      return { upsertedCount };
    });
    stub(Phase2PartyGpsPoint, "countDocuments", async () => stored.size);
    stub(Phase2PartyGpsTracking, "updateOne", async () => ({ modifiedCount: 1 }));

    const req = {
      gpsAuth: { salespersonId: "68" },
      body: {
        trackingSessionId: "GPS-68-1",
        points: [
          { seq: 2, latitude: 16.853, longitude: 74.582, accuracy: 10, timestamp: "2026-12-04T05:00:20Z" },
          { seq: 2, latitude: 16.853, longitude: 74.582, accuracy: 10, timestamp: "2026-12-04T05:00:20Z" },
        ],
      },
    };
    const res = createMockRes();
    await gpsController.uploadPoints(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.insertedCount, 1);
    assert.equal(res.body.duplicateCount, 1);
    assert.equal(res.body.totalPointsCount, 2);
  });

  it("rejects duplicate stop and enforces server-side distance calculation", async () => {
    stub(Phase2PartyGpsTracking, "findOne", () => ({
      lean: async () => ({
        trackingSessionId: "GPS-68-STOPPED",
        salespersonId: "68",
        status: "COMPLETED",
      }),
    }));

    const dupStopRes = createMockRes();
    await gpsController.stopTracking(
      { gpsAuth: { salespersonId: "68" }, body: { trackingSessionId: "GPS-68-STOPPED" } },
      dupStopRes
    );
    assert.equal(dupStopRes.statusCode, 409);
    assert.equal(dupStopRes.body.code, "SESSION_ALREADY_STOPPED");
  });

  it("finalizes stopTracking with authoritative server KM even if body spoofs KM or salespersonId", async () => {
    const t0 = new Date(Date.now() - 120000);
    const t1 = new Date(Date.now() - 60000);
    let capturedFinalUpdate = null;

    stub(Phase2PartyGpsTracking, "findOne", () => ({
      lean: async () => ({
        trackingSessionId: "GPS-68-LIVE",
        visitId: "PV-68-1",
        salespersonId: "68",
        status: "ACTIVE",
        startTime: t0,
        lastAcceptedSeq: 1,
      }),
    }));
    stub(Phase2PartyGpsTracking, "findOneAndUpdate", (filter, update) => ({
      lean: async () => {
        if (!update.$set.status) {
          return {
            trackingSessionId: "GPS-68-LIVE",
            visitId: "PV-68-1",
            salespersonId: "68",
            status: "ACTIVE",
            startTime: t0,
            lastAcceptedSeq: 1,
            finalizingToken: update.$set.finalizingToken,
          };
        }
        capturedFinalUpdate = update.$set;
        return {
          trackingSessionId: "GPS-68-LIVE",
          visitId: "PV-68-1",
          salespersonId: "68",
          ...update.$set,
        };
      },
    }));
    stub(Phase2PartyGpsPoint, "bulkWrite", async () => ({ upsertedCount: 1 }));
    stub(Phase2PartyGpsPoint, "find", () => ({
      sort: () => ({
        lean: async () => [
          { seq: 1, latitude: 16.8524, longitude: 74.5815, accuracy: 8, speed: 0, timestamp: t0, isMocked: false },
          { seq: 2, latitude: 16.8524, longitude: 74.5864, accuracy: 8, speed: 8.5, timestamp: t1, isMocked: false },
        ],
      }),
    }));

    const res = createMockRes();
    await gpsController.stopTracking(
      {
        gpsAuth: { salespersonId: "68" },
        body: {
          trackingSessionId: "GPS-68-LIVE",
          salespersonId: "12",
          verifiedDistanceKm: 999.9,
          verificationStatus: "VERIFIED",
          finalPoints: [
            { seq: 2, latitude: 16.8524, longitude: 74.5864, accuracy: 8, speed: 8.5, timestamp: t1.toISOString() },
          ],
        },
      },
      res
    );

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data.salespersonId, "68");
    assert.equal(capturedFinalUpdate.verificationStatus, "VERIFIED");
    assert.ok(capturedFinalUpdate.verifiedDistanceKm > 0.4 && capturedFinalUpdate.verifiedDistanceKm < 0.6);
  });

  it("supports paginated Admin daily, party, and salesperson reports read-only", async () => {
    stub(Phase2PartyGpsTracking, "aggregate", async () => [
      {
        metadata: [{ total: 1 }],
        data: [{ trackingDate: "2026-12-04", salespersonId: "68", verifiedTotalKm: 4.2 }],
      },
    ]);
    stub(Phase2PartyGpsTracking, "countDocuments", async () => 1);
    stub(Phase2PartyGpsTracking, "find", () => ({
      sort: () => ({
        skip: () => ({
          limit: () => ({
            lean: async () => [{ trackingSessionId: "GPS-68-1", verifiedDistanceKm: 4.2 }],
          }),
        }),
      }),
    }));

    const dailyRes = createMockRes();
    await gpsController.getAdminDailyReport({ query: { date: "2026-12-04" } }, dailyRes);
    assert.equal(dailyRes.statusCode, 200);
    assert.equal(dailyRes.body.data[0].verifiedTotalKm, 4.2);

    const partyRes = createMockRes();
    await gpsController.getAdminPartyReport({ query: { visitType: "UNPLANNED" } }, partyRes);
    assert.equal(partyRes.statusCode, 200);
    assert.equal(partyRes.body.total, 1);

    const spRes = createMockRes();
    await gpsController.getAdminSalespersonReport({ query: {} }, spRes);
    assert.equal(spRes.statusCode, 200);
    assert.equal(spRes.body.total, 1);
  });
});

describe("5. Expense Audit (Audit-Only, No claimedKm Invented)", () => {
  it("produces all four required GPS audit statuses accurately", () => {
    assert.equal(buildDailyGpsAuditSummary([]).auditStatus, AUDIT_STATUS_NOT_RECORDED);

    const recorded = buildDailyGpsAuditSummary([
      {
        trackingSessionId: "GPS-1",
        visitId: "PV-1",
        visitType: "SCHEDULED",
        partyId: "2468",
        partyName: "Party A",
        status: "COMPLETED",
        verificationStatus: "VERIFIED",
        verifiedDistanceKm: 5.4,
        durationSeconds: 600,
      },
      // Duplicate session ID in input must not double-count
      {
        trackingSessionId: "GPS-1",
        visitId: "PV-1",
        visitType: "SCHEDULED",
        partyId: "2468",
        partyName: "Party A",
        status: "COMPLETED",
        verificationStatus: "VERIFIED",
        verifiedDistanceKm: 5.4,
        durationSeconds: 600,
      },
    ]);
    assert.equal(recorded.auditStatus, AUDIT_STATUS_RECORDED);
    assert.equal(recorded.verifiedTotalKm, 5.4);
    assert.equal("claimedKm" in recorded, false);

    const partial = buildDailyGpsAuditSummary([
      {
        trackingSessionId: "GPS-1",
        visitId: "PV-1",
        visitType: "SCHEDULED",
        status: "COMPLETED",
        verificationStatus: "VERIFIED",
        verifiedDistanceKm: 3.2,
      },
      {
        trackingSessionId: "GPS-2",
        visitId: "UV-2",
        visitType: "UNPLANNED",
        status: "INTERRUPTED",
        verificationStatus: "INCOMPLETE",
        verifiedDistanceKm: 0,
      },
    ]);
    assert.equal(partial.auditStatus, AUDIT_STATUS_PARTIAL);
    assert.equal(partial.verifiedTotalKm, 3.2);

    const incompleteOnly = buildDailyGpsAuditSummary([
      {
        trackingSessionId: "GPS-3",
        visitId: "PV-3",
        visitType: "SCHEDULED",
        status: "COMPLETED",
        verificationStatus: "SUSPICIOUS",
        verifiedDistanceKm: 0,
      },
    ]);
    assert.equal(incompleteOnly.auditStatus, AUDIT_STATUS_INCOMPLETE);
  });

  it("matches Expense IST dates to GPS sessions without modifying Expense records", async () => {
    stub(Expense, "find", () => ({
      sort: () => ({
        lean: async () => [
          {
            expenseId: "EXP-1",
            salesPersonId: "68",
            salesPersonName: "ASHWINI WALE",
            expenseDate: "2026-12-04T11:30:00.000Z", // 2026-12-04 IST
            categories: { Travel: { amount: 150 } },
            totalAmount: 150,
            status: "Approved",
            account_status: "Approved",
          },
          {
            expenseId: "EXP-2",
            salesPersonId: "68",
            salesPersonName: "ASHWINI WALE",
            expenseDate: "2026-12-03T10:00:00.000Z",
            categories: { Travel: { amount: 200 } },
            totalAmount: 200,
            status: "Pending Approval",
            account_status: "Hold",
          },
        ],
      }),
    }));

    stub(Phase2PartyGpsTracking, "find", () => ({
      sort: () => ({
        lean: async () => [
          {
            trackingSessionId: "GPS-68-1",
            visitId: "PV-68-1",
            visitType: "SCHEDULED",
            salespersonId: "68",
            partyId: "2468",
            partyName: "Ram lamkan",
            trackingDate: "2026-12-04",
            status: "COMPLETED",
            verificationStatus: "VERIFIED",
            verifiedDistanceKm: 12.5,
            durationSeconds: 1800,
            qualityFlags: [],
          },
        ],
      }),
    }));

    const audit = await getAdminExpenseGpsAudit({ salespersonId: "68" });
    assert.equal(audit.total, 2);
    assert.equal(audit.data[0].gpsAudit.auditStatus, AUDIT_STATUS_RECORDED);
    assert.equal(audit.data[0].gpsAudit.verifiedTotalKm, 12.5);
    assert.equal(audit.data[1].gpsAudit.auditStatus, AUDIT_STATUS_NOT_RECORDED);
  });

  it("handles multiple expenses on the same IST date safely and keeps total per claim day", async () => {
    stub(Expense, "find", () => ({
      sort: () => ({
        lean: async () => [
          {
            expenseId: "EXP-A",
            salesPersonId: "68",
            expenseDate: "2026-12-04T09:00:00.000Z",
            categories: { Travel: { amount: 120 } },
            totalAmount: 120,
            status: "Approved",
            account_status: "Approved",
          },
          {
            expenseId: "EXP-B",
            salesPersonId: "68",
            expenseDate: "2026-12-04T15:00:00.000Z",
            categories: { Travel: { amount: 80 } },
            totalAmount: 80,
            status: "Pending Approval",
            account_status: "Hold",
          },
        ],
      }),
    }));

    stub(Phase2PartyGpsTracking, "find", () => ({
      sort: () => ({
        lean: async () => [
          {
            trackingSessionId: "GPS-68-DAY",
            visitId: "PV-68-1",
            visitType: "SCHEDULED",
            salespersonId: "68",
            trackingDate: "2026-12-04",
            status: "COMPLETED",
            verificationStatus: "VERIFIED",
            verifiedDistanceKm: 9.4,
            durationSeconds: 1200,
          },
        ],
      }),
    }));

    const audit = await getAdminExpenseGpsAudit({ salespersonId: "68", date: "2026-12-04" });
    assert.equal(audit.total, 2);
    assert.equal(audit.data[0].gpsAudit.verifiedTotalKm, 9.4);
    assert.equal(audit.data[1].gpsAudit.verifiedTotalKm, 9.4);
    assert.equal(audit.data[0].gpsAudit.totalSessionsCount, 1);
  });
});

describe("6. Stage 1.2 Reliability, Recovery & Security Regressions", () => {
  it("H1: failed finalPoints upload keeps session ACTIVE, releases lock, and succeeds on retry without losing points", async () => {
    const t0 = new Date(Date.now() - 120000);
    const t1 = new Date(Date.now() - 60000);
    const sessionState = {
      trackingSessionId: "GPS-68-H1",
      visitId: "PV-68-1",
      salespersonId: "68",
      status: "ACTIVE",
      startTime: t0,
      lastAcceptedSeq: 1,
      finalizingAt: null,
      finalizingToken: "",
    };
    const storedPoints = [
      { seq: 1, latitude: 16.8524, longitude: 74.5815, accuracy: 8, speed: 0, timestamp: t0, isMocked: false },
    ];

    stub(Phase2PartyGpsTracking, "findOne", () => ({ lean: async () => ({ ...sessionState }) }));
    stub(Phase2PartyGpsTracking, "findOneAndUpdate", (_filter, update) => ({
      lean: async () => {
        if (!update.$set.status) {
          if (sessionState.status !== "ACTIVE" || sessionState.finalizingAt) return null;
          sessionState.finalizingAt = update.$set.finalizingAt;
          sessionState.finalizingToken = update.$set.finalizingToken;
          return { ...sessionState };
        }
        if (sessionState.status !== "ACTIVE") return null;
        Object.assign(sessionState, update.$set);
        return { ...sessionState };
      },
    }));
    stub(Phase2PartyGpsTracking, "updateOne", async (filter, update) => {
      if (sessionState.finalizingToken === filter.finalizingToken) {
        Object.assign(sessionState, update.$set);
      }
      return { modifiedCount: 1 };
    });

    let failOnce = true;
    stub(Phase2PartyGpsPoint, "bulkWrite", async (ops) => {
      if (failOnce) {
        failOnce = false;
        throw new Error("Simulated Atlas write timeout");
      }
      let upserted = 0;
      for (const op of ops) {
        if (op.updateOne.upsert && !storedPoints.some((p) => p.seq === op.updateOne.filter.seq)) {
          storedPoints.push(op.updateOne.update.$setOnInsert);
          upserted++;
        }
      }
      return { upsertedCount: upserted };
    });
    stub(Phase2PartyGpsPoint, "find", () => ({ sort: () => ({ lean: async () => [...storedPoints] }) }));

    // Attempt 1: fails on bulkWrite
    const failRes = createMockRes();
    await gpsController.stopTracking(
      {
        gpsAuth: { salespersonId: "68" },
        body: {
          trackingSessionId: "GPS-68-H1",
          finalPoints: [{ seq: 2, latitude: 16.8524, longitude: 74.5864, accuracy: 8, speed: 8.5, timestamp: t1 }],
        },
      },
      failRes
    );
    assert.equal(failRes.statusCode, 500);
    assert.equal(sessionState.status, "ACTIVE");
    assert.equal(sessionState.finalizingAt, null);

    // Attempt 2 (retry): ingests seq 2 cleanly and finalizes COMPLETED
    const retryRes = createMockRes();
    await gpsController.stopTracking(
      {
        gpsAuth: { salespersonId: "68" },
        body: {
          trackingSessionId: "GPS-68-H1",
          finalPoints: [{ seq: 2, latitude: 16.8524, longitude: 74.5864, accuracy: 8, speed: 8.5, timestamp: t1 }],
        },
      },
      retryRes
    );
    assert.equal(retryRes.statusCode, 200);
    assert.equal(sessionState.status, "COMPLETED");
    assert.equal(sessionState.verificationStatus, "VERIFIED");
    assert.ok(sessionState.verifiedDistanceKm > 0.4);
  });

  it("H1: failed distance lookup keeps session ACTIVE, clears lock, and rejects concurrent stop while locked", async () => {
    const t0 = new Date(Date.now() - 60000);
    const sessionState = {
      trackingSessionId: "GPS-68-LOCK",
      salespersonId: "68",
      status: "ACTIVE",
      startTime: t0,
      finalizingAt: null,
      finalizingToken: "",
    };

    stub(Phase2PartyGpsTracking, "findOne", () => ({ lean: async () => ({ ...sessionState }) }));
    stub(Phase2PartyGpsTracking, "findOneAndUpdate", (filter, update) => ({
      lean: async () => {
        if (!update.$set.status) {
          const staleCutoff = filter?.$or?.[2]?.finalizingAt?.$lt;
          const isStale =
            sessionState.finalizingAt &&
            staleCutoff &&
            new Date(sessionState.finalizingAt) < new Date(staleCutoff);
          if (sessionState.finalizingAt && !isStale) return null;
          sessionState.finalizingAt = update.$set.finalizingAt;
          sessionState.finalizingToken = update.$set.finalizingToken;
          return { ...sessionState };
        }
        if (filter.finalizingToken !== sessionState.finalizingToken) return null;
        Object.assign(sessionState, update.$set);
        return { ...sessionState };
      },
    }));
    stub(Phase2PartyGpsTracking, "updateOne", async (filter, update) => {
      if (sessionState.finalizingToken === filter.finalizingToken) {
        Object.assign(sessionState, update.$set);
      }
      return { modifiedCount: 1 };
    });
    stub(Phase2PartyGpsPoint, "find", () => ({
      sort: () => ({
        lean: async () => {
          throw new Error("Simulated distance query failure");
        },
      }),
    }));

    const errRes = createMockRes();
    await gpsController.stopTracking(
      { gpsAuth: { salespersonId: "68" }, body: { trackingSessionId: "GPS-68-LOCK" } },
      errRes
    );
    assert.equal(errRes.statusCode, 500);
    assert.equal(sessionState.status, "ACTIVE");
    assert.equal(sessionState.finalizingAt, null);

    // Concurrent stop while fresh lock exists returns 409 SESSION_FINALIZATION_IN_PROGRESS
    sessionState.finalizingAt = new Date();
    sessionState.finalizingToken = "other-req";
    const lockRes = createMockRes();
    await gpsController.stopTracking(
      { gpsAuth: { salespersonId: "68" }, body: { trackingSessionId: "GPS-68-LOCK" } },
      lockRes
    );
    assert.equal(lockRes.statusCode, 409);
    assert.equal(lockRes.body.code, "SESSION_FINALIZATION_IN_PROGRESS");

    // Stale lock (>30s old) allows safe recovery
    sessionState.finalizingAt = new Date(Date.now() - 60000);
    stub(Phase2PartyGpsPoint, "find", () => ({
      sort: () => ({
        lean: async () => [
          { seq: 1, latitude: 16.8524, longitude: 74.5815, accuracy: 8, timestamp: t0, isMocked: false },
          { seq: 2, latitude: 16.8524, longitude: 74.5864, accuracy: 8, timestamp: new Date(), isMocked: false },
        ],
      }),
    }));
    stub(Phase2PartyGpsPoint, "bulkWrite", async () => ({ modifiedCount: 2 }));

    const staleRes = createMockRes();
    await gpsController.stopTracking(
      { gpsAuth: { salespersonId: "68" }, body: { trackingSessionId: "GPS-68-LOCK" } },
      staleRes
    );
    assert.equal(staleRes.statusCode, 200);
    assert.equal(staleRes.body.data.status, "COMPLETED");
  });

  it("M2: recovers stale ACTIVE session as INTERRUPTED + INCOMPLETE using last valid point time and unblocks new session", async () => {
    const dayOldStart = new Date("2026-12-02T05:00:00.000Z");
    const lastValidTs = new Date("2026-12-02T05:12:00.000Z");
    const sessionState = {
      trackingSessionId: "GPS-68-STALE",
      visitId: "PV-68-OLD",
      salespersonId: "68",
      status: "ACTIVE",
      startTime: dayOldStart,
      lastPointAt: lastValidTs,
      lastAcceptedSeq: 2,
      finalizingAt: null,
      finalizingToken: "",
    };

    stub(Phase2PartyGpsTracking, "findOne", (filter) => ({
      lean: async () =>
        sessionState.status === "ACTIVE" &&
        (!filter.salespersonId || filter.salespersonId === sessionState.salespersonId)
          ? { ...sessionState }
          : null,
    }));
    stub(Phase2PartyGpsTracking, "findOneAndUpdate", (_f, update) => ({
      lean: async () => {
        if (!update.$set.status) {
          sessionState.finalizingAt = update.$set.finalizingAt;
          sessionState.finalizingToken = update.$set.finalizingToken;
          return { ...sessionState };
        }
        Object.assign(sessionState, update.$set);
        return { ...sessionState };
      },
    }));
    stub(Phase2PartyGpsPoint, "find", () => ({
      sort: () => ({
        lean: async () => [
          { seq: 1, latitude: 16.8524, longitude: 74.5815, accuracy: 8, timestamp: dayOldStart, isMocked: false },
          { seq: 2, latitude: 16.8524, longitude: 74.5864, accuracy: 8, timestamp: lastValidTs, isMocked: false },
        ],
      }),
    }));
    stub(Phase2PartyGpsPoint, "bulkWrite", async () => ({ modifiedCount: 2 }));

    const recRes = createMockRes();
    await gpsController.interruptSession(
      { gpsAuth: { salespersonId: "68" }, body: {} },
      recRes
    );
    assert.equal(recRes.statusCode, 200);
    assert.equal(recRes.body.data.status, "INTERRUPTED");
    assert.equal(recRes.body.data.verificationStatus, "INCOMPLETE");
    assert.equal(new Date(recRes.body.data.stopTime).toISOString(), lastValidTs.toISOString());
    assert.equal(recRes.body.data.durationSeconds, 720);
    assert.ok(recRes.body.data.qualityFlags.includes("INTERRUPTED_SESSION"));

    // Subsequent startTracking for another visit now succeeds cleanly
    stub(Visit, "findOne", () => ({
      lean: async () => ({
        visitId: "PV-68-NEW",
        salesPersonId: "68",
        partyId: "506",
        partyName: "JAYKISHAN HARDWARE",
        visitType: "Planned",
        status: "Scheduled",
      }),
    }));
    stub(Phase2PartyGpsTracking, "create", async (doc) => doc);

    const newStartRes = createMockRes();
    await gpsController.startTracking(
      {
        gpsAuth: { salespersonId: "68", employeeCode: "EMP-72", salespersonName: "ASHWINI" },
        body: { visitId: "PV-68-NEW" },
      },
      newStartRes
    );
    assert.equal(newStartRes.statusCode, 201);
    assert.equal(newStartRes.body.data.status, "ACTIVE");

    // Cross-employee interrupt attempt is denied
    sessionState.status = "ACTIVE";
    stub(Phase2PartyGpsTracking, "findOne", () => ({
      lean: async () => ({ ...sessionState }),
    }));
    const otherRes = createMockRes();
    await gpsController.interruptSession(
      { gpsAuth: { salespersonId: "12" }, body: { trackingSessionId: "GPS-68-STALE" } },
      otherRes
    );
    assert.equal(otherRes.statusCode, 403);
  });

  it("M3: rejects invalid (0,0) startPoint before create and rolls back session if startPoint insert fails", async () => {
    stub(Visit, "findOne", () => ({
      lean: async () => ({
        visitId: "PV-68-M3",
        salesPersonId: "68",
        partyId: "2468",
        visitType: "Planned",
        status: "Scheduled",
      }),
    }));
    stub(Phase2PartyGpsTracking, "findOne", () => ({ lean: async () => null }));

    let createdCalled = false;
    stub(Phase2PartyGpsTracking, "create", async (doc) => {
      createdCalled = true;
      return doc;
    });

    const badCoordRes = createMockRes();
    await gpsController.startTracking(
      {
        gpsAuth: { salespersonId: "68", employeeCode: "EMP-72", salespersonName: "ASHWINI" },
        body: {
          visitId: "PV-68-M3",
          startPoint: { latitude: 0, longitude: 0, accuracy: 10 },
        },
      },
      badCoordRes
    );
    assert.equal(badCoordRes.statusCode, 400);
    assert.equal(badCoordRes.body.code, "INVALID_START_POINT");
    assert.equal(createdCalled, false);

    // Simulated initial point DB failure triggers rollback deleteOne
    let deletedSessionId = null;
    stub(Phase2PartyGpsPoint, "bulkWrite", async () => {
      throw new Error("Simulated point write error");
    });
    stub(Phase2PartyGpsTracking, "deleteOne", async (filter) => {
      deletedSessionId = filter.trackingSessionId;
      return { deletedCount: 1 };
    });

    const failStartRes = createMockRes();
    await gpsController.startTracking(
      {
        gpsAuth: { salespersonId: "68", employeeCode: "EMP-72", salespersonName: "ASHWINI" },
        body: {
          visitId: "PV-68-M3",
          startPoint: { latitude: 16.8524, longitude: 74.5815, accuracy: 8 },
        },
      },
      failStartRes
    );
    assert.equal(failStartRes.statusCode, 500);
    assert.ok(deletedSessionId && deletedSessionId.startsWith("GPS-68-"));
  });

  it("enforces cross-employee denials, unsynced/cancelled visit rejections, scoping, and multi-session visit totals", async () => {
    // 1. Unsynced visit -> 404 VISIT_NOT_FOUND
    stub(Visit, "findOne", () => ({ lean: async () => null }));
    const missingVisitRes = createMockRes();
    await gpsController.startTracking(
      { gpsAuth: { salespersonId: "68", employeeCode: "EMP-72", salespersonName: "ASHWINI" }, body: { visitId: "ERP-999" } },
      missingVisitRes
    );
    assert.equal(missingVisitRes.statusCode, 404);
    assert.equal(missingVisitRes.body.code, "VISIT_NOT_FOUND");

    // 2. Cancelled visit -> 400 VISIT_CANCELLED
    stub(Visit, "findOne", () => ({
      lean: async () => ({ visitId: "PV-68-C", salesPersonId: "68", status: "Cancelled" }),
    }));
    const cancelledRes = createMockRes();
    await gpsController.startTracking(
      { gpsAuth: { salespersonId: "68", employeeCode: "EMP-72", salespersonName: "ASHWINI" }, body: { visitId: "PV-68-C" } },
      cancelledRes
    );
    assert.equal(cancelledRes.statusCode, 400);
    assert.equal(cancelledRes.body.code, "VISIT_CANCELLED");

    // 3. Cross-employee uploadPoints & stopTracking -> 403 SESSION_OWNERSHIP_DENIED
    stub(Phase2PartyGpsTracking, "findOne", () => ({
      lean: async () => ({ trackingSessionId: "GPS-12-1", salespersonId: "12", status: "ACTIVE" }),
    }));
    const xUploadRes = createMockRes();
    await gpsController.uploadPoints(
      {
        gpsAuth: { salespersonId: "68" },
        body: { trackingSessionId: "GPS-12-1", points: [{ seq: 2, latitude: 16.85, longitude: 74.58, accuracy: 10 }] },
      },
      xUploadRes
    );
    assert.equal(xUploadRes.statusCode, 403);
    assert.equal(xUploadRes.body.code, "SESSION_OWNERSHIP_DENIED");

    const xStopRes = createMockRes();
    await gpsController.stopTracking(
      { gpsAuth: { salespersonId: "68" }, body: { trackingSessionId: "GPS-12-1" } },
      xStopRes
    );
    assert.equal(xStopRes.statusCode, 403);
    assert.equal(xStopRes.body.code, "SESSION_OWNERSHIP_DENIED");

    // 4. Cross-employee getVisitTracking -> 403 VISIT_OWNERSHIP_DENIED
    stub(Visit, "findOne", () => ({
      lean: async () => ({ visitId: "PV-12-1", salesPersonId: "12", status: "Scheduled" }),
    }));
    const xVisitRes = createMockRes();
    await gpsController.getVisitTracking(
      { gpsAuth: { salespersonId: "68" }, params: { visitId: "PV-12-1" } },
      xVisitRes
    );
    assert.equal(xVisitRes.statusCode, 403);
    assert.equal(xVisitRes.body.code, "VISIT_OWNERSHIP_DENIED");

    // 5. Multiple sessions on same visit sum ONLY COMPLETED + VERIFIED
    stub(Visit, "findOne", () => ({
      lean: async () => ({ visitId: "PV-68-MULTI", salesPersonId: "68", status: "Scheduled" }),
    }));
    stub(Phase2PartyGpsTracking, "find", () => ({
      sort: () => ({
        lean: async () => [
          { trackingSessionId: "S1", status: "COMPLETED", verificationStatus: "VERIFIED", verifiedDistanceKm: 2.35 },
          { trackingSessionId: "S2", status: "COMPLETED", verificationStatus: "VERIFIED", verifiedDistanceKm: 1.15 },
          { trackingSessionId: "S3", status: "INTERRUPTED", verificationStatus: "INCOMPLETE", verifiedDistanceKm: 0.8 },
        ],
      }),
    }));
    const multiVisitRes = createMockRes();
    await gpsController.getVisitTracking(
      { gpsAuth: { salespersonId: "68" }, params: { visitId: "PV-68-MULTI" } },
      multiVisitRes
    );
    assert.equal(multiVisitRes.statusCode, 200);
    assert.equal(multiVisitRes.body.totalVerifiedKm, 3.5);

    // 6. getActiveSession & getSalespersonHistory scope query strictly by gpsAuth.salespersonId
    let activeQuery = null;
    stub(Phase2PartyGpsTracking, "findOne", (q) => {
      activeQuery = q;
      return { lean: async () => null };
    });
    const activeRes = createMockRes();
    await gpsController.getActiveSession(
      { gpsAuth: { salespersonId: "68" }, query: { salespersonId: "12" } },
      activeRes
    );
    assert.equal(activeRes.statusCode, 200);
    assert.equal(activeQuery.salespersonId, "68");

    let histQuery = null;
    stub(Phase2PartyGpsTracking, "countDocuments", async (q) => {
      histQuery = q;
      return 0;
    });
    stub(Phase2PartyGpsTracking, "find", () => ({
      sort: () => ({ skip: () => ({ limit: () => ({ lean: async () => [] }) }) }),
    }));
    const histRes = createMockRes();
    await gpsController.getSalespersonHistory(
      { gpsAuth: { salespersonId: "68" }, query: { salespersonId: "12", date: "2026-12-04" } },
      histRes
    );
    assert.equal(histRes.statusCode, 200);
    assert.equal(histQuery.salespersonId, "68");

    // 7. Admin middleware rejects missing header (401), inactive admin (403), and non-admin (403)
    const adminMw = createRequireAdminGpsReadOnly({
      findUserById: async (id) =>
        id === "2"
          ? { userId: "2", isAdmin: true, isActive: false }
          : { userId: "68", isAdmin: false, isActive: true },
    });
    const r401 = createMockRes();
    await adminMw({ headers: {} }, r401, () => {});
    assert.equal(r401.statusCode, 401);

    const rInactive = createMockRes();
    await adminMw({ headers: { "x-staff-id": "2" } }, rInactive, () => {});
    assert.equal(rInactive.statusCode, 403);
  });
});
