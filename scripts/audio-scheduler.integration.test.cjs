'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const assert = require('node:assert/strict');
const AudioTimeline = require('../src/main/resources/static/audio-timeline.js');

class FakeSource {
  constructor(context) {
    this.context = context;
    this.buffer = null;
    this.onended = null;
    this.when = null;
    this.stopped = false;
  }
  connect() {}
  start(when) {
    this.when = when;
    this.context.startedSources.push(this);
  }
  stop() { this.stopped = true; }
}

class FakeAudioContext {
  constructor() {
    this.createdAt = Date.now();
    this.sampleRate = 48000;
    this.destination = {};
    this.state = 'running';
    this.startedSources = [];
  }
  get currentTime() { return (Date.now() - this.createdAt) / 1000; }
  resume() { return Promise.resolve(); }
  createBuffer(_channels, length, sampleRate) { return { duration: length / sampleRate }; }
  createBufferSource() { return new FakeSource(this); }
  decodeAudioData(arrayBuffer) {
    const payload = Buffer.from(arrayBuffer).toString('utf8');
    const match = /^delay=(\\d+);duration=([0-9.]+)$/.exec(payload);
    if (!match) return Promise.reject(new Error('Invalid simulated audio payload: ' + payload));
    const delayMs = Number(match[1]);
    const duration = Number(match[2]);
    return new Promise(resolve => setTimeout(() => resolve({ duration }), delayMs));
  }
}

const pagePath = path.join(__dirname, '../src/main/resources/static/zoomMeetingMockPage.html');
const page = fs.readFileSync(pagePath, 'utf8');
const schedulerStart = page.indexOf('  let audioCtx = null;');
const schedulerEnd = page.indexOf('  /**\\n   * 🔎 把 LLM 返回', schedulerStart);
if (schedulerStart < 0 || schedulerEnd < 0) {
  throw new Error('Could not locate the production audio scheduler block in zoomMeetingMockPage.html');
}
const productionScheduler = page.slice(schedulerStart, schedulerEnd);

function createSchedulerHarness() {
  const sandbox = {
    window: { AudioTimeline, AudioContext: FakeAudioContext },
    AudioTimeline,
    atob,
    Buffer,
    Date,
    Map,
    Uint8Array,
    Number,
    Math,
    console: { log() {}, warn() {}, error() {} },
    setTimeout,
    setMainSpeaker() {},
    showToast() {},
    WebSocket: { OPEN: 1 },
    socket: null
  };
  vm.createContext(sandbox);
  const expose = '\\n;globalThis.__schedulerTest = { tracks, trackOrder, ensureAudioCtx, beginUtterance, pushAudioChunk, endUtterance };';
  vm.runInContext(productionScheduler + expose, sandbox, { filename: 'zoomMeetingMockPage.audio-scheduler.js' });
  return sandbox.__schedulerTest;
}

function fakeAudio(delayMs, durationSeconds) {
  return Buffer.from(`delay=${delayMs};duration=${durationSeconds}`).toString('base64');
}
function wait(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

test('production scheduler serializes delayed decodes without collapsing three speakers', async () => {
  const scheduler = createSchedulerHarness();

  // Same WebSocket order as AudioHandler: BEGIN -> CHUNK -> END for each utterance.
  scheduler.beginUtterance('Alice', 0, 'Alice first');
  scheduler.pushAudioChunk('Alice', 0, fakeAudio(140, 3.0));
  scheduler.endUtterance('Alice', 1);

  scheduler.beginUtterance('Bob', 3200, 'Bob second');
  scheduler.pushAudioChunk('Bob', 0, fakeAudio(10, 2.5));
  scheduler.endUtterance('Bob', 1);

  scheduler.beginUtterance('Charlie', 2700, 'Charlie third');
  scheduler.pushAudioChunk('Charlie', 0, fakeAudio(5, 2.0));
  scheduler.endUtterance('Charlie', 1);

  await wait(220);
  const tracks = [...scheduler.tracks.values()];
  const audioSources = scheduler.ensureAudioCtx().startedSources
    .filter(source => source.buffer && source.buffer.duration > 0.01);

  assert.equal(audioSources.length, 3, 'each utterance should produce one scheduled audio source');
  assert.equal(tracks.length, 3);
  for (let i = 1; i < tracks.length; i++) {
    const overlapSeconds = tracks[i - 1].endAt - tracks[i].startAt;
    assert.ok(overlapSeconds <= 0.100001,
      `${tracks[i - 1].speaker}/${tracks[i].speaker} overlapped by ${overlapSeconds}s`);
    assert.ok(tracks[i].startAt > tracks[i - 1].startAt,
      `${tracks[i].speaker} should not start with ${tracks[i - 1].speaker}`);
  }
});

test('production scheduler preserves an intentional 100ms tail interruption', async () => {
  const scheduler = createSchedulerHarness();
  scheduler.beginUtterance('Alice', 0, '');
  scheduler.pushAudioChunk('Alice', 0, fakeAudio(10, 3.0));
  scheduler.endUtterance('Alice', 1);

  scheduler.beginUtterance('Bob', 2900, '');
  scheduler.pushAudioChunk('Bob', 0, fakeAudio(10, 2.0));
  scheduler.endUtterance('Bob', 1);

  await wait(60);
  const [alice, bob] = [...scheduler.tracks.values()];
  const overlapSeconds = alice.endAt - bob.startAt;
  assert.ok(Math.abs(overlapSeconds - 0.1) < 0.005,
    `expected 100ms intentional overlap, got ${overlapSeconds}s`);
});

test('production scheduler keeps out-of-order decoded chunks in sequence order', async () => {
  const scheduler = createSchedulerHarness();
  scheduler.beginUtterance('Alice', 0, '');
  scheduler.pushAudioChunk('Alice', 1, fakeAudio(5, 0.75));
  scheduler.pushAudioChunk('Alice', 0, fakeAudio(40, 0.5));
  scheduler.endUtterance('Alice', 2);

  await wait(80);
  const alice = [...scheduler.tracks.values()][0];
  const audioSources = scheduler.ensureAudioCtx().startedSources
    .filter(source => source.buffer && source.buffer.duration > 0.01);
  assert.equal(audioSources.length, 2);
  assert.deepEqual(audioSources.map(source => source.__seq), [0, 1]);
  assert.ok(Math.abs(alice.endAt - (alice.startAt + 1.25)) < 0.01);
});
