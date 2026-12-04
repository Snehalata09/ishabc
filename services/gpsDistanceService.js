const EARTH_RADIUS_METERS = 6371000;
const MAX_ACCURACY_METERS = 50;
const MIN_DRIFT_METERS = 15;
const MAX_SPEED_KMH = 160;
const MAX_TELEPORT_METERS_SHORT_DT = 2000;
const MIN_MOVEMENT_SPEED_MS = 0.8;
const GAP_SECONDS_THRESHOLD = 300;
const GAP_DISTANCE_METERS_THRESHOLD = 1000;
const TIMESTAMP_JITTER_MS = 5000;

function toRadians(deg) {
  return (deg * Math.PI) / 180;
}

/**
 * Calculates great-circle distance in meters using the Haversine formula.
 */
function haversineMeters(lat1, lng1, lat2, lng2) {
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_METERS * c;
}

/**
 * Validates geographic coordinate ranges and rejects Null Island (0, 0).
 */
function isValidCoordinate(lat, lng) {
  if (
    typeof lat !== "number" ||
    typeof lng !== "number" ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng)
  ) {
    return false;
  }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return false;
  }
  if (Math.abs(lat) < 1e-6 && Math.abs(lng) < 1e-6) {
    return false;
  }
  return true;
}

/**
 * Formats a Date into YYYY-MM-DD in Asia/Kolkata.
 */
function formatIstDate(date = new Date()) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
  }).format(d);
}

/**
 * Deterministically validates ordered GPS points (by preserved `seq ASC`)
 * and calculates authoritative distance in kilometres.
 *
 * Processing pipeline:
 * 1. Sort strictly by `seq ASC` (never overwrites original `seq` or `timestamp`).
 * 2. Detect timestamp reversals BEFORE any chronological reordering.
 * 3. Reject mock locations, invalid coordinates, and poor accuracy (> 50 m).
 * 4. Reject impossible speed spikes (> 160 km/h or > 2 km in < 10 s).
 * 5. Detect large tracking gaps (> 5 min & > 1 km) and exclude unrecorded jumps.
 * 6. Apply anchor-hold stationary drift filtering so idle GPS wander does not
 *    accumulate fake kilometres while legitimate movement advances the anchor.
 */
function calculateSessionDistance(rawPoints = [], options = {}) {
  const sessionStatus = options.status || "COMPLETED";
  const ordered = [...rawPoints].sort((a, b) => Number(a.seq) - Number(b.seq));

  const flags = new Set();
  const pointOutcomes = [];

  let anchor = null;
  let lastValidFixTsMs = null;
  let prevValidForRaw = null;
  let highestAcceptedTsMs = -Infinity;

  let rawMeters = 0;
  let verifiedMeters = 0;
  let acceptedCount = 0;
  let rejectedCount = 0;
  let speedSpikeCount = 0;
  let timestampReversalCount = 0;
  let duplicateSeqCount = 0;
  const seenSeqs = new Set();

  for (const pt of ordered) {
    const seqNum = Number(pt.seq);
    if (!Number.isInteger(seqNum) || seqNum < 1 || seenSeqs.has(seqNum)) {
      duplicateSeqCount++;
      rejectedCount++;
      pointOutcomes.push({
        seq: pt.seq,
        accepted: false,
        rejectionReason: "DUPLICATE_SEQ",
        segmentDistanceKm: 0,
      });
      continue;
    }
    seenSeqs.add(seqNum);

    const ts = pt.timestamp instanceof Date ? pt.timestamp : new Date(pt.timestamp);
    const tsMs = ts.getTime();
    if (Number.isNaN(tsMs)) {
      rejectedCount++;
      flags.add("INVALID_TIMESTAMP");
      pointOutcomes.push({
        seq: seqNum,
        accepted: false,
        rejectionReason: "INVALID_TIMESTAMP",
        segmentDistanceKm: 0,
      });
      continue;
    }

    // Step 1: Detect timestamp reversals in sequence order before any time sorting
    if (
      highestAcceptedTsMs !== -Infinity &&
      tsMs < highestAcceptedTsMs - TIMESTAMP_JITTER_MS
    ) {
      timestampReversalCount++;
      rejectedCount++;
      flags.add("TIMESTAMP_REVERSAL");
      pointOutcomes.push({
        seq: seqNum,
        accepted: false,
        rejectionReason: "TIMESTAMP_REVERSAL",
        segmentDistanceKm: 0,
      });
      continue;
    }

    // Step 2: Mock location rejection
    if (pt.isMocked === true) {
      rejectedCount++;
      flags.add("MOCK_LOCATION_DETECTED");
      pointOutcomes.push({
        seq: seqNum,
        accepted: false,
        rejectionReason: "MOCK_LOCATION",
        segmentDistanceKm: 0,
      });
      continue;
    }

    const lat = Number(pt.latitude);
    const lng = Number(pt.longitude);
    if (!isValidCoordinate(lat, lng)) {
      rejectedCount++;
      flags.add("INVALID_COORDINATES_IGNORED");
      pointOutcomes.push({
        seq: seqNum,
        accepted: false,
        rejectionReason: "INVALID_COORDINATE",
        segmentDistanceKm: 0,
      });
      continue;
    }

    const accuracy = Number(pt.accuracy);
    if (!Number.isFinite(accuracy) || accuracy < 0 || accuracy > MAX_ACCURACY_METERS) {
      rejectedCount++;
      flags.add("POOR_ACCURACY_FILTERED");
      pointOutcomes.push({
        seq: seqNum,
        accepted: false,
        rejectionReason: "POOR_ACCURACY",
        segmentDistanceKm: 0,
      });
      continue;
    }

    const normalizedPoint = {
      seq: seqNum,
      latitude: lat,
      longitude: lng,
      accuracy,
      speed:
        pt.speed !== null &&
        pt.speed !== undefined &&
        Number.isFinite(Number(pt.speed))
          ? Number(pt.speed)
          : null,
      tsMs,
    };

    if (anchor === null) {
      anchor = normalizedPoint;
      lastValidFixTsMs = tsMs;
      highestAcceptedTsMs = tsMs;
      prevValidForRaw = normalizedPoint;
      acceptedCount++;
      pointOutcomes.push({
        seq: seqNum,
        accepted: true,
        rejectionReason: "",
        segmentDistanceKm: 0,
      });
      continue;
    }

    const d = haversineMeters(anchor.latitude, anchor.longitude, lat, lng);
    const dt = (tsMs - anchor.tsMs) / 1000;
    const dtSinceLastValidFix = (tsMs - lastValidFixTsMs) / 1000;

    // Duplicate instant / identical fix
    if (dt <= 0 && d <= 50) {
      rejectedCount++;
      flags.add("DUPLICATE_POINT_FILTERED");
      pointOutcomes.push({
        seq: seqNum,
        accepted: false,
        rejectionReason: "DUPLICATE_POINT",
        segmentDistanceKm: 0,
      });
      continue;
    }

    // Impossible speed spike check
    const speedKmH = dt > 0 ? (d / dt) * 3.6 : Infinity;
    if (
      (dt <= 0 && d > 50) ||
      speedKmH > MAX_SPEED_KMH ||
      (dt < 10 && d > MAX_TELEPORT_METERS_SHORT_DT)
    ) {
      speedSpikeCount++;
      rejectedCount++;
      flags.add("SPEED_SPIKE_DETECTED");
      pointOutcomes.push({
        seq: seqNum,
        accepted: false,
        rejectionReason: "SPEED_SPIKE",
        segmentDistanceKm: 0,
      });
      continue;
    }

    // Also guard raw step against inter-fix speed spikes before accumulating rawMeters
    if (prevValidForRaw !== null) {
      const rawStep = haversineMeters(
        prevValidForRaw.latitude,
        prevValidForRaw.longitude,
        lat,
        lng
      );
      const rawDt = (tsMs - prevValidForRaw.tsMs) / 1000;
      const rawSpeedKmH = rawDt > 0 ? (rawStep / rawDt) * 3.6 : Infinity;
      const isRawSpike =
        (rawDt <= 0 && rawStep > 50) ||
        rawSpeedKmH > MAX_SPEED_KMH ||
        (rawDt < 10 && rawStep > MAX_TELEPORT_METERS_SHORT_DT);
      if (isRawSpike) {
        speedSpikeCount++;
        rejectedCount++;
        flags.add("SPEED_SPIKE_DETECTED");
        pointOutcomes.push({
          seq: seqNum,
          accepted: false,
          rejectionReason: "SPEED_SPIKE",
          segmentDistanceKm: 0,
        });
        continue;
      }
      if (rawDt > 0 || rawStep <= 50) {
        rawMeters += rawStep;
      }
    }
    prevValidForRaw = normalizedPoint;

    // Tracking gap check: measure gap since last valid GPS fix, NOT stationary anchor
    if (
      dtSinceLastValidFix > GAP_SECONDS_THRESHOLD &&
      d > GAP_DISTANCE_METERS_THRESHOLD
    ) {
      flags.add("GPS_GAP_DETECTED");
      anchor = normalizedPoint;
      lastValidFixTsMs = Math.max(lastValidFixTsMs, tsMs);
      highestAcceptedTsMs = Math.max(highestAcceptedTsMs, tsMs);
      acceptedCount++;
      pointOutcomes.push({
        seq: seqNum,
        accepted: true,
        rejectionReason: "GAP_JUMP_EXCLUDED",
        segmentDistanceKm: 0,
      });
      continue;
    }

    // Stationary drift filter (anchor-hold hysteresis; updates lastValidFixTsMs)
    const driftThreshold = Math.max(
      MIN_DRIFT_METERS,
      Math.min(accuracy, MAX_ACCURACY_METERS) * 0.8
    );
    const isLowSpeed =
      normalizedPoint.speed === null ||
      normalizedPoint.speed < MIN_MOVEMENT_SPEED_MS;

    if (d < driftThreshold && isLowSpeed) {
      lastValidFixTsMs = Math.max(lastValidFixTsMs, tsMs);
      highestAcceptedTsMs = Math.max(highestAcceptedTsMs, tsMs);
      acceptedCount++;
      pointOutcomes.push({
        seq: seqNum,
        accepted: true,
        rejectionReason: "STATIONARY_DRIFT",
        segmentDistanceKm: 0,
      });
      continue;
    }

    // Legitimate movement accepted
    const segKm = Number((d / 1000).toFixed(4));
    verifiedMeters += d;
    anchor = normalizedPoint;
    lastValidFixTsMs = Math.max(lastValidFixTsMs, tsMs);
    highestAcceptedTsMs = Math.max(highestAcceptedTsMs, tsMs);
    acceptedCount++;
    pointOutcomes.push({
      seq: seqNum,
      accepted: true,
      rejectionReason: "",
      segmentDistanceKm: segKm,
    });
  }

  let verificationStatus = "VERIFIED";
  if (flags.has("MOCK_LOCATION_DETECTED") || speedSpikeCount >= 3) {
    verificationStatus = "SUSPICIOUS";
  } else if (
    sessionStatus === "INTERRUPTED" ||
    acceptedCount < 2 ||
    flags.has("GPS_GAP_DETECTED") ||
    (timestampReversalCount > 0 &&
      timestampReversalCount > Math.floor(ordered.length * 0.2))
  ) {
    verificationStatus = "INCOMPLETE";
  }

  if (acceptedCount < 2) {
    flags.add("INSUFFICIENT_VALID_POINTS");
  }
  if (duplicateSeqCount > 0) {
    flags.add("DUPLICATE_SEQUENCE_IGNORED");
  }

  return {
    verifiedDistanceKm: Number((verifiedMeters / 1000).toFixed(2)),
    rawDistanceKm: Number((rawMeters / 1000).toFixed(2)),
    totalPointsCount: ordered.length,
    acceptedPointsCount: acceptedCount,
    rejectedPointsCount: rejectedCount,
    verificationStatus,
    qualityFlags: Array.from(flags),
    pointOutcomes,
  };
}

module.exports = {
  EARTH_RADIUS_METERS,
  MAX_ACCURACY_METERS,
  MIN_DRIFT_METERS,
  MAX_SPEED_KMH,
  MAX_TELEPORT_METERS_SHORT_DT,
  MIN_MOVEMENT_SPEED_MS,
  GAP_SECONDS_THRESHOLD,
  GAP_DISTANCE_METERS_THRESHOLD,
  TIMESTAMP_JITTER_MS,
  haversineMeters,
  isValidCoordinate,
  formatIstDate,
  calculateSessionDistance,
};
