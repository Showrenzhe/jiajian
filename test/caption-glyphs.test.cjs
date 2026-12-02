'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { postScriptName } = require('./fixtures.cjs');
const run = require('node:util').promisify(require('node:child_process').execFile);

const rare = ['龘', '靐', '𠮷'];
const fontFile = 'NotoSansCJKsc-Regular.otf';
const side = 384;

function environment(t, key, value) {
  const original = process.env[key];
  process.env[key] = value;
  t.after(() => {
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  });
}

async function sourceDirectory(t, scratch) {
  if (!process.env.T21_PACKAGED_RESOURCES) return path.join(__dirname, '..', 'src');
  const resources = await fs.realpath(process.env.T21_PACKAGED_RESOURCES);
  // Standard Node does not implement Electron's ASAR module loader. Extract the
  // packaged application code while resolving every runtime asset from resources.
  const archive = path.join(resources, 'app.asar');
  const asar = require('@electron/asar');
  const code = path.join(scratch, 'packaged');
  for (const entry of asar.listPackage(archive)) {
    const name = entry.replaceAll('\\', '/').replace(/^\//, '');
    if (!/^src\/[\w/-]+\.(?:js|cjs)$/.test(name)) continue;
    const dest = path.join(code, name);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, asar.extractFile(archive, path.normalize(name)));
  }
  const old = process.resourcesPath;
  process.resourcesPath = resources;
  t.after(() => {
    if (old === undefined) delete process.resourcesPath;
    else process.resourcesPath = old;
  });
  for (const tool of ['ffmpeg', 'ffprobe']) {
    const binary = path.join(resources, 'tools', 'ffmpeg-8.0-full_build', 'bin', tool + '.exe');
    await fs.access(binary);
    environment(t, 'JIAJIAN_' + tool.toUpperCase(), binary);
  }
  return path.join(code, 'src');
}

// Normalize the tight ink bounds. libass and a direct FreeType draw can differ
// slightly in hinting, subpixel position and effective em size.
function shape(frame) {
  assert.equal(frame.length, side * side);
  let x0 = side,
    x1 = -1,
    y0 = side,
    y1 = -1;
  for (let i = 0; i < frame.length; i++) {
    if (frame[i] < 110) continue;
    const x = i % side,
      y = Math.floor(i / side);
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  assert.ok(x1 - x0 > 15 && y1 - y0 > 15, 'missing or tiny glyph ink');
  const bins = 20,
    samples = new Uint32Array(bins * bins),
    ink = new Float64Array(samples.length);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = Math.floor(((y - y0) * bins) / (y1 - y0 + 1)) * bins + Math.floor(((x - x0) * bins) / (x1 - x0 + 1));
      samples[i]++;
      ink[i] += frame[y * side + x] / 255;
    }
  }
  return ink.map((v, i) => v / (samples[i] || 1));
}

function distance(a, b) {
  return a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / a.length;
}

async function scratchDirectory(t) {
  const parent = await fs.realpath(os.tmpdir());
  const temp = await fs.mkdtemp(path.join(parent, 'jiajian-glyphs-'));
  t.after(async () => {
    const actual = await fs.realpath(temp);
    assert.equal(path.dirname(actual), parent);
    assert.ok(path.basename(actual).startsWith('jiajian-glyphs-'));
    await fs.rm(actual, { recursive: true, force: true });
  });
  return temp;
}

test('真实成片的龘、靐、𠮷命中随包回退字体，逐字匹配该字体且区别于缺字框', async (t) => {
  const temp = await scratchDirectory(t);
  const src = await sourceDirectory(t, temp);
  const { mediaTool } = require(path.join(src, 'media-tool.cjs'));
  const { inspectAsset, planMontage, exportBatch } = require(path.join(src, 'media.cjs'));
  const { captionFontRuns } = require(path.join(src, 'caption-fonts.cjs'));
  const vendorPath = require(path.join(src, 'vendor-path.cjs'));
  const fonts = vendorPath('fonts', 'families');
  if (process.env.T21_PACKAGED_RESOURCES) {
    assert.equal(
      await fs.realpath(fonts),
      await fs.realpath(path.join(process.resourcesPath, 'vendor', 'fonts', 'families')),
    );
  }
  for (const glyph of rare) assert.deepEqual(captionFontRuns(glyph, 'arial'), [{ text: glyph, fallback: true }]);
  assert.deepEqual(captionFontRuns('A', 'arial'), [{ text: 'A', fallback: false }]);
  const ffmpeg = mediaTool('ffmpeg');
  const exec = async (args, opts = {}) =>
    (
      await run(ffmpeg, ['-hide_banner', '-nostdin', ...args], {
        encoding: 'buffer',
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
        timeout: 30000,
        ...opts,
      })
    ).stdout;
  const black = path.join(temp, 'black.mp4');
  await exec(['-f', 'lavfi', '-i', 'color=black:s=384x384:r=24:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', black]);
  const catalog = new Map([['black', await inspectAsset(black, 'video')]]);
  const cues = rare.map((text, i) => ({ text, start: 1000 * i, end: 1000 * (i + 1) }));
  const [plan] = planMontage(
    {
      shots: [[{ id: 'black', start: 0, end: 3 }]],
      count: 1,
      ratio: '1:1',
      resolution: 720,
      fps: 24,
      fit: 'fill',
      keepAudio: false,
      useOriginal: true,
      useMirrors: false,
      unordered: false,
      musicIds: [],
      timelineCaptions: { name: '测试字形', cues },
      subtitleStyle: {
        font: 'arial',
        size: 72,
        outlineWidth: 0,
        position: 'middle',
        layout: { mode: 'auto', safeArea: true },
      },
    },
    catalog,
  );
  assert.deepEqual(
    plan.subtitles.cues.map((c) => c.text),
    rare,
  );
  const report = path.join(temp, 'font-select.log');
  const escapedReport = report.replaceAll('\\', '/').replaceAll(':', '\\:').replaceAll('%', '%%');
  const priorReport = process.env.FFREPORT;
  const result = await (async () => {
    try {
      process.env.FFREPORT = 'level=40:file=' + escapedReport;
      return await exportBatch([{ ...plan, size: [side, side] }], temp);
    } finally {
      if (priorReport === undefined) delete process.env.FFREPORT;
      else process.env.FFREPORT = priorReport;
    }
  })();
  assert.deepEqual(result.failures, []);
  const log = await fs.readFile(report, 'utf8');
  const selected = log
    .split(/\r?\n/)
    .find((s) => /fontselect: \(Noto Sans CJK SC.* -> .*NotoSansCJKsc-Regular/i.test(s));
  assert.ok(selected, 'final encode must select Noto Sans CJK SC');
  assert.match(log, /Loading font file.*NotoSansCJKsc-Regular\.otf/i);
  assert.doesNotMatch(log, /failed to find any fallback|glyph 0x[\da-f]+ not found/i);
  const raw = ['-frames:v', '1', '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'];
  const film = result.results[0].path;
  const observed = [];
  for (const [i] of rare.entries()) {
    observed.push(shape(await exec(['-ss', String(i + 0.5), '-i', film, ...raw])));
  }
  const expected = [];
  // U+10FFFD is a private-use code point absent from this OTF. Direct drawtext
  // with fontfile produces its real .notdef outline, independent of libass.
  for (const glyph of [...rare, '\u{10fffd}']) {
    const filter = 'drawtext=fontfile=' + fontFile + ':text=' + glyph + ':fontsize=72:fontcolor=white:x=100:y=100';
    expected.push(
      shape(await exec(['-f', 'lavfi', '-i', 'color=black:s=384x384', '-vf', filter, ...raw], { cwd: fonts })),
    );
  }
  for (const [i, glyph] of rare.entries()) {
    const scores = expected.map((reference) => distance(observed[i], reference));
    const alternate = Math.min(...scores.filter((_, j) => j !== i));
    t.diagnostic(
      glyph +
        ' 匹配距离 ' +
        scores[i].toFixed(3) +
        '，最近异字 ' +
        alternate.toFixed(3) +
        '，缺字框 ' +
        scores[3].toFixed(3),
    );
    assert.ok(scores[i] < 0.14 && alternate > scores[i] + 0.05, glyph + ' shape scores: ' + scores.join(', '));
  }
  t.diagnostic(selected.slice(selected.indexOf('fontselect:')));
});

test('内置字幕字体逐款进入样式预览和 MP4，保存的 ID 指向真实字体文件', async (t) => {
  const temp = await scratchDirectory(t);
  const src = await sourceDirectory(t,temp);
  const fonts = require(path.join(src,'ui','bundled-caption-fonts.js'));
  const vendorPath = require(path.join(src,'vendor-path.cjs'));
  const {captionFontRuns} = require(path.join(src,'caption-fonts.cjs'));
  const {inspectAsset,planMontage,exportBatch,previewSubtitleStyle,normalizeSubtitleStyle} = require(path.join(src,'media.cjs'));
  const ffmpeg = require(path.join(src,'media-tool.cjs')).mediaTool('ffmpeg');
  const execute = async (args) => (await run(ffmpeg,['-hide_banner','-nostdin','-loglevel','error',...args],
    {encoding:'buffer',windowsHide:true,maxBuffer:2*1024*1024,timeout:30000})).stdout;
  const black = path.join(temp,'black.mp4');
  await execute(['-f','lavfi','-i','color=black:s=384x384:r=24:d=1','-c:v','libx264','-pix_fmt','yuv420p',black]);
  const catalog = new Map([['black',await inspectAsset(black,'video')]]);
  assert.equal(new Set(fonts.map(font=>font.id)).size,fonts.length);
  assert.throws(()=>normalizeSubtitleStyle({font:'../../arbitrary.ttf'}),/字体/);
  for (const font of fonts) {
    await t.test(font.label, async (t) => {
      const expected = postScriptName(await fs.readFile(vendorPath('fonts','families',font.file)));
      const cue = {start:0,end:1000,text:'A中𠮷'};
      const runs = captionFontRuns(cue.text,font.id);
      assert.ok(runs.some(run=>!run.fallback && run.text.includes(font.script === 'latin' ? 'A' : '中')));
      if (font.script === 'latin') assert.ok(runs.some(run=>run.fallback && run.text.includes('中')));
      const style = normalizeSubtitleStyle({font:font.id,size:64,position:'middle',outlineWidth:0,
        layout:{mode:'auto',safeArea:true}});
      const [plan] = planMontage({shots:[[{id:'black',start:0,end:1}]],count:1,ratio:'1:1',resolution:720,
        fps:24,fit:'fill',keepAudio:false,useOriginal:true,useMirrors:false,unordered:false,musicIds:[],
        timelineCaptions:{name:'字形',cues:[cue]},subtitleStyle:style},catalog);
      const report = path.join(temp,font.id+'.log');
      const escaped = report.replaceAll('\\','/').replaceAll(':','\\:').replaceAll('%','%%');
      const preview = path.join(temp,font.id+'.png');
      let film;
      for (const mode of ['legacy','auto','export']) {
        const priorReport = process.env.FFREPORT;
        try {
          process.env.FFREPORT = 'level=40:file='+escaped;
          if (mode === 'export') {
            const batch = await exportBatch([plan],temp);
            assert.deepEqual(batch.failures,[]);
            film = batch.results[0].path;
          } else {
            const png = await previewSubtitleStyle({ratio:'1:1',cue,style:{...style,layout:{mode}}});
            await fs.writeFile(preview,png);
          }
        } finally {
          if (priorReport === undefined) delete process.env.FFREPORT;
          else process.env.FFREPORT = priorReport;
        }
        const log = await fs.readFile(report,'utf8');
        const selected = log.split(/\r?\n/).filter(line=>line.includes('fontselect:'));
        assert.ok(selected.some(line=>line.includes('('+font.family+',') && line.endsWith(', '+expected)),
          mode+' '+selected.join('\n'));
        if (runs.some(run=>run.fallback)) assert.ok(selected.some(line=>line.includes('(Noto Sans CJK SC,')),mode+' fallback');
      }
      const raw = ['-frames:v','1','-pix_fmt','gray','-f','rawvideo','pipe:1'];
      const exported = await execute(['-ss','0.5','-i',film,'-vf','scale=384:384',...raw]);
      // With white ink on transparency the PNG's alpha channel describes the visible strokes.
      const shown = await execute(['-i',preview,'-vf','alphaextract,scale=384:384',...raw]);
      const ink = shown.reduce((sum,v)=>sum+v,0);
      const error = exported.reduce((sum,v,i)=>sum+Math.abs(v-shown[i]),0);
      assert.ok(ink>100000 && error/ink<.06, '预览与成片字形应一致 '+(error/ink).toFixed(3));
      t.diagnostic(expected);
    });
  }
});
