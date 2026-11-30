'use strict';

(() => {
  const presets = Object.freeze({
    project: { label: '沿用工程' },
    portrait1080: { label: '竖屏 1080p', size: [1080, 1920], ratio: '9:16', fps: 30, bitrate: 8 },
    landscape1080: { label: '横屏 1080p', size: [1920, 1080], ratio: '16:9', fps: 30, bitrate: 8 },
    landscape4k: { label: '横屏 4K', size: [3840, 2160], ratio: '16:9', fps: 30, bitrate: 32 },
    square1080: { label: '方形 1080p', size: [1080, 1080], ratio: '1:1', fps: 30, bitrate: 6 },
  });
  if (typeof module !== 'undefined') module.exports = presets;
  else window.exportFormats = presets;
})();
