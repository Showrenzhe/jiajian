'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { layoutCues, normalizeLayout, autoDefaults, legacyDefaults, groupByShot } = require('../src/ui/caption-layout.js');

const caption = (text, start = 0, end = 3000, extra = {}) => ({ text, start, end, ...extra });
const narrow = { layout: { columns: 8 } };
const continuous = (text) => text.replace(/\s/gu, '');
const lines = (pages) => pages.flatMap((page) => page.text.split('\n'));
const glyphs = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' });

test('分镜切点属于下一镜，跨镜字幕和不同源轨各自分组', () => {
  const cues = [
    caption('第一镜', 0, 800),
    caption('第二镜', 800, 1300),
    caption('跨镜', 500, 801),
    caption('另一轨', 0, 800, { group: '口播' }),
  ];
  assert.deepEqual(
    groupByShot(cues, [800, 1750]).map((c) => c.group),
    ['/0/0', '/1/1', '/0/1', '口播/0/0'],
  );
});

for (const [label, text, protectedText] of [
  ['英文品牌和型号', '新款手机 iPhone 16 配件今天上架了', 'iPhone 16'],
  ['带连字符的型号', '这是新款 XPS-13 购买之前看看', 'XPS-13'],
  ['小数和倍数', '打发以后大约有 3.5 倍体积', '3.5 倍'],
  ['数字和中文单位', '倒进量杯里 350 毫升就够了', '350 毫升'],
  ['千分位小数和币值', '总价格大约是 12,345.56 元左右', '12,345.56 元'],
  ['百分数', '这批原料达到 99.9% 纯度', '99.9%'],
  ['英文词', '把那个 presentation 发给同事', 'presentation'],
  ['英文所有格', "试试这款 children's 雨衣", "children's"],
  ['中文成组引号', '她说今天我们《一起出发》吧', '《一'],
  ['闭合引号和标点', '大家一起说：“好！”然后出发。', '好！”'],
  ['日期', '就定在 2026-11-29 当天开门', '2026-11-29'],
  ['拉丁组合字符', '今天试一下咖啡 e\u0301 的味道', 'e\u0301'],
  ['带重音的拉丁词', '原文使用 nai\u0308veté 这个词', 'nai\u0308veté'],
  ['扩展汉字', '一个常用字和𠮷在这里一起出现', '𠮷'],
  ['带肤色的职业表情', '动画师设计了一位👩🏽‍🚀角色', '👩🏽‍🚀'],
  ['国旗', '请看看活动现场🇨🇳旗帜飘扬', '🇨🇳'],
  ['数字温度', '加热温度达到 185 °C 时关火', '185 °C'],
]) {
  test(label + '在分页和换行时保持完整', () => {
    const pages = layoutCues([caption(text)], narrow);
    assert.ok(lines(pages).some((line) => line.includes(protectedText)));
    assert.equal(continuous(lines(pages).join('')), continuous(text));
    assert.ok(pages.every((page) => page.text.split('\n').length <= 2));
    assert.ok(
      lines(pages)
        .slice(1)
        .every((line) => !/^[。，、；？！：）》”]/u.test(line)),
    );
  });
}

for (const [label, text] of [
  ['逗号', '春天到了花儿开，大家纷纷出门散步'],
  ['句号', '炉子里面在加热。接下来准备晚餐'],
  ['顿号', '请准备油和醋、糖和盐，还有清水'],
  ['叹号', '我们终于到了！等你们来一起玩'],
  ['问号', '这是什么颜色？等会儿再仔细看看'],
  ['冒号', '今天的菜单包括：米饭和青菜，还有鸡蛋'],
  ['孤字', '甲乙丙丁戊己庚辛壬'],
  ['超长句', '晴天我们去郊外看风景，雨天我们坐在屋里读书。'.repeat(8)],
]) {
  test(label + '不会单独落在下一行', () => {
    const pages = layoutCues([caption(text, 0, 15000)], narrow);
    assert.ok(lines(pages).every((line) => !/^[。，、；？！：]/u.test(line)));
    assert.ok(lines(pages).every((line) => [...glyphs.segment(line)].length >= 2));
    assert.equal(continuous(lines(pages).join('')), continuous(text));
  });
}

for (const [label, ratio, text, count] of [
  ['竖屏十四字', '9:16', '我'.repeat(14), 1],
  ['竖屏十五字', '9:16', '我'.repeat(15), 2],
  ['方形十五字', '1:1', '我'.repeat(15), 1],
  ['方形十六字', '1:1', '我'.repeat(16), 2],
  ['横屏十六字', '16:9', '我'.repeat(16), 1],
  ['横屏十七字', '16:9', '我'.repeat(17), 2],
]) {
  test(label, () => assert.equal(lines(layoutCues([caption(text)], { ratio })).length, count));
}

for (const [label, cues, expected] of [
  ['短句并入下一条', [caption('好，', 0, 300), caption('开始。', 300, 1600)], ['好，开始。']],
  ['短句并入上一条', [caption('开始', 0, 1200), caption('吧。', 1200, 1550)], ['开始吧。']],
  ['跨静音间隔', [caption('好', 0, 300), caption('走', 350, 1500)], ['好', '走']],
  ['交叠字幕轨', [caption('走', 0, 300), caption('好', 200, 1000)], ['走', '好']],
  ['不同分镜', [caption('好', 0, 300, { group: 'A' }), caption('走', 300, 1500, { group: 'B' })], ['好', '走']],
  ['手工标记', [caption('好', 0, 300, { manual: true }), caption('走', 300, 1400)], ['好', '走']],
  ['手工换行', [caption('继续\n出发', 0, 300), caption('好', 300, 1400)], ['继续\n出发', '好']],
  ['英文词之间保留空格', [caption('Good', 0, 600), caption('morning', 600, 2000)], ['Good morning']],
  [
    '不扩散重点词到下一条',
    [caption('好', 0, 300, { highlights: [{ word: '好', color: '#ff0000' }] }), caption('好好读书', 300, 1500)],
    ['好', '好好读书'],
  ],
  ['连续三条', [caption('一', 40, 240), caption('二', 240, 500), caption('三', 500, 930)], ['一二三']],
]) {
  test(label + '遵循来源与手动边界', () => {
    const original = structuredClone(cues);
    const result = layoutCues(cues);
    assert.deepEqual(
      result.map((c) => c.text),
      expected,
    );
    assert.equal(result[0].start, original[0].start);
    assert.equal(result.at(-1).end, original.at(-1).end);
    assert.deepEqual(cues, original);
  });
}

for (const [label, cue, options, count] of [
  ['恰好上限', caption('准备出发。回家吃饭。', 500, 7000), {}, 1],
  ['超上限按语义分页', caption('准备出发。回家吃饭。', 500, 7100), {}, 2],
  [
    '按词时戳',
    caption('春天到了。准备出发。', 0, 10000, {
      words: [
        { text: '春天到了。', start: 0, end: 4200 },
        { text: '准备出发。', start: 4600, end: 10000 },
      ],
    }),
    {},
    2,
  ],
  ['按停顿', caption('风吹雨打春去秋来', 0, 10000, { pauses: [{ start: 4700, end: 4900 }] }), {}, 2],
  ['裁剪到有效范围', caption('开始', 100, 800), { start: 300, end: 601 }, 1],
  ['完全位于剪辑区外', caption('开始', 100, 800), { start: 800, end: 900 }, 0],
  ['极短孤句', caption('好', 40, 160), {}, 1],
  ['锁定显式换行', caption('第一行\n第二行', 150, 11150), {}, 1],
  ['原排版', caption('这是一句保持原时间和换行的长字幕', 150, 20150), { layout: legacyDefaults }, 1],
]) {
  test(label + '使用对应时间区间', () => {
    const result = layoutCues([cue], options);
    assert.equal(result.length, count);
    if (!count) return;
    assert.equal(result[0].start, Math.max(cue.start, options.start ?? 0));
    assert.equal(result.at(-1).end, Math.min(cue.end, options.end ?? Infinity));
    if (label === '按词时戳') assert.equal(result[0].end, 4400);
    if (label === '按停顿') assert.equal(result[0].end, 4800);
    if (count > 1)
      assert.ok(
        result.every(
          (page, i) =>
            page.end - page.start >= 800 && page.end - page.start <= 6500 && (!i || result[i - 1].end === page.start),
        ),
      );
    assert.equal(continuous(result.map((c) => c.text).join('')), continuous(cue.text));
  });
}

test('超宽重点词整词保留并提示，源数据不变', () => {
  const word = '守住成片里面的长重点词';
  const source = caption('今天' + word + '，出发。', 300, 3300, { highlights: [{ word, color: '#ffaa00' }] });
  const warnings = [];
  const result = layoutCues([source], { ...narrow, onWarning: (code) => warnings.push(code) });
  assert.ok(lines(result).some((line) => line.includes(word)));
  assert.ok(result.some((page) => page.highlights?.some((mark) => mark.word === word)));
  assert.deepEqual(warnings, ['wide']);
});

test('音频过密与页数上限分别保留完整字幕', () => {
  const source = caption('从开头说到最后别漏掉一句话。'.repeat(7), 321, 641);
  for (const maxCues of [2, 2000]) {
    const warnings = [];
    const result = layoutCues([source], { ...narrow, maxCues, onWarning: (code) => warnings.push(code) });
    assert.ok(warnings.includes('dense'));
    assert.ok(result.length <= maxCues);
    assert.equal(continuous(result.map((c) => c.text).join('')), continuous(source.text));
    assert.ok(result.every((page) => page.end > page.start && page.start >= 321 && page.end <= 641));
  }
});

test('字号、字距和描边缩减安全区内的可用字宽', () => {
  const source = caption('我'.repeat(15));
  const options = { layout: { columns: 32 }, ratio: '9:16', style: { size: 20, spacing: 0, outlineWidth: 0 } };
  assert.equal(lines(layoutCues([source], options)).length, 1);
  for (const style of [{ size: 22 }, { size: 20, spacing: 2 }, { size: 20, outlineWidth: 8 }]) {
    assert.ok(lines(layoutCues([source], { ...options, style })).length > 1);
  }
});

test('v8 及原排版默认值可重建，拒绝不支持的设置', () => {
  assert.deepEqual(normalizeLayout(undefined), autoDefaults);
  assert.deepEqual(normalizeLayout(undefined, legacyDefaults), legacyDefaults);
  assert.deepEqual(normalizeLayout({ mode: 'legacy' }), legacyDefaults);
  for (const value of [
    null,
    [],
    1,
    { mode: 'bad' },
    { columns: 7 },
    { columns: 33 },
    { columns: '14' },
    { columns: 9.5 },
    { safeArea: 1 },
  ])
    assert.throws(() => normalizeLayout(value), /字幕排版设置无效/);
});

test('生成的显示页只含本页的重点词，源词时间证据留在原句', () => {
  const source = caption('早春出门。傍晚到家。', 0, 9000, {
    words: [
      { text: '早春出门。', start: 0, end: 4000 },
      { text: '傍晚到家。', start: 4400, end: 9000 },
    ],
    highlights: [
      { word: '早春', color: '#ffaa00' },
      { word: '傍晚', color: '#bbffff' },
    ],
  });
  const pages = layoutCues([source]);
  assert.deepEqual(
    pages.map((p) => p.highlights.map((m) => m.word)),
    [['早春'], ['傍晚']],
  );
  assert.ok(pages.every((p) => !p.words));
  assert.equal(source.words.length, 2);
});
