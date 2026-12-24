/**
 * Node tests for the robustness fixes (docs/audits/robustness-audit.md):
 * memoized-promise eviction, timeouts, and the non-throwing EDL
 * request builder. Run with: npm run test:robustness
 * (tsc compiles the pure modules into tests/.build-robustness, then
 * node --test runs this file against the compiled JS.)
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  memoizedPromise,
  withTimeout,
  withInactivityTimeout,
  TimeoutError,
} = require('./.build-robustness/src/lib/asyncGuard.js');
const {
  emptyEdl,
  missingEdlTakeIds,
  tryEdlToCompositeRequest,
} = require('./.build-robustness/src/lib/edl.js');

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

test('memoizedPromise: success is cached, concurrent callers share', async () => {
  const cache = new Map();
  let calls = 0;
  const run = async () => {
    calls += 1;
    await delay(5);
    return 'done';
  };
  const [a, b] = await Promise.all([
    memoizedPromise(cache, 'k', run),
    memoizedPromise(cache, 'k', run),
  ]);
  assert.equal(a, 'done');
  assert.equal(b, 'done');
  assert.equal(calls, 1);
  assert.equal(await memoizedPromise(cache, 'k', run), 'done');
  assert.equal(calls, 1);
});

test('memoizedPromise: rejection evicts — next call retries, never a cached rejection', async () => {
  const cache = new Map();
  let calls = 0;
  const run = async () => {
    calls += 1;
    if (calls === 1) throw new Error('native boom');
    return 'recovered';
  };
  await assert.rejects(memoizedPromise(cache, 'k', run), /native boom/);
  assert.equal(cache.has('k'), false);
  assert.equal(await memoizedPromise(cache, 'k', run), 'recovered');
  assert.equal(calls, 2);
});

test('memoizedPromise: fallback resolves instead of rejecting, still evicts', async () => {
  const cache = new Map();
  let calls = 0;
  const run = async () => {
    calls += 1;
    if (calls < 3) throw new Error('transient');
    return 'real';
  };
  const opts = { fallback: () => 'original-uri' };
  assert.equal(await memoizedPromise(cache, 'k', run, opts), 'original-uri');
  assert.equal(cache.has('k'), false);
  assert.equal(await memoizedPromise(cache, 'k', run, opts), 'original-uri');
  assert.equal(await memoizedPromise(cache, 'k', run, opts), 'real');
  // Success now cached.
  assert.equal(await memoizedPromise(cache, 'k', run, opts), 'real');
  assert.equal(calls, 3);
});

test('memoizedPromise: shouldCache=false returns value but retries next time', async () => {
  const cache = new Map();
  let calls = 0;
  const run = async () => {
    calls += 1;
    return calls === 1 ? 'standin' : 'real';
  };
  const opts = { shouldCache: (v) => v !== 'standin' };
  assert.equal(await memoizedPromise(cache, 'k', run, opts), 'standin');
  assert.equal(cache.has('k'), false);
  assert.equal(await memoizedPromise(cache, 'k', run, opts), 'real');
  assert.equal(calls, 2);
});

test('withTimeout: settles in time, rejects after deadline, late rejection swallowed', async () => {
  assert.equal(await withTimeout(Promise.resolve(7), 1000), 7);
  await assert.rejects(withTimeout(delay(50), 10, 'Thing'), (e) => e instanceof TimeoutError);
  // Underlying promise rejecting AFTER the timeout must not become
  // an unhandled rejection (node --test would fail the run).
  const late = delay(20).then(() => {
    throw new Error('late boom');
  });
  await assert.rejects(withTimeout(late, 5, 'Thing'), TimeoutError);
  await delay(40);
  // Non-positive timeout disables the deadline.
  assert.equal(await withTimeout(delay(5).then(() => 'ok'), 0), 'ok');
});

test('withInactivityTimeout: touch() keeps slow-but-moving work alive', async () => {
  const slow = delay(60).then(() => 'downloaded');
  const guarded = withInactivityTimeout(slow, 30, 'Download');
  const toucher = setInterval(guarded.touch, 10);
  try {
    assert.equal(await guarded.promise, 'downloaded');
  } finally {
    clearInterval(toucher);
  }
  // No touches: hung work times out.
  const hung = withInactivityTimeout(delay(60), 15, 'Download');
  await assert.rejects(hung.promise, TimeoutError);
});

function edlWithSegments(takeIds) {
  const edl = emptyEdl(30);
  edl.segments = takeIds.map((takeId, i) => ({
    id: `seg-${i}`,
    takeId,
    timelineStartFrame: i * 30,
    sourceStartFrame: 0,
    durationFrames: 30,
  }));
  edl.totalFrames = takeIds.length * 30;
  edl.audio = { uri: 'file:///song.m4a', regionStartFrame: 0, volume: 1 };
  return edl;
}

test('missingEdlTakeIds: dedupes, segment order, empty when buildable', () => {
  const edl = edlWithSegments(['a', 'gone', 'b', 'gone', 'also-gone']);
  const uri = (id) => (id === 'a' || id === 'b' ? `file:///${id}.mov` : undefined);
  assert.deepEqual(missingEdlTakeIds(edl, uri), ['gone', 'also-gone']);
  assert.deepEqual(missingEdlTakeIds(edlWithSegments(['a']), uri), []);
});

test('tryEdlToCompositeRequest: missing take is a null request, never a throw', () => {
  const edl = edlWithSegments(['a', 'gone']);
  const uri = (id) => (id === 'a' ? 'file:///a.mov' : undefined);
  const result = tryEdlToCompositeRequest(edl, uri);
  assert.equal(result.request, null);
  assert.deepEqual(result.missingTakeIds, ['gone']);
});

test('tryEdlToCompositeRequest: buildable EDL returns the real request', () => {
  const edl = edlWithSegments(['a', 'b']);
  const result = tryEdlToCompositeRequest(edl, (id) => `file:///${id}.mov`);
  assert.deepEqual(result.missingTakeIds, []);
  assert.equal(result.request.clips.length, 2);
  assert.equal(result.request.clips[0].uri, 'file:///a.mov');
  assert.equal(result.request.audioUri, 'file:///song.m4a');
});
