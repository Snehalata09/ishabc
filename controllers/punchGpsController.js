const crypto = require("crypto");
const User = require("../models/User");
const Visit = require("../models/Visit");
const Phase2PunchGpsSession = require("../models/Phase2PunchGpsSession");
const Phase2PunchGpsPoint = require("../models/Phase2PunchGpsPoint");
const {
  evaluateSalespersonGpsEligibility,
} = require("../services/gpsEligibilityService");
const {
  calculateSessionDistance,
  formatIstDate,
  isValidCoordinate,
} = require("../services/gpsDistanceService");

const MAX_POINTS_PER_BATCH = 100;
const FINALIZING_LOCK_TTL_MS = 30000;

function normalizeIncomingPoint(raw, fallbackSeq = null) {
  if (!raw || typeof raw !== "object") {
    return { error: "Point must be an object" };
  }

  const seq = Number(raw.seq !== undefined ? raw.seq : fallbackSeq);
  if (!Number.isInteger(seq) || seq < 1) {
    return { error: "Point seq must be a positive integer" };
  }

  const latitude = Number(raw.latitude);
  const longitude = Number(raw.longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return { error: `Invalid latitude/longitude at seq ${seq}` };
  }

  const accuracy =
    raw.accuracy !== undefined && raw.accuracy !== null
      ? Number(raw.accuracy)
      : 0;
  if (!Number.isFinite(accuracy) || accuracy < 0) {
    return { error: `Invalid accuracy at seq ${seq}` };
  }

  const speed =
    raw.speed !== undefined &&
    raw.speed !== null &&
    Number.isFinite(Number(raw.speed))
      ? Number(raw.speed)
      : null;

  const timestamp = raw.timestamp ? new Date(raw.timestamp) : new Date();
  if (Number.isNaN(timestamp.getTime())) {
    return { error: `Invalid timestamp at seq ${seq}` };
  }

  return {
    point: {
      seq,
      latitude,
      longitude,
      accuracy,
      speed,
      timestamp,
      isMocked: raw.isMocked === true,
    },
  };
}

async function upsertPunchPoints(session, rawPoints) {
  if (!Array.isArray(rawPoints) || rawPoints.length === 0) {
    return {
      insertedCount: 0,
      duplicateCount: 0,
      highestSeq: session.lastAcceptedSeq || 0,
      maxPointAt: session.lastPointAt || null,
    };
  }

  const normalized = [];
  for (const item of rawPoints) {
    const res = normalizeIncomingPoint(item);
    if (res.error) {
      const err = new Error(res.error);
      err.statusCode = 400;
      throw err;
    }
    normalized.push(res.point);
  }

  const ops = normalized.map((p) => ({
    updateOne: {
      filter: { sessionId: session.sessionId, seq: p.seq },
      update: {
        $setOnInsert: {
          sessionId: session.sessionId,
          salespersonId: session.salespersonId,
          seq: p.seq,
          latitude: p.latitude,
          longitude: p.longitude,
          accuracy: p.accuracy,
          speed: p.speed,
          timestamp: p.timestamp,
          isMocked: p.isMocked,
          accepted: null,
          rejectionReason: "",
          segmentDistanceKm: 0,
        },
      },
      upsert: true,
    },
  }));

  const bulkResult = await Phase2PunchGpsPoint.bulkWrite(ops, { ordered: false });
  const insertedCount = Number(bulkResult.upsertedCount || 0);
  const duplicateCount = normalized.length - insertedCount;

  const highestSeq = normalized.reduce(
    (max, p) => (p.seq > max ? p.seq : max),
    session.lastAcceptedSeq || 0
  );
  const maxPointAt = normalized.reduce((latest, p) => {
    if (!latest || p.timestamp > latest) return p.timestamp;
    return latest;
  }, session.lastPointAt ? new Date(session.lastPointAt) : null);

  return {
    insertedCount,
    duplicateCount,
    highestSeq,
    maxPointAt,
  };
}

function parsePagination(query = {}) {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 25));
  return { page, limit, skip: (page - 1) * limit };
}

/**
 * POST /api/punch-gps/punch-in
 * Starts one continuous employee-level GPS tracking session initiated from Visit Tracker.
 */
exports.punchIn = async (req, res) => {
  try {
    const { salespersonId, employeeCode, salespersonName } = req.gpsAuth;
    const todayIst = formatIstDate(new Date());

    const existingActive = await Phase2PunchGpsSession.findOne({
      salespersonId,
      status: "ACTIVE",
    }).lean();

    if (existingActive) {
      if (!existingActive.trackingDate || existingActive.trackingDate >= todayIst) {
        return res.status(409).json({
          success: false,
          code: "ACTIVE_SESSION_EXISTS",
          message: "An active Punch In GPS session already exists for this salesperson",
          activeSession: existingActive,
        });
      }
      // Close stale unclosed prior-day ACTIVE session as INTERRUPTED so a fresh day can Punch In
      await finalizePunchSession({
        salespersonId,
        sessionId: existingActive.sessionId,
        targetStatus: "INTERRUPTED",
        finalPoints: [],
      });
    }

    const visitId = String(req.body?.visitId || req.body?.initiatedVisitId || "").trim();
    let initiatedVisitType = String(req.body?.visitType || "").trim().toUpperCase();
    if (initiatedVisitType !== "SCHEDULED" && initiatedVisitType !== "UNPLANNED") {
      initiatedVisitType = "";
    }
    let initiatedPartyId = String(req.body?.partyId || "").trim();
    let initiatedPartyName = String(req.body?.partyName || "").trim();

    // If the visit exists in MongoDB, enforce ownership & status (never calls Phase 1 PHP API)
    if (visitId) {
      const visit = await Visit.findOne({
        $or: [{ visitId }, { erpId: visitId }],
        isDeleted: false,
      }).lean();

      if (visit) {
        if (String(visit.salesPersonId || "").trim() !== salespersonId) {
          return res.status(403).json({
            success: false,
            code: "VISIT_OWNERSHIP_DENIED",
            message: "Forbidden: Visit does not belong to the authenticated salesperson",
          });
        }
        if (String(visit.status || "").trim() === "Cancelled") {
          return res.status(400).json({
            success: false,
            code: "VISIT_CANCELLED",
            message: "Cannot Punch In on a cancelled visit",
          });
        }
        if (!initiatedVisitType) {
          const isUnp =
            visit.isUnplanned === true ||
            visit.is_unplanned === "1" ||
            String(visit.visitType || "").toLowerCase().includes("unplanned") ||
            String(visit.visitId || "").startsWith("UV-");
          initiatedVisitType = isUnp ? "UNPLANNED" : "SCHEDULED";
        }
        if (!initiatedPartyId) initiatedPartyId = String(visit.partyId || "").trim();
        if (!initiatedPartyName) initiatedPartyName = String(visit.partyName || "").trim();
      }
    }

    let parsedStartPoint = null;
    let startSnapshot = null;
    if (req.body?.startPoint !== undefined && req.body?.startPoint !== null) {
      const spRes = normalizeIncomingPoint(req.body.startPoint, 1);
      if (spRes.error) {
        return res.status(400).json({
          success: false,
          code: "INVALID_START_POINT",
          message: spRes.error,
        });
      }
      parsedStartPoint = spRes.point;
      if (!isValidCoordinate(parsedStartPoint.latitude, parsedStartPoint.longitude)) {
        return res.status(400).json({
          success: false,
          code: "INVALID_START_POINT",
          message: "Initial startPoint coordinates are invalid or (0, 0)",
        });
      }
      startSnapshot = {
        lat: parsedStartPoint.latitude,
        lng: parsedStartPoint.longitude,
        accuracy: parsedStartPoint.accuracy,
        timestamp: parsedStartPoint.timestamp,
      };
    }

    const now = new Date();
    const rand = crypto.randomInt(1000, 9999);
    const sessionId = `PGPS-${salespersonId}-${now.getTime()}-${rand}`;

    let created;
    try {
      created = await Phase2PunchGpsSession.create({
        sessionId,
        salespersonId,
        employeeCode,
        salespersonName,
        trackingDate: formatIstDate(now),
        initiatedVisitId: visitId,
        initiatedVisitType,
        initiatedPartyId,
        initiatedPartyName,
        status: "ACTIVE",
        punchInTime: now,
        startPoint: startSnapshot,
        totalPointsCount: parsedStartPoint ? 1 : 0,
        lastAcceptedSeq: parsedStartPoint ? parsedStartPoint.seq : 0,
        lastPointAt: parsedStartPoint ? parsedStartPoint.timestamp : null,
        verificationStatus: "PENDING",
      });
    } catch (err) {
      if (err && err.code === 11000) {
        const winningActive = await Phase2PunchGpsSession.findOne({
          salespersonId,
          status: "ACTIVE",
        }).lean();
        return res.status(409).json({
          success: false,
          code: "ACTIVE_SESSION_EXISTS",
          message: "An active Punch In GPS session already exists for this salesperson",
          activeSession: winningActive || null,
        });
      }
      throw err;
    }

    if (parsedStartPoint) {
      try {
        await upsertPunchPoints(created, [parsedStartPoint]);
      } catch (ptErr) {
        try {
          await Phase2PunchGpsSession.deleteOne({
            sessionId: created.sessionId,
            salespersonId,
            status: "ACTIVE",
          });
        } catch (_) {}
        throw ptErr;
      }
    }

    return res.status(201).json({
      success: true,
      message: "Punch In GPS tracking started",
      data: created,
    });
  } catch (error) {
    console.error("❌ Error in Punch In GPS:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to Punch In GPS tracking",
      error: error.message,
    });
  }
};

/**
 * POST /api/punch-gps/points
 * Idempotent batch point upload strictly scoped to caller's ACTIVE Punch GPS session.
 */
exports.uploadPoints = async (req, res) => {
  try {
    const { salespersonId } = req.gpsAuth;
    const sessionId = String(req.body?.sessionId || "").trim();
    const points = req.body?.points;

    if (!sessionId) {
      return res.status(400).json({
        success: false,
        code: "SESSION_ID_REQUIRED",
        message: "sessionId is required",
      });
    }

    if (!Array.isArray(points) || points.length === 0) {
      return res.status(400).json({
        success: false,
        code: "POINTS_REQUIRED",
        message: "points must be a non-empty array",
      });
    }

    if (points.length > MAX_POINTS_PER_BATCH) {
      return res.status(400).json({
        success: false,
        code: "BATCH_TOO_LARGE",
        message: `At most ${MAX_POINTS_PER_BATCH} points may be uploaded per batch`,
      });
    }

    const session = await Phase2PunchGpsSession.findOne({ sessionId }).lean();
    if (!session) {
      return res.status(404).json({
        success: false,
        code: "SESSION_NOT_FOUND",
        message: "Punch GPS session not found",
      });
    }

    if (session.salespersonId !== salespersonId) {
      return res.status(403).json({
        success: false,
        code: "SESSION_OWNERSHIP_DENIED",
        message: "Forbidden: Session belongs to another salesperson",
      });
    }

    if (session.status !== "ACTIVE") {
      return res.status(409).json({
        success: false,
        code: "SESSION_NOT_ACTIVE",
        message: `Cannot upload points to a ${session.status} session`,
      });
    }

    const stats = await upsertPunchPoints(session, points);
    const totalPointsCount = await Phase2PunchGpsPoint.countDocuments({ sessionId });

    await Phase2PunchGpsSession.updateOne(
      { sessionId, salespersonId, status: "ACTIVE" },
      {
        $set: {
          lastAcceptedSeq: stats.highestSeq,
          lastPointAt: stats.maxPointAt,
          totalPointsCount,
        },
      }
    );

    return res.status(200).json({
      success: true,
      sessionId,
      insertedCount: stats.insertedCount,
      duplicateCount: stats.duplicateCount,
      highestSeq: stats.highestSeq,
      totalPointsCount,
    });
  } catch (error) {
    if (error.statusCode === 400) {
      return res.status(400).json({
        success: false,
        code: "INVALID_POINT_PAYLOAD",
        message: error.message,
      });
    }
    console.error("❌ Error uploading Punch GPS points:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to upload Punch GPS points",
      error: error.message,
    });
  }
};

async function finalizePunchSession({
  salespersonId,
  sessionId,
  targetStatus,
  finalPoints,
  preserveNullPunchOut = false,
  extraQualityFlags = [],
}) {
  if (finalPoints !== undefined) {
    if (!Array.isArray(finalPoints)) {
      return {
        statusCode: 400,
        body: {
          success: false,
          code: "INVALID_FINAL_POINTS",
          message: "finalPoints must be an array",
        },
      };
    }
    if (finalPoints.length > MAX_POINTS_PER_BATCH) {
      return {
        statusCode: 400,
        body: {
          success: false,
          code: "BATCH_TOO_LARGE",
          message: `At most ${MAX_POINTS_PER_BATCH} finalPoints may be uploaded`,
        },
      };
    }
    for (const item of finalPoints) {
      const chk = normalizeIncomingPoint(item);
      if (chk.error) {
        return {
          statusCode: 400,
          body: {
            success: false,
            code: "INVALID_POINT_PAYLOAD",
            message: chk.error,
          },
        };
      }
    }
  }

  let existing;
  if (sessionId) {
    existing = await Phase2PunchGpsSession.findOne({ sessionId }).lean();
  } else {
    existing = await Phase2PunchGpsSession.findOne({
      salespersonId,
      status: "ACTIVE",
    }).lean();
  }

  if (!existing) {
    return {
      statusCode: 404,
      body: {
        success: false,
        code: "SESSION_NOT_FOUND",
        message: "Punch GPS session not found",
      },
    };
  }

  if (existing.salespersonId !== salespersonId) {
    return {
      statusCode: 403,
      body: {
        success: false,
        code: "SESSION_OWNERSHIP_DENIED",
        message: "Forbidden: Session belongs to another salesperson",
      },
    };
  }

  if (existing.status !== "ACTIVE") {
    return {
      statusCode: 409,
      body: {
        success: false,
        code: "SESSION_ALREADY_STOPPED",
        message: `Punch GPS session is already ${existing.status}`,
      },
    };
  }

  const resolvedSessionId = existing.sessionId;
  const now = new Date();
  const staleCutoff = new Date(now.getTime() - FINALIZING_LOCK_TTL_MS);
  const lockToken = crypto.randomBytes(8).toString("hex");

  const claimed = await Phase2PunchGpsSession.findOneAndUpdate(
    {
      sessionId: resolvedSessionId,
      salespersonId,
      status: "ACTIVE",
      $or: [
        { finalizingAt: null },
        { finalizingAt: { $exists: false } },
        { finalizingAt: { $lt: staleCutoff } },
      ],
    },
    { $set: { finalizingAt: now, finalizingToken: lockToken } },
    { new: true }
  ).lean();

  if (!claimed) {
    const latest = await Phase2PunchGpsSession.findOne({
      sessionId: resolvedSessionId,
    }).lean();
    if (latest && latest.status !== "ACTIVE") {
      return {
        statusCode: 409,
        body: {
          success: false,
          code: "SESSION_ALREADY_STOPPED",
          message: `Punch GPS session is already ${latest.status}`,
        },
      };
    }
    return {
      statusCode: 409,
      body: {
        success: false,
        code: "SESSION_FINALIZATION_IN_PROGRESS",
        message: "Punch Out or recovery is already in progress for this session",
      },
    };
  }

  try {
    if (Array.isArray(finalPoints) && finalPoints.length > 0) {
      await upsertPunchPoints(claimed, finalPoints);
    }

    const allPoints = await Phase2PunchGpsPoint.find({
      sessionId: resolvedSessionId,
    })
      .sort({ seq: 1 })
      .lean();

    const calc = calculateSessionDistance(allPoints, { status: targetStatus });

    if (calc.pointOutcomes.length > 0) {
      const pointUpdates = calc.pointOutcomes.map((o) => ({
        updateOne: {
          filter: { sessionId: resolvedSessionId, seq: o.seq },
          update: {
            $set: {
              accepted: o.accepted,
              rejectionReason: o.rejectionReason,
              segmentDistanceKm: o.segmentDistanceKm,
            },
          },
        },
      }));
      await Phase2PunchGpsPoint.bulkWrite(pointUpdates, { ordered: false });
    }

    const validSnapshots = allPoints.filter(
      (p) =>
        p.isMocked !== true &&
        isValidCoordinate(Number(p.latitude), Number(p.longitude))
    );
    const firstValid = validSnapshots[0] || null;
    const lastValid = validSnapshots[validSnapshots.length - 1] || null;
    const highestSeq = allPoints.reduce(
      (m, p) => (p.seq > m ? p.seq : m),
      claimed.lastAcceptedSeq || 0
    );

    const punchInDate = new Date(claimed.punchInTime);
    let effectivePunchOutTime = now;
    let durationReferenceTime = now;
    if (targetStatus === "INTERRUPTED") {
      const candidateStop = lastValid
        ? new Date(lastValid.timestamp)
        : claimed.lastPointAt
          ? new Date(claimed.lastPointAt)
          : punchInDate;
      const clampedMs = Math.min(
        now.getTime(),
        Math.max(punchInDate.getTime(), candidateStop.getTime())
      );
      durationReferenceTime = new Date(clampedMs);
      effectivePunchOutTime = preserveNullPunchOut ? null : durationReferenceTime;
    }

    const durationSeconds = Math.max(
      0,
      Math.round((durationReferenceTime.getTime() - punchInDate.getTime()) / 1000)
    );

    const finalFlags = Array.from(
      new Set([
        ...calc.qualityFlags,
        ...(targetStatus === "INTERRUPTED" ? ["INTERRUPTED_SESSION"] : []),
        ...extraQualityFlags,
      ])
    );

    const finalVerificationStatus =
      targetStatus === "INTERRUPTED" && calc.verificationStatus === "VERIFIED"
        ? "INCOMPLETE"
        : calc.verificationStatus;

    const finalized = await Phase2PunchGpsSession.findOneAndUpdate(
      {
        sessionId: resolvedSessionId,
        salespersonId,
        status: "ACTIVE",
        finalizingToken: lockToken,
      },
      {
        $set: {
          status: targetStatus,
          punchOutTime: effectivePunchOutTime,
          durationSeconds,
          startPoint:
            claimed.startPoint ||
            (firstValid
              ? {
                  lat: firstValid.latitude,
                  lng: firstValid.longitude,
                  accuracy: firstValid.accuracy,
                  timestamp: firstValid.timestamp,
                }
              : null),
          endPoint: lastValid
            ? {
                lat: lastValid.latitude,
                lng: lastValid.longitude,
                accuracy: lastValid.accuracy,
                timestamp: lastValid.timestamp,
              }
            : null,
          verifiedDistanceKm: calc.verifiedDistanceKm,
          totalPointsCount: calc.totalPointsCount,
          acceptedPointsCount: calc.acceptedPointsCount,
          rejectedPointsCount: calc.rejectedPointsCount,
          lastAcceptedSeq: highestSeq,
          lastPointAt: lastValid ? lastValid.timestamp : claimed.lastPointAt,
          verificationStatus: finalVerificationStatus,
          qualityFlags: finalFlags,
          finalizingAt: null,
          finalizingToken: "",
        },
      },
      { new: true }
    ).lean();

    if (!finalized) {
      return {
        statusCode: 409,
        body: {
          success: false,
          code: "SESSION_ALREADY_STOPPED",
          message: "Punch GPS session was already finalized by another request",
        },
      };
    }

    return {
      statusCode: 200,
      body: {
        success: true,
        message:
          targetStatus === "INTERRUPTED"
            ? "Interrupted Punch GPS session recovered and closed"
            : "Punch Out completed and distance calculated",
        data: finalized,
      },
    };
  } catch (err) {
    try {
      await Phase2PunchGpsSession.updateOne(
        {
          sessionId: resolvedSessionId,
          salespersonId,
          status: "ACTIVE",
          finalizingToken: lockToken,
        },
        { $set: { finalizingAt: null, finalizingToken: "" } }
      );
    } catch (_) {}
    throw err;
  }
}

/**
 * POST /api/punch-gps/punch-out
 */
exports.punchOut = async (req, res) => {
  try {
    const { salespersonId } = req.gpsAuth;
    const rawId = req.body?.sessionId;
    const sessionId = rawId ? String(rawId).trim() : null;

    const result = await finalizePunchSession({
      salespersonId,
      sessionId,
      targetStatus: "COMPLETED",
      finalPoints: req.body?.finalPoints,
    });
    return res.status(result.statusCode).json(result.body);
  } catch (error) {
    console.error("❌ Error in Punch Out GPS:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to Punch Out GPS tracking",
      error: error.message,
    });
  }
};

/**
 * POST /api/punch-gps/interrupt
 */
exports.interruptSession = async (req, res) => {
  try {
    const { salespersonId } = req.gpsAuth;
    const rawId = req.body?.sessionId;
    const sessionId = rawId ? String(rawId).trim() : null;

    const result = await finalizePunchSession({
      salespersonId,
      sessionId,
      targetStatus: "INTERRUPTED",
      finalPoints: req.body?.finalPoints,
    });
    return res.status(result.statusCode).json(result.body);
  } catch (error) {
    console.error("❌ Error recovering interrupted Punch GPS session:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to recover interrupted Punch GPS session",
      error: error.message,
    });
  }
};

/**
 * Interrupts any ACTIVE Punch GPS session for a salesperson when another device
 * replaces their active login session. Preserves all synced GPS points and
 * verified kilometres without generating a fake Punch Out timestamp.
 */
exports.interruptActiveSessionOnDeviceChange = async (salespersonId) => {
  const cleanId = String(salespersonId || "").trim();
  if (!cleanId) return null;

  const active = await Phase2PunchGpsSession.findOne({
    salespersonId: cleanId,
    status: "ACTIVE",
  }).lean();

  if (!active) return null;

  const result = await finalizePunchSession({
    salespersonId: cleanId,
    sessionId: active.sessionId,
    targetStatus: "INTERRUPTED",
    preserveNullPunchOut: true,
    extraQualityFlags: ["DEVICE_REPLACED"],
  });

  return result?.body?.data || null;
};

/**
 * GET /api/punch-gps/active
 * Returns active session + today's summary for caller's UI state restoration.
 */
exports.getActiveSession = async (req, res) => {
  try {
    const { salespersonId } = req.gpsAuth;
    const todayIst = formatIstDate(new Date());

    const [active, todaySessions] = await Promise.all([
      Phase2PunchGpsSession.findOne({
        salespersonId,
        status: "ACTIVE",
        trackingDate: todayIst,
      }).lean(),
      Phase2PunchGpsSession.find({
        salespersonId,
        trackingDate: todayIst,
        status: { $in: ["COMPLETED", "INTERRUPTED"] },
      })
        .sort({ punchInTime: -1 })
        .lean(),
    ]);

    const verifiedTotalKm = Number(
      todaySessions
        .filter(
          (s) => s.status === "COMPLETED" && s.verificationStatus === "VERIFIED"
        )
        .reduce((sum, s) => sum + Number(s.verifiedDistanceKm || 0), 0)
        .toFixed(2)
    );

    return res.status(200).json({
      success: true,
      hasActiveSession: Boolean(active),
      data: active || null,
      todaySummary: {
        trackingDate: todayIst,
        verifiedTotalKm,
        completedCount: todaySessions.filter((s) => s.status === "COMPLETED").length,
        interruptedCount: todaySessions.filter((s) => s.status === "INTERRUPTED").length,
        latestSession: todaySessions[0] || null,
      },
    });
  } catch (error) {
    console.error("❌ Error fetching active Punch GPS session:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch active Punch GPS session",
      error: error.message,
    });
  }
};

/**
 * GET /api/punch-gps/history
 * Paginated Punch In / Punch Out GPS history scoped strictly to caller.
 */
exports.getHistory = async (req, res) => {
  try {
    const { salespersonId } = req.gpsAuth;
    const { page, limit, skip } = parsePagination(req.query);

    const filter = { salespersonId };
    if (req.query?.date && String(req.query.date).trim()) {
      filter.trackingDate = String(req.query.date).trim();
    } else if (req.query?.fromDate || req.query?.toDate) {
      filter.trackingDate = {};
      if (req.query.fromDate) filter.trackingDate.$gte = String(req.query.fromDate).trim();
      if (req.query.toDate) filter.trackingDate.$lte = String(req.query.toDate).trim();
    }

    const [total, data] = await Promise.all([
      Phase2PunchGpsSession.countDocuments(filter),
      Phase2PunchGpsSession.find(filter)
        .sort({ punchInTime: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
    ]);

    return res.status(200).json({
      success: true,
      page,
      limit,
      total,
      data,
    });
  } catch (error) {
    console.error("❌ Error fetching Punch GPS history:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch Punch GPS history",
      error: error.message,
    });
  }
};

/**
 * GET /api/punch-gps/admin/report
 * Read-only Admin view of employee-level Punch GPS sessions.
 */
exports.getAdminReport = async (req, res) => {
  try {
    const { page, limit, skip } = parsePagination(req.query);
    const filter = {};
    if (req.query?.date && String(req.query.date).trim()) {
      filter.trackingDate = String(req.query.date).trim();
    } else if (req.query?.fromDate || req.query?.toDate) {
      filter.trackingDate = {};
      if (req.query.fromDate) filter.trackingDate.$gte = String(req.query.fromDate).trim();
      if (req.query.toDate) filter.trackingDate.$lte = String(req.query.toDate).trim();
    }
    if (req.query?.salespersonId && String(req.query.salespersonId).trim()) {
      filter.salespersonId = String(req.query.salespersonId).trim();
    }
    if (req.query?.verificationStatus && String(req.query.verificationStatus).trim()) {
      const vs = String(req.query.verificationStatus).trim().toUpperCase();
      if (["PENDING", "VERIFIED", "INCOMPLETE", "SUSPICIOUS"].includes(vs)) {
        filter.verificationStatus = vs;
      }
    }

    const [total, data] = await Promise.all([
      Phase2PunchGpsSession.countDocuments(filter),
      Phase2PunchGpsSession.find(filter)
        .sort({ punchInTime: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
    ]);

    return res.status(200).json({
      success: true,
      page,
      limit,
      total,
      data,
    });
  } catch (error) {
    console.error("❌ Error fetching Admin Punch GPS report:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch Admin Punch GPS report",
      error: error.message,
    });
  }
};

/**
 * GET /api/punch-gps/admin/daily-attendance
 * Read-only Admin daily attendance + GPS KM report for Sales & Telecaller employees (dept 23).
 * Employees with 0 Punch In sessions on the IST date are returned as NOT_PRESENT.
 */
exports.getAdminDailyAttendance = async (req, res) => {
  try {
    const targetDate =
      req.query?.date && String(req.query.date).trim()
        ? String(req.query.date).trim()
        : formatIstDate(new Date());
    const { page, limit, skip } = parsePagination(req.query);

    const [allUsers, daySessions] = await Promise.all([
      User.find({}).lean(),
      Phase2PunchGpsSession.find({ trackingDate: targetDate })
        .sort({ punchInTime: 1 })
        .lean(),
    ]);

    const sessionsByUser = new Map();
    for (const s of daySessions) {
      const spId = String(s.salespersonId || "").trim();
      if (!spId) continue;
      if (!sessionsByUser.has(spId)) sessionsByUser.set(spId, []);
      sessionsByUser.get(spId).push(s);
    }

    const eligibleEmployees = allUsers
      .map((u) => ({ user: u, elig: evaluateSalespersonGpsEligibility(u) }))
      .filter((item) => item.elig.eligible);

    let rows = eligibleEmployees.map(({ user, elig }) => {
      const spId = elig.salespersonId;
      const sessions = sessionsByUser.get(spId) || [];

      if (sessions.length === 0) {
        return {
          trackingDate: targetDate,
          salespersonId: spId,
          employeeCode: elig.employeeCode,
          salespersonName: elig.salespersonName,
          designation: String(user.designation || "").trim(),
          departmentId: String(user.departmentId || "").trim(),
          attendanceStatus: "NOT_PRESENT",
          sessionsCount: 0,
          firstPunchInTime: null,
          lastPunchOutTime: null,
          totalDurationSeconds: 0,
          verifiedTotalKm: 0,
        };
      }

      const hasActive = sessions.some((s) => s.status === "ACTIVE");
      const firstPunchInTime = sessions[0].punchInTime || null;
      const completedOrInterrupted = sessions.filter((s) => s.punchOutTime);
      const lastPunchOutTime =
        !hasActive && completedOrInterrupted.length > 0
          ? completedOrInterrupted[completedOrInterrupted.length - 1].punchOutTime
          : null;

      const verifiedTotalKm = Number(
        sessions
          .filter(
            (s) => s.status === "COMPLETED" && s.verificationStatus === "VERIFIED"
          )
          .reduce((sum, s) => sum + Number(s.verifiedDistanceKm || 0), 0)
          .toFixed(2)
      );

      const totalDurationSeconds = sessions.reduce(
        (sum, s) => sum + Number(s.durationSeconds || 0),
        0
      );

      return {
        trackingDate: targetDate,
        salespersonId: spId,
        employeeCode: elig.employeeCode,
        salespersonName: elig.salespersonName,
        designation: String(user.designation || "").trim(),
        departmentId: String(user.departmentId || "").trim(),
        attendanceStatus: hasActive ? "PRESENT_ACTIVE" : "PRESENT_COMPLETED",
        sessionsCount: sessions.length,
        firstPunchInTime,
        lastPunchOutTime,
        totalDurationSeconds,
        verifiedTotalKm,
      };
    });

    const summary = {
      trackingDate: targetDate,
      totalEligibleEmployees: rows.length,
      presentActiveCount: rows.filter(
        (r) => r.attendanceStatus === "PRESENT_ACTIVE"
      ).length,
      presentCompletedCount: rows.filter(
        (r) => r.attendanceStatus === "PRESENT_COMPLETED"
      ).length,
      notPresentCount: rows.filter((r) => r.attendanceStatus === "NOT_PRESENT")
        .length,
    };

    if (req.query?.salespersonId && String(req.query.salespersonId).trim()) {
      const wantId = String(req.query.salespersonId).trim();
      rows = rows.filter((r) => r.salespersonId === wantId);
    }

    if (req.query?.attendanceStatus && String(req.query.attendanceStatus).trim()) {
      const wantStatus = String(req.query.attendanceStatus).trim().toUpperCase();
      rows = rows.filter((r) => r.attendanceStatus === wantStatus);
    }

    const total = rows.length;
    const paged = rows.slice(skip, skip + limit);

    return res.status(200).json({
      success: true,
      page,
      limit,
      total,
      summary,
      data: paged,
    });
  } catch (error) {
    console.error("❌ Error fetching Admin daily attendance:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch Admin daily attendance",
      error: error.message,
    });
  }
};
