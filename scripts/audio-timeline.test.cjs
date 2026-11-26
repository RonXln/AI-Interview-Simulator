'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const AudioTimeline = require('../src/main/resources/static/audio-timeline.js');

function makeTrack(overrides = {}) {
  return {
    ended: true,
    totalExpected: 1,
    chunksReceived: 1,
    nextSeq: 1,
    pending: new Map(),
    startAt: 10,
    endAt: 13,
    ...overrides
  };
}

test('does not release a successor while the previous utterance is still open', () => {
  const previous = makeTrack({ ended: false });
  assert.equal(AudioTimeline.computeStartAt(previous, 0, 10), null);
});

test('does not release a successor while any expected chunk is still decoding', () => {
  const previous = makeTrack({ nextSeq: 0, pending: new Map([[0, 'decoded-later']]) });
  assert.equal(AudioTimeline.isSchedulingComplete(previous), false);
  assert.equal(AudioTimeline.computeStartAt(previous, 0, 10), null);
});

test('waits for all chunks in a multi-chunk utterance before resolving the next track', () => {
  const previous = makeTrack({ totalExpected: 2, chunksReceived: 2, nextSeq: 1 });
  assert.equal(AudioTimeline.computeStartAt(previous, 0, 10), null);
  previous.nextSeq = 2;
  assert.equal(AudioTimeline.computeStartAt(previous, 0, 10), 13);
});

test('zero delay means handoff at the predecessor end, not at now plus a tiny lead', () => {
  const previous = makeTrack();
  assert.equal(AudioTimeline.computeStartAt(previous, 0, 10.5), 13);
});

test('positive delay is relative to the predecessor actual start time', () => {
  const previous = makeTrack();
  assert.equal(AudioTimeline.computeStartAt(previous, 3200, 10), 13.2);
});

test('caps accidental overlap at 100 ms while preserving a deliberate tail interruption', () => {
  const previous = makeTrack();
  assert.equal(AudioTimeline.computeStartAt(previous, 2500, 10), 12.9);
  assert.equal(AudioTimeline.computeStartAt(previous, 2900, 10), 12.9);
});

test('moves a late-decoded successor forward without collapsing it onto an earlier track', () => {
  const previous = makeTrack();
  assert.equal(AudioTimeline.computeStartAt(previous, 3200, 20), 20.02);
});

test('first track receives the minimum scheduling lead', () => {
  assert.equal(AudioTimeline.computeStartAt(null, 0, 7), 7.02);
});

test('a zero-chunk utterance can release its successor once UTTER_END arrives', () => {
  const previous = makeTrack({ totalExpected: 0, chunksReceived: 0, nextSeq: 0, startAt: 4, endAt: 4 });
  assert.equal(AudioTimeline.isSchedulingComplete(previous), true);
  assert.equal(AudioTimeline.computeStartAt(previous, 0, 4), 4.02);
});

test('a delayed three-speaker chain cannot collapse into simultaneous starts', () => {
  const alice = makeTrack({ startAt: 5, endAt: 8, ended: false, nextSeq: 0, pending: new Map([[0, 'decoding']]) });
  assert.equal(AudioTimeline.computeStartAt(alice, 3200, 5, { maxOverlapMs: 100 }), null);

  alice.ended = true;
  alice.pending.clear();
  alice.nextSeq = 1;
  const bobStart = AudioTimeline.computeStartAt(alice, 3200, 5, { maxOverlapMs: 100 });
  assert.equal(bobStart, 8.2);

  const bob = makeTrack({ startAt: bobStart, endAt: bobStart + 2.5, ended: false, nextSeq: 0, pending: new Map([[0, 'decoding']]) });
  assert.equal(AudioTimeline.computeStartAt(bob, 2700, 5, { maxOverlapMs: 100 }), null);

  bob.ended = true;
  bob.pending.clear();
  bob.nextSeq = 1;
  const charlieStart = AudioTimeline.computeStartAt(bob, 2700, 5, { maxOverlapMs: 100 });
  assert.equal(charlieStart, bob.startAt + 2.7);
});

test('async decode completion releases speakers in order and never schedules them together', async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const starts = [];
  const alice = makeTrack({ ended: false, nextSeq: 0, chunksReceived: 1, totalExpected: 1, pending: new Map([[0, 'decode-pending']]), startAt: 2, endAt: 2 });
  const bob = makeTrack({ ended: false, nextSeq: 0, chunksReceived: 1, totalExpected: 1, pending: new Map([[0, 'decode-pending']]), startAt: null, endAt: null });
  const charlie = makeTrack({ ended: false, nextSeq: 0, chunksReceived: 1, totalExpected: 1, pending: new Map([[0, 'decode-pending']]), startAt: null, endAt: null });

  assert.equal(AudioTimeline.computeStartAt(alice, 3200, 2), null);
  await wait(5); // emulate a slow first decode callback
  alice.pending.clear();
  alice.nextSeq = 1;
  alice.ended = true;
  alice.endAt = 5;
  bob.startAt = AudioTimeline.computeStartAt(alice, 3200, 2);
  starts.push(bob.startAt);

  assert.equal(AudioTimeline.computeStartAt(bob, 2700, 2), null);
  await wait(5); // emulate a second independent decode callback
  bob.pending.clear();
  bob.nextSeq = 1;
  bob.ended = true;
  bob.endAt = bob.startAt + 2.5;
  charlie.startAt = AudioTimeline.computeStartAt(bob, 2700, 2);
  starts.push(charlie.startAt);

  assert.ok(starts[0] > 5);
  assert.ok(starts[1] > starts[0]);
  assert.ok(starts[1] - starts[0] > 2);
});
