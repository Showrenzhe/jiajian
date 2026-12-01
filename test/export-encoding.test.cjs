'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { applyExportPreset, EXPORT_PRESETS } = require('../src/export-presets.cjs');
const { encodeWithFallback, verifyFastStart } = require('../src/export-encoding.cjs');
const { planMontage, planExtraction, inspectAsset, renderExportFile, runTool } = require('../src/media.cjs');
const { mediaTool } = require('../src/media-tool.cjs');
const { measureMusicLoudness } = require('../src/music-loudness.cjs');
const { ffmpeg } = require('./fixtures.cjs');

const config = {
  shots: [[{ id: 'a', start: 0, end: 0.31 }], [{ id: 'a', start: 0.31, end: 0.87 }]],
  ratio: '16:9',
  resolution: 720,
  fps: 24,
  fit: 'fit',
  keepAudio: true,
  unordered: false,
  useOriginal: true,
  useMirrors: false,
  musicIds: [],
  count: 1,
};

test('presets use original adjacent cuts, nested clocks and unchanged chosen source ranges', () => {
  const [plan] = planMontage(config, new Map([['a', { kind: 'video', duration: 1 }]]));
  const updated = applyExportPreset(plan, 'portrait1080');
  assert.deepEqual(
    plan.clips.map((c) => c.outputFrames),
    [7, 14],
  );
  assert.deepEqual(
    updated.clips.map((c) => c.outputFrames),
    [9, 18],
  );
  assert.deepEqual(
    updated.clips.map((c) => [c.asset, c.start, c.duration]),
    plan.clips.map((c) => [c.asset, c.start, c.duration]),
  );
  assert.equal(updated.musicMix.normalizeLufs, -14);
  assert.equal(applyExportPreset(updated, { preset: 'portrait1080' }), updated);
  assert.equal(applyExportPreset(plan), plan);
  assert.throws(() => applyExportPreset(plan, 'wrong'), /预设/);
});

test('hardware fallback starts a new software render once and preserves independent failures and cancellation', async () => {
  const plan = { kind: 'montage' },
    encoder = 'h264_nvenc';
  for (const [stage, expected] of [
    ['probe', 'hardware-unavailable'],
    ['render', 'hardware-device-error'],
  ]) {
    const attempted = [];
    const result = await encodeWithFallback(
      plan,
      encoder,
      null,
      async () => {
        if (stage === 'probe') throw Error('unsupported');
      },
      async ({ exportEncoder }) => {
        attempted.push(exportEncoder);
        if (exportEncoder === encoder) throw Error('NVENC device lost');
        return { path: 'staged.mp4' };
      },
    );
    assert.equal(result.fallbackReason, expected);
    assert.deepEqual(attempted, stage === 'probe' ? ['libx264'] : [encoder, 'libx264']);
    assert.equal(result.actualEncoder, 'libx264');
  }
  for (const message of ['No space left on device', 'Invalid data found when processing input']) {
    let attempts = 0;
    await assert.rejects(
      encodeWithFallback(
        plan,
        encoder,
        null,
        async () => {},
        async () => {
          attempts++;
          throw Error(message);
        },
      ),
      new RegExp(message),
    );
    assert.equal(attempts, 1);
  }
  const controller = new AbortController();
  await assert.rejects(
    encodeWithFallback(
      plan,
      encoder,
      controller.signal,
      async () => {
        controller.abort();
        throw Error('device lost');
      },
      () => assert.fail('cancelled probe must stop before software retry'),
    ),
    { name: 'AbortError' },
  );
});

test('60 to 30 fps keeps attached captions, narration, music and graphics on the new shot edge', () => {
  const catalog = new Map([
    ['a', { kind: 'video', duration: 1 }],
    ['voice', { kind: 'audio', duration: 0.25 }],
  ]);
  const cue = { name: '字幕', cues: [{ start: 0, end: 180, text: '第二镜' }] };
  for (const layout of ['legacy', 'auto']) {
    const [original] = planMontage(
      {
        ...config,
        fps: 60,
        shots: [[{ id: 'a', start: 0, end: 0.315 }], [{ id: 'a', start: 0, end: 0.58, videoSubtitles: cue }]],
        narrationId: 'voice',
        wholeStartShots: [1],
        generatedCaptions: { voice: cue },
        musicIds: ['voice'],
        musicStartShot: 1,
        musicVolume: 30,
        subtitleStyle: { layout: { mode: layout } },
        packaging: {
          textMode: 'segmented',
          textGroups: [[[{ kind: 'text', text: '第一镜' }], [{ kind: 'text', text: '第二镜' }]]],
          global: [{ kind: 'text', text: '固定', start: 0.31, end: 0.4 }],
        },
      },
      catalog,
    );
    const adjusted = applyExportPreset(original, 'portrait1080');
    const edge = adjusted.clips[0].outputDuration;
    assert.equal(original.clips[0].outputFrames, 19);
    assert.equal(edge, 0.3);
    assert.equal(adjusted.voiceStart, edge);
    assert.equal(adjusted.musicStart, edge);
    assert.equal(adjusted.layers.find((layer) => layer.text === '第二镜').start, edge);
    assert.equal(adjusted.layers.find((layer) => layer.text === '固定').start, 0.31);
    for (const track of [adjusted.subtitles, adjusted.videoSubtitles])
      assert.ok(Math.abs(track.cues[0].start - edge * 1000) <= 1);
  }
});

test('three hardware failure paths and software keep preset dimensions, frame boundaries, loudness and fast start', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'jiajian-export-presets-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const source = path.join(directory, 'input.mp4');
  await ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'color=red:size=96x64:rate=24',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=500:sample_rate=48000',
    '-t',
    '1',
    '-c:v',
    'libx264',
    '-threads',
    '1',
    '-c:a',
    'aac',
    source,
  ]);
  const asset = await inspectAsset(source, 'video');
  const [plan] = planMontage(config, new Map([['a', asset]]));
  const diagnostics = require('../src/diagnostics.cjs').createDiagnostics(directory);
  const cases = {
    portrait1080: ['h264_nvenc', 'unavailable', 'hardware-unavailable'],
    landscape1080: ['h264_qsv', 'initialization', 'hardware-device-error'],
    square1080: ['h264_amf', 'midstream', 'hardware-device-error'],
  };
  for (const [key, value] of Object.entries(EXPORT_PRESETS)) {
    if (key === 'project') continue;
    const actual = applyExportPreset(plan, key);
    const file = path.join(directory, key + '.mp4');
    const [encoder, failure, reason] = cases[key] ?? ['libx264'];
    const attempts = [];
    const result = await encodeWithFallback(actual, encoder, null, async () => {
      if (failure === 'unavailable') throw Error('Unknown encoder h264_nvenc');
    }, async candidate => {
      attempts.push(candidate.exportEncoder);
      if (candidate.exportEncoder !== 'libx264') {
        if (failure === 'initialization') throw Error('h264_qsv: Error initializing the encoder');
        throw Error('h264_amf: SubmitInput failed: AMF_FAIL after frame 12');
      }
      return renderExportFile(candidate, file);
    });
    assert.deepEqual(attempts, failure && failure !== 'unavailable' ? [encoder, 'libx264'] : ['libx264']);
    assert.equal(result.fallbackReason, reason);
    assert.equal(result.actualEncoder, 'libx264');
    await verifyFastStart(file);
    const [stream] = JSON.parse(
      await runTool(mediaTool('ffprobe'), [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height,r_frame_rate,nb_frames',
        '-of',
        'json',
        file,
      ]),
    ).streams;
    assert.deepEqual([stream.width, stream.height], value.size);
    assert.equal(stream.r_frame_rate, '30/1');
    assert.equal(Number(stream.nb_frames), 27);
    const stats = await measureMusicLoudness(await inspectAsset(file, 'video'));
    assert.ok(Math.abs(stats.integratedLufs + 14) <= 1 && stats.truePeakDbtp <= -1, JSON.stringify(stats));
  }
  const logged = await diagnostics.snapshot({
    getVersion: () => 'test', getGPUInfo: async () => ({}), getGPUFeatureStatus: () => ({}),
  });
  assert.deepEqual(logged.events.filter(row => row.event === 'encoder-fallback')
    .map(row => [row.requestedEncoder, row.actualEncoder, row.fallbackReason]),
  Object.keys(EXPORT_PRESETS).filter(key => cases[key]).map(key => [cases[key][0], 'libx264', cases[key][2]]));
  const [extraction] = planExtraction(['a'], new Map([['a', asset]]));
  assert.equal(applyExportPreset(extraction, 'landscape4k'), extraction);
  assert.equal(
    (await renderExportFile(extraction, path.join(directory, 'audio.mp3'), { encoder: 'h264_nvenc' })).actualEncoder,
    'libmp3lame',
  );
  const silentFile = path.join(directory, 'silent-source.mp4');
  await ffmpeg(['-i', source, '-an', '-c:v', 'copy', silentFile]);
  const [silent] = planMontage(
    { ...config, shots: [[{ id: 'a', start: 0, end: 0.15 }]] },
    new Map([['a', await inspectAsset(silentFile, 'video')]]),
  );
  const quiet = await renderExportFile(applyExportPreset(silent, 'square1080'), path.join(directory, 'silent.mp4'));
  const silentOutput = await inspectAsset(quiet.path, 'video');
  assert.deepEqual([silentOutput.width, silentOutput.height], [1080, 1080]);
  assert.equal((await measureMusicLoudness(silentOutput)).truePeakDbtp, null);
  if (process.env.JIAJIAN_TEST_HARDWARE) {
    for (const encoder of process.env.JIAJIAN_TEST_HARDWARE.split(',')) {
      const [withCover] = planMontage(
        { ...config, cover: { mode: 'random', items: [] } },
        new Map([['a', await inspectAsset(source, 'video')]]),
      );
      const result = await renderExportFile(
        applyExportPreset(withCover, 'landscape1080'),
        path.join(directory, encoder + '.mp4'),
        { encoder },
      );
      t.diagnostic(encoder + ' => ' + result.actualEncoder + ' ' + (result.fallbackReason ?? ''));
      if (process.env.JIAJIAN_REQUIRE_ENCODER === encoder) assert.equal(result.actualEncoder, encoder);
    }
  }
});
