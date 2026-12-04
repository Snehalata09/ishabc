const crypto = require("crypto");
const Visit = require("../models/Visit");
const Phase2PartyGpsTracking = require("../models/Phase2PartyGpsTracking");
const Phase2PartyGpsPoint = require("../models/Phase2PartyGpsPoint");
const {
  calculateSessionDistance,
  formatIstDate,
  isValidCoordinate,
} = require("../services/gpsDistanceService");
const {
  getAdminExpenseGpsAudit,
} = require("../services/gpsExpenseAuditService");

const MAX_POINTS_PER_BATCH = 100;
const FINALIZING_LOCK_TTL_MS = 30000;

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function classifyVisitType(visit) {
  const visitIdStr = String(visit.visitId || "").trim();
  const visitTypeStr = String(visit.visitType || "").toLowerCase();
  const isUnplanned =
    visit.isUnplanned === true ||
    visit.is_unplanned === "1" ||
    visit.is_unplanned === 1 ||
    visitTypeStr.includes("unplanned") ||
    visitIdStr.startsWith("UV-") ||
    visitIdStr.startsWith("UNP-");
  return isUnplanned ? "UNPLANNED" : "SCHEDULED";
}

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
    raw.speed !== undefined && raw.speed !== null && Number.isFinite(Number(raw.speed))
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

async function upsertBatchPoints(session, rawPoints) {
  if (!Array.isArray(rawPoints) || rawPoints.length === 0) {
    return { insertedCount: 0, duplicateCount: 0, highestSeq: session.lastAcceptedSeq || 0, maxPointAt: session.lastPointAt };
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
      filter: { trackingSessionId: session.trackingSessionId, seq: p.seq },
      update: {
        $setOnInsert: {
          trackingSessionId: session.trackingSessionId,
          salespersonId: session.salespersonId,
          visitId: session.visitId,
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

  const bulkResult = await Phase2PartyGpsPoint.bulkWrite(ops, { ordered: false });
  const insertedCount = Number(bulkResult.upsertedCount || 0);
  const duplicateCount = normalized.length - insertedCount;

  const highestSeqInBatch = normalized.reduce(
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
    highestSeq: highestSeqInBatch,
    maxPointAt,
  };
}

function buildAdminSessionFilter(query = {}) {
  const filter = {};
  const { date, fromDate, toDate, salespersonId, partyId, partyName, visitType, verificationStatus } = query;

  if (date && String(date).trim()) {
    filter.trackingDate = String(date).trim();
  } else if ((fromDate && String(fromDate).trim()) || (toDate && String(toDate).trim())) {
    filter.trackingDate = {};
    if (fromDate && String(fromDate).trim()) filter.trackingDate.$gte = String(fromDate).trim();
    if (toDate && String(toDate).trim()) filter.trackingDate.$lte = String(toDate).trim();
  }

  if (salespersonId && String(salespersonId).trim()) {
    filter.salespersonId = String(salespersonId).trim();
  }
  if (partyId && String(partyId).trim()) {
    filter.partyId = String(partyId).trim();
  }
  if (partyName && String(partyName).trim()) {
    filter.partyName = { $regex: escapeRegex(String(partyName).trim()), $options: "i" };
  }
  if (visitType && String(visitType).trim()) {
    const normType = String(visitType).trim().toUpperCase();
    if (normType === "SCHEDULED" || normType === "UNPLANNED") {
      filter.visitType = normType;
    }
  }
  if (verificationStatus && String(verificationStatus).trim()) {
    const normStatus = String(verificationStatus).trim().toUpperCase();
    if (["PENDING", "VERIFIED", "INCOMPLETE", "SUSPICIOUS"].includes(normStatus)) {
      filter.verificationStatus = normStatus;
    }
  }
  return filter;
}

function parsePagination(query = {}) {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 25));
  return { page, limit, skip: (page - 1) * limit };
}

/**
 * POST /api/gps-tracking/start
 * Starts an ACTIVE GPS session for a verified Phase 2 visit owned by caller.
 */
exports.startTracking = async (req, res) => {
  try {
    const { salespersonId, employeeCode, salespersonName } = req.gpsAuth;
    const visitId = String(req.body?.visitId || "").trim();

    if (!visitId) {
      return res.status(400).json({
        success: false,
        code: "VISIT_ID_REQUIRED",
        message: "visitId is required to start GPS tracking",
      });
    }

    // Verify visit exclusively from Phase 2 MongoDB Visit collection (no Phase 1 API call)
    const visit = await Visit.findOne({
      $or: [{ visitId }, { erpId: visitId }],
      isDeleted: false,
    }).lean();

    if (!visit) {
      return res.status(404).json({
        success: false,
        code: "VISIT_NOT_FOUND",
        message: "Visit not found in Phase 2 records",
      });
    }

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
        message: "Cannot start GPS tracking for a cancelled visit",
      });
    }

    // Prevent starting a second active session before querying/creating
    const existingActive = await Phase2PartyGpsTracking.findOne({
      salespersonId,
      status: "ACTIVE",
    }).lean();

    if (existingActive) {
      return res.status(409).json({
        success: false,
        code: "ACTIVE_SESSION_EXISTS",
        message: "An active GPS tracking session already exists for this salesperson",
        activeSession: existingActive,
      });
    }

    const now = new Date();
    const rand = crypto.randomInt(1000, 9999);
    const trackingSessionId = `GPS-${salespersonId}-${now.getTime()}-${rand}`;

    let parsedStartPoint = null;
    let initialStartSnapshot = null;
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
      initialStartSnapshot = {
        lat: parsedStartPoint.latitude,
        lng: parsedStartPoint.longitude,
        accuracy: parsedStartPoint.accuracy,
        timestamp: parsedStartPoint.timestamp,
      };
    }

    let createdSession;
    try {
      createdSession = await Phase2PartyGpsTracking.create({
        trackingSessionId,
        visitId: String(visit.visitId || visitId).trim(),
        erpId: String(visit.erpId || "").trim(),
        visitType: classifyVisitType(visit),
        salespersonId,
        employeeCode,
        salespersonName,
        partyId: String(visit.partyId || "").trim(),
        partyName: String(visit.partyName || "").trim(),
        trackingDate: formatIstDate(now),
        status: "ACTIVE",
        startTime: now,
        startPoint: initialStartSnapshot,
        totalPointsCount: parsedStartPoint ? 1 : 0,
        lastAcceptedSeq: parsedStartPoint ? parsedStartPoint.seq : 0,
        lastPointAt: parsedStartPoint ? parsedStartPoint.timestamp : null,
        verificationStatus: "PENDING",
      });
    } catch (err) {
      // Atomic partial unique index protection against concurrent /start race
      if (err && err.code === 11000) {
        const winningActive = await Phase2PartyGpsTracking.findOne({
          salespersonId,
          status: "ACTIVE",
        }).lean();
        return res.status(409).json({
          success: false,
          code: "ACTIVE_SESSION_EXISTS",
          message: "An active GPS tracking session already exists for this salesperson",
          activeSession: winningActive || null,
        });
      }
      throw err;
    }

    if (parsedStartPoint) {
      try {
        await upsertBatchPoints(createdSession, [parsedStartPoint]);
      } catch (pointErr) {
        // Compensating rollback prevents leaving an orphaned ACTIVE session if initial point insert fails
        try {
          await Phase2PartyGpsTracking.deleteOne({
            trackingSessionId: createdSession.trackingSessionId,
            salespersonId,
            status: "ACTIVE",
          });
        } catch (rollbackErr) {
          console.error("❌ Rollback failed after startPoint error:", rollbackErr);
        }
        throw pointErr;
      }
    }

    return res.status(201).json({
      success: true,
      message: "GPS tracking started",
      data: createdSession,
    });
  } catch (error) {
    console.error("❌ Error starting GPS tracking:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to start GPS tracking",
      error: error.message,
    });
  }
};

/**
 * POST /api/gps-tracking/points
 * Idempotent batch point upload belonging strictly to caller's ACTIVE session.
 */
exports.uploadPoints = async (req, res) => {
  try {
    const { salespersonId } = req.gpsAuth;
    const trackingSessionId = String(req.body?.trackingSessionId || "").trim();
    const points = req.body?.points;

    if (!trackingSessionId) {
      return res.status(400).json({
        success: false,
        code: "SESSION_ID_REQUIRED",
        message: "trackingSessionId is required",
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

    const session = await Phase2PartyGpsTracking.findOne({ trackingSessionId }).lean();
    if (!session) {
      return res.status(404).json({
        success: false,
        code: "SESSION_NOT_FOUND",
        message: "GPS tracking session not found",
      });
    }

    if (session.salespersonId !== salespersonId) {
      return res.status(403).json({
        success: false,
        code: "SESSION_OWNERSHIP_DENIED",
        message: "Forbidden: Tracking session belongs to another salesperson",
      });
    }

    if (session.status !== "ACTIVE") {
      return res.status(409).json({
        success: false,
        code: "SESSION_NOT_ACTIVE",
        message: `Cannot upload points to a ${session.status} session`,
      });
    }

    const batchStats = await upsertBatchPoints(session, points);
    const totalPointsCount = await Phase2PartyGpsPoint.countDocuments({
      trackingSessionId,
    });

    await Phase2PartyGpsTracking.updateOne(
      { trackingSessionId, salespersonId, status: "ACTIVE" },
      {
        $set: {
          lastAcceptedSeq: batchStats.highestSeq,
          lastPointAt: batchStats.maxPointAt,
          totalPointsCount,
        },
      }
    );

    return res.status(200).json({
      success: true,
      trackingSessionId,
      insertedCount: batchStats.insertedCount,
      duplicateCount: batchStats.duplicateCount,
      highestSeq: batchStats.highestSeq,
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
    console.error("❌ Error uploading GPS points:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to upload GPS points",
      error: error.message,
    });
  }
};

/**
 * Shared atomic finalization helper for both Stop (`COMPLETED`) and Recovery (`INTERRUPTED`).
 * Keeps session `status: "ACTIVE"` with a transient `finalizingAt`/`finalizingToken` lock
 * until final points ingestion and distance calculation succeed, so failures allow safe retries
 * without losing final points or stranding the session.
 */
async function finalizeActiveSession({
  salespersonId,
  trackingSessionId,
  targetStatus,
  finalPoints,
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
  if (trackingSessionId) {
    existing = await Phase2PartyGpsTracking.findOne({ trackingSessionId }).lean();
  } else if (targetStatus === "INTERRUPTED") {
    existing = await Phase2PartyGpsTracking.findOne({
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
        message: "GPS tracking session not found",
      },
    };
  }

  if (existing.salespersonId !== salespersonId) {
    return {
      statusCode: 403,
      body: {
        success: false,
        code: "SESSION_OWNERSHIP_DENIED",
        message: "Forbidden: Tracking session belongs to another salesperson",
      },
    };
  }

  if (existing.status !== "ACTIVE") {
    return {
      statusCode: 409,
      body: {
        success: false,
        code: "SESSION_ALREADY_STOPPED",
        message: `Tracking session is already ${existing.status}`,
      },
    };
  }

  const resolvedSessionId = existing.trackingSessionId;
  const now = new Date();
  const staleCutoff = new Date(now.getTime() - FINALIZING_LOCK_TTL_MS);
  const lockToken = crypto.randomBytes(8).toString("hex");

  // Acquire transient finalization lock while keeping status = "ACTIVE"
  const claimed = await Phase2PartyGpsTracking.findOneAndUpdate(
    {
      trackingSessionId: resolvedSessionId,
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
    const latest = await Phase2PartyGpsTracking.findOne({
      trackingSessionId: resolvedSessionId,
    }).lean();
    if (latest && latest.status !== "ACTIVE") {
      return {
        statusCode: 409,
        body: {
          success: false,
          code: "SESSION_ALREADY_STOPPED",
          message: `Tracking session is already ${latest.status}`,
        },
      };
    }
    return {
      statusCode: 409,
      body: {
        success: false,
        code: "SESSION_FINALIZATION_IN_PROGRESS",
        message: "Stop or recovery is already in progress for this session",
      },
    };
  }

  try {
    if (Array.isArray(finalPoints) && finalPoints.length > 0) {
      await upsertBatchPoints(claimed, finalPoints);
    }

    const allPoints = await Phase2PartyGpsPoint.find({
      trackingSessionId: resolvedSessionId,
    })
      .sort({ seq: 1 })
      .lean();

    const calc = calculateSessionDistance(allPoints, { status: targetStatus });

    if (calc.pointOutcomes.length > 0) {
      const pointUpdates = calc.pointOutcomes.map((o) => ({
        updateOne: {
          filter: { trackingSessionId: resolvedSessionId, seq: o.seq },
          update: {
            $set: {
              accepted: o.accepted,
              rejectionReason: o.rejectionReason,
              segmentDistanceKm: o.segmentDistanceKm,
            },
          },
        },
      }));
      await Phase2PartyGpsPoint.bulkWrite(pointUpdates, { ordered: false });
    }

    const validSnapshotPoints = allPoints.filter(
      (p) =>
        p.isMocked !== true &&
        isValidCoordinate(Number(p.latitude), Number(p.longitude))
    );
    const firstValid = validSnapshotPoints[0] || null;
    const lastValid = validSnapshotPoints[validSnapshotPoints.length - 1] || null;
    const highestSeq = allPoints.reduce(
      (m, p) => (p.seq > m ? p.seq : m),
      claimed.lastAcceptedSeq || 0
    );

    const startTimeDate = new Date(claimed.startTime);
    let effectiveStopTime = now;
    if (targetStatus === "INTERRUPTED") {
      const candidateStop = lastValid
        ? new Date(lastValid.timestamp)
        : claimed.lastPointAt
          ? new Date(claimed.lastPointAt)
          : startTimeDate;
      const clampedMs = Math.min(
        now.getTime(),
        Math.max(startTimeDate.getTime(), candidateStop.getTime())
      );
      effectiveStopTime = new Date(clampedMs);
    }

    const durationSeconds = Math.max(
      0,
      Math.round((effectiveStopTime.getTime() - startTimeDate.getTime()) / 1000)
    );

    const finalFlags = Array.from(
      new Set([
        ...calc.qualityFlags,
        ...(targetStatus === "INTERRUPTED" ? ["INTERRUPTED_SESSION"] : []),
      ])
    );

    const finalVerificationStatus =
      targetStatus === "INTERRUPTED" && calc.verificationStatus === "VERIFIED"
        ? "INCOMPLETE"
        : calc.verificationStatus;

    const finalized = await Phase2PartyGpsTracking.findOneAndUpdate(
      {
        trackingSessionId: resolvedSessionId,
        salespersonId,
        status: "ACTIVE",
        finalizingToken: lockToken,
      },
      {
        $set: {
          status: targetStatus,
          stopTime: effectiveStopTime,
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
          rawDistanceKm: calc.rawDistanceKm,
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
          message: "Tracking session was already finalized by another request",
        },
      };
    }

    return {
      statusCode: 200,
      body: {
        success: true,
        message:
          targetStatus === "INTERRUPTED"
            ? "Interrupted GPS tracking session recovered and closed"
            : "GPS tracking stopped and verified",
        data: finalized,
      },
    };
  } catch (err) {
    // Release transient lock while keeping status = "ACTIVE" so client can retry safely
    try {
      await Phase2PartyGpsTracking.updateOne(
        {
          trackingSessionId: resolvedSessionId,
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
 * POST /api/gps-tracking/stop
 * Stops caller's ACTIVE session after atomic point ingestion and server calculation.
 */
exports.stopTracking = async (req, res) => {
  try {
    const { salespersonId } = req.gpsAuth;
    const trackingSessionId = String(req.body?.trackingSessionId || "").trim();

    if (!trackingSessionId) {
      return res.status(400).json({
        success: false,
        code: "SESSION_ID_REQUIRED",
        message: "trackingSessionId is required",
      });
    }

    const result = await finalizeActiveSession({
      salespersonId,
      trackingSessionId,
      targetStatus: "COMPLETED",
      finalPoints: req.body?.finalPoints,
    });
    return res.status(result.statusCode).json(result.body);
  } catch (error) {
    console.error("❌ Error stopping GPS tracking:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to stop GPS tracking",
      error: error.message,
    });
  }
};

/**
 * POST /api/gps-tracking/interrupt
 * Recovers an abandoned/interrupted ACTIVE session as INTERRUPTED + INCOMPLETE,
 * computing distance up to the last valid recorded point and unblocking new visits.
 */
exports.interruptSession = async (req, res) => {
  try {
    const { salespersonId } = req.gpsAuth;
    const rawId = req.body?.trackingSessionId;
    const trackingSessionId = rawId ? String(rawId).trim() : null;

    const result = await finalizeActiveSession({
      salespersonId,
      trackingSessionId,
      targetStatus: "INTERRUPTED",
      finalPoints: req.body?.finalPoints,
    });
    return res.status(result.statusCode).json(result.body);
  } catch (error) {
    console.error("❌ Error recovering interrupted GPS session:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to recover interrupted GPS tracking session",
      error: error.message,
    });
  }
};

/**
 * GET /api/gps-tracking/active
 * Returns the caller's currently ACTIVE session (or null).
 */
exports.getActiveSession = async (req, res) => {
  try {
    const { salespersonId } = req.gpsAuth;
    const active = await Phase2PartyGpsTracking.findOne({
      salespersonId,
      status: "ACTIVE",
    }).lean();

    return res.status(200).json({
      success: true,
      hasActiveSession: Boolean(active),
      data: active || null,
    });
  } catch (error) {
    console.error("❌ Error fetching active GPS session:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch active GPS tracking session",
      error: error.message,
    });
  }
};

/**
 * GET /api/gps-tracking/visit/:visitId
 * Returns tracking sessions and verified KM total for a visit owned by caller.
 */
exports.getVisitTracking = async (req, res) => {
  try {
    const { salespersonId } = req.gpsAuth;
    const visitId = String(req.params?.visitId || "").trim();
    if (!visitId) {
      return res.status(400).json({
        success: false,
        message: "visitId parameter is required",
      });
    }

    const visit = await Visit.findOne({
      $or: [{ visitId }, { erpId: visitId }],
      isDeleted: false,
    }).lean();

    if (visit && String(visit.salesPersonId || "").trim() !== salespersonId) {
      return res.status(403).json({
        success: false,
        code: "VISIT_OWNERSHIP_DENIED",
        message: "Forbidden: Visit belongs to another salesperson",
      });
    }

    const canonicalVisitId = visit ? String(visit.visitId || visitId).trim() : visitId;
    const sessions = await Phase2PartyGpsTracking.find({
      visitId: canonicalVisitId,
      salespersonId,
    })
      .sort({ startTime: -1 })
      .lean();

    const totalVerifiedKm = Number(
      sessions
        .filter((s) => s.status === "COMPLETED" && s.verificationStatus === "VERIFIED")
        .reduce((sum, s) => sum + Number(s.verifiedDistanceKm || 0), 0)
        .toFixed(2)
    );

    return res.status(200).json({
      success: true,
      visitId: canonicalVisitId,
      totalVerifiedKm,
      hasActiveSession: sessions.some((s) => s.status === "ACTIVE"),
      sessions,
    });
  } catch (error) {
    console.error("❌ Error fetching visit GPS tracking:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch visit GPS tracking",
      error: error.message,
    });
  }
};

/**
 * GET /api/gps-tracking/history
 * Paginated visit-wise tracking history strictly scoped to caller.
 */
exports.getSalespersonHistory = async (req, res) => {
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
    if (req.query?.visitType) {
      const vt = String(req.query.visitType).trim().toUpperCase();
      if (vt === "SCHEDULED" || vt === "UNPLANNED") filter.visitType = vt;
    }

    const [total, data] = await Promise.all([
      Phase2PartyGpsTracking.countDocuments(filter),
      Phase2PartyGpsTracking.find(filter)
        .sort({ startTime: -1 })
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
    console.error("❌ Error fetching GPS tracking history:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch GPS tracking history",
      error: error.message,
    });
  }
};

/**
 * GET /api/gps-tracking/admin/daily-report
 * Read-only Admin daily KM aggregation per salesperson & IST date.
 */
exports.getAdminDailyReport = async (req, res) => {
  try {
    const filter = buildAdminSessionFilter(req.query);
    const { page, limit, skip } = parsePagination(req.query);

    const pipeline = [
      { $match: filter },
      {
        $group: {
          _id: { trackingDate: "$trackingDate", salespersonId: "$salespersonId" },
          trackingDate: { $first: "$trackingDate" },
          salespersonId: { $first: "$salespersonId" },
          salespersonName: { $first: "$salespersonName" },
          employeeCode: { $first: "$employeeCode" },
          verifiedTotalKm: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ["$status", "COMPLETED"] },
                    { $eq: ["$verificationStatus", "VERIFIED"] },
                  ],
                },
                "$verifiedDistanceKm",
                0,
              ],
            },
          },
          verifiedSessionsCount: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ["$status", "COMPLETED"] },
                    { $eq: ["$verificationStatus", "VERIFIED"] },
                  ],
                },
                1,
                0,
              ],
            },
          },
          incompleteSessionsCount: {
            $sum: {
              $cond: [{ $in: ["$verificationStatus", ["INCOMPLETE", "PENDING"]] }, 1, 0],
            },
          },
          suspiciousSessionsCount: {
            $sum: {
              $cond: [{ $eq: ["$verificationStatus", "SUSPICIOUS"] }, 1, 0],
            },
          },
          activeSessionsCount: {
            $sum: { $cond: [{ $eq: ["$status", "ACTIVE"] }, 1, 0] },
          },
          totalSessionsCount: { $sum: 1 },
        },
      },
      { $sort: { trackingDate: -1, salespersonId: 1 } },
      {
        $facet: {
          metadata: [{ $count: "total" }],
          data: [
            { $skip: skip },
            { $limit: limit },
            {
              $project: {
                _id: 0,
                trackingDate: 1,
                salespersonId: 1,
                salespersonName: 1,
                employeeCode: 1,
                verifiedTotalKm: { $round: ["$verifiedTotalKm", 2] },
                verifiedSessionsCount: 1,
                incompleteSessionsCount: 1,
                suspiciousSessionsCount: 1,
                activeSessionsCount: 1,
                totalSessionsCount: 1,
              },
            },
          ],
        },
      },
    ];

    const aggResult = await Phase2PartyGpsTracking.aggregate(pipeline);
    const facet = aggResult[0] || { metadata: [], data: [] };
    const total = facet.metadata[0]?.total || 0;

    return res.status(200).json({
      success: true,
      page,
      limit,
      total,
      data: facet.data,
    });
  } catch (error) {
    console.error("❌ Error fetching Admin daily GPS report:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch Admin daily GPS report",
      error: error.message,
    });
  }
};

/**
 * GET /api/gps-tracking/admin/party-report
 * Read-only Admin party-wise & visit-wise session report (supports empty partyId).
 */
exports.getAdminPartyReport = async (req, res) => {
  try {
    const filter = buildAdminSessionFilter(req.query);
    const { page, limit, skip } = parsePagination(req.query);

    const [total, data] = await Promise.all([
      Phase2PartyGpsTracking.countDocuments(filter),
      Phase2PartyGpsTracking.find(filter)
        .sort({ trackingDate: -1, startTime: -1 })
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
    console.error("❌ Error fetching Admin party GPS report:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch Admin party GPS report",
      error: error.message,
    });
  }
};

/**
 * GET /api/gps-tracking/admin/salesperson-report
 * Read-only Admin salesperson-wise summary aggregation.
 */
exports.getAdminSalespersonReport = async (req, res) => {
  try {
    const filter = buildAdminSessionFilter(req.query);
    const { page, limit, skip } = parsePagination(req.query);

    const pipeline = [
      { $match: filter },
      {
        $group: {
          _id: "$salespersonId",
          salespersonId: { $first: "$salespersonId" },
          salespersonName: { $first: "$salespersonName" },
          employeeCode: { $first: "$employeeCode" },
          verifiedTotalKm: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ["$status", "COMPLETED"] },
                    { $eq: ["$verificationStatus", "VERIFIED"] },
                  ],
                },
                "$verifiedDistanceKm",
                0,
              ],
            },
          },
          scheduledSessionsCount: {
            $sum: { $cond: [{ $eq: ["$visitType", "SCHEDULED"] }, 1, 0] },
          },
          unplannedSessionsCount: {
            $sum: { $cond: [{ $eq: ["$visitType", "UNPLANNED"] }, 1, 0] },
          },
          verifiedSessionsCount: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ["$status", "COMPLETED"] },
                    { $eq: ["$verificationStatus", "VERIFIED"] },
                  ],
                },
                1,
                0,
              ],
            },
          },
          incompleteSessionsCount: {
            $sum: {
              $cond: [{ $in: ["$verificationStatus", ["INCOMPLETE", "PENDING"]] }, 1, 0],
            },
          },
          suspiciousSessionsCount: {
            $sum: {
              $cond: [{ $eq: ["$verificationStatus", "SUSPICIOUS"] }, 1, 0],
            },
          },
          totalSessionsCount: { $sum: 1 },
        },
      },
      { $sort: { verifiedTotalKm: -1, salespersonId: 1 } },
      {
        $facet: {
          metadata: [{ $count: "total" }],
          data: [
            { $skip: skip },
            { $limit: limit },
            {
              $project: {
                _id: 0,
                salespersonId: 1,
                salespersonName: 1,
                employeeCode: 1,
                verifiedTotalKm: { $round: ["$verifiedTotalKm", 2] },
                scheduledSessionsCount: 1,
                unplannedSessionsCount: 1,
                verifiedSessionsCount: 1,
                incompleteSessionsCount: 1,
                suspiciousSessionsCount: 1,
                totalSessionsCount: 1,
              },
            },
          ],
        },
      },
    ];

    const aggResult = await Phase2PartyGpsTracking.aggregate(pipeline);
    const facet = aggResult[0] || { metadata: [], data: [] };
    const total = facet.metadata[0]?.total || 0;

    return res.status(200).json({
      success: true,
      page,
      limit,
      total,
      data: facet.data,
    });
  } catch (error) {
    console.error("❌ Error fetching Admin salesperson GPS report:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch Admin salesperson GPS report",
      error: error.message,
    });
  }
};

/**
 * GET /api/gps-tracking/admin/expense-audit
 * Read-only Travel Expense vs GPS KM audit report (never alters expense limits/approval).
 */
exports.getAdminExpenseAudit = async (req, res) => {
  try {
    const result = await getAdminExpenseGpsAudit({
      date: req.query?.date,
      fromDate: req.query?.fromDate,
      toDate: req.query?.toDate,
      salespersonId: req.query?.salespersonId,
      auditStatus: req.query?.auditStatus,
      page: req.query?.page,
      limit: req.query?.limit,
    });

    return res.status(200).json({
      success: true,
      ...result,
    });
  } catch (error) {
    console.error("❌ Error fetching Admin GPS expense audit:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch Admin GPS expense audit",
      error: error.message,
    });
  }
};
