(function (root) {
  'use strict';

  const DEFAULT_MIN_LEAD_MS = 20;
  const DEFAULT_MAX_OVERLAP_MS = 100;

  /**
   * A track is ready to release its successor only after every expected chunk
   * has been decoded (or rejected) and placed on the AudioContext timeline.
   * This is deliberately a scheduling-complete check, not a playback-complete
   * check: the next speaker may still overlap the previous speaker's final
   * 100 ms when the dialogue explicitly asks for an interruption.
   */
  function isSchedulingComplete(track) {
    if (!track || track.ended !== true) return false;
    if (!Number.isInteger(track.totalExpected) || track.totalExpected < 0) return false;
    if (!Number.isInteger(track.chunksReceived) || !Number.isInteger(track.nextSeq)) return false;

    const pendingSize = track.pending && Number.isInteger(track.pending.size)
      ? track.pending.size
      : 0;

    return track.chunksReceived >= track.totalExpected
      && track.nextSeq >= track.totalExpected
      && pendingSize === 0;
  }

  /**
   * Resolve a track's start time after its predecessor's full audio duration
   * is known. Returns null while the predecessor is still decoding/scheduling.
   * delayMs remains relative to the predecessor's actual start time; a safety
   * floor limits accidental overlap to maxOverlapMs.
   */
  function computeStartAt(previous, delayMs, nowSeconds, options) {
    const opts = options || {};
    const minLeadMs = Number.isFinite(opts.minLeadMs)
      ? Math.max(0, opts.minLeadMs)
      : DEFAULT_MIN_LEAD_MS;
    const maxOverlapMs = Number.isFinite(opts.maxOverlapMs)
      ? Math.max(0, opts.maxOverlapMs)
      : DEFAULT_MAX_OVERLAP_MS;
    const nowLead = nowSeconds + minLeadMs / 1000;

    if (!previous) return nowLead;
    if (!isSchedulingComplete(previous)) return null;
    if (!Number.isFinite(previous.startAt) || !Number.isFinite(previous.endAt)) return null;

    const safeDelayMs = Number.isFinite(delayMs) ? Math.max(0, delayMs) : 0;
    const requestedStart = safeDelayMs > 0
      ? previous.startAt + safeDelayMs / 1000
      : previous.endAt;
    const earliestAllowed = previous.endAt - maxOverlapMs / 1000;

    return Math.max(requestedStart, earliestAllowed, nowLead);
  }

  const api = Object.freeze({
    DEFAULT_MIN_LEAD_MS,
    DEFAULT_MAX_OVERLAP_MS,
    isSchedulingComplete,
    computeStartAt
  });

  root.AudioTimeline = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
