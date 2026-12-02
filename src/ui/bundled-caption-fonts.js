'use strict';

(() => {
  // IDs are saved in projects and personal presets. The libass family for a
  // specific weight may need the full face name to distinguish installed weights.
  const fonts = [
    { id: 'source-han-sans-cn-medium', label: '思源黑体 Medium', family: 'Source Han Sans CN Medium', file: 'SourceHanSansCN-Medium.otf', license: 'SourceHanSans-OFL.txt', weight: 500 },
    { id: 'lxgw-wenkai', label: '霞鹜文楷', family: 'LXGW WenKai', file: 'LXGWWenKai-Regular.ttf', license: 'LXGWWenKai-OFL.txt' },
    { id: 'zcool-kuaile', label: '站酷快乐体', family: 'ZCOOL KuaiLe', file: 'ZCOOLKuaiLe-Regular.ttf', license: 'ZCOOLKuaiLe-OFL.txt' },
    { id: 'long-cang', label: '龙藏体', family: 'Long Cang', file: 'LongCang-Regular.ttf', license: 'LongCang-OFL.txt' },
    { id: 'smiley-sans-oblique', label: '得意黑（斜体）', family: 'Smiley Sans Oblique', file: 'SmileySans-Oblique.ttf', license: 'SmileySans-OFL.txt', style: 'oblique' },
    { id: 'source-han-serif-cn-heavy', label: '思源宋体（特粗）', family: 'Source Han Serif CN Heavy', file: 'SourceHanSerifCN-Heavy.otf', license: 'SourceHanSerif-OFL.txt', weight: 900 },
    { id: 'douyin-sans-bold', label: '抖音美好体（粗体）', family: 'DouyinSans Bold', file: 'DouyinSansBold.ttf', license: 'DouyinSans-OFL.txt' },
    { id: 'sigmar-one', label: 'Sigmar One', family: 'Sigmar One', file: 'SigmarOne-Regular.ttf', license: 'SigmarOne-OFL.txt', script: 'latin' },
    { id: 'amatic-sc-bold', label: 'Amatic SC Bold', family: 'Amatic SC Bold', file: 'AmaticSC-Bold.ttf', license: 'AmaticSC-OFL.txt', script: 'latin', weight: 700 },
    { id: 'anton', label: 'Anton', family: 'Anton', file: 'Anton-Regular.ttf', license: 'Anton-OFL.txt', script: 'latin' },
    { id: 'corben-bold', label: 'Corben Bold', family: 'Corben Bold', file: 'Corben-Bold.ttf', license: 'Corben-OFL.txt', script: 'latin', weight: 700 },
    { id: 'alfa-slab-one', label: 'Alfa Slab One', family: 'Alfa Slab One', file: 'AlfaSlabOne-Regular.ttf', license: 'AlfaSlabOne-OFL.txt', script: 'latin' },
    { id: 'coiny', label: 'Coiny', family: 'Coiny', file: 'Coiny-Regular.ttf', license: 'Coiny-OFL.txt', script: 'latin' },
    { id: 'montserrat-bold', label: 'Montserrat Bold', family: 'Montserrat-Bold', file: 'Montserrat-Bold.otf', license: 'Montserrat-OFL.txt', script: 'latin', weight: 700 },
    { id: 'dynapuff-semibold', label: 'DynaPuff SemiBold', family: 'DynaPuff SemiBold', file: 'DynaPuff-SemiBold.ttf', license: 'DynaPuff-OFL.txt', script: 'latin', weight: 600 },
    { id: 'stilu', label: 'Stilu', family: 'Stilu', file: 'Stilu-Regular.otf', license: 'Stilu-OFL.rtf', script: 'latin' },
  ];
  if (typeof module === 'object' && module.exports) module.exports = fonts;
  else window.bundledCaptionFonts = fonts;
})();
