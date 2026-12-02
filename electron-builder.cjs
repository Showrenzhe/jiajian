'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { releaseConfig } = require('./src/update-feed.cjs');
const captionFonts = require('./src/ui/bundled-caption-fonts.js');

const ffmpegDirectory = 'tools/ffmpeg-8.0-full_build';
const ffmpegFiles = ['bin/ffmpeg.exe', 'bin/ffprobe.exe', 'LICENSE', 'README.txt'];

module.exports = {
  appId: 'io.github.showrenzhe.jiajian',
  files: ['src/**/*', '!src/native/**/*', 'package.json'],
  extraResources: [
    { from: 'vendor', to: 'vendor' },
    { from: 'tools/project-thumbnail/ProjectThumbnail.dll', to: 'ProjectThumbnail.dll' },
    { from: ffmpegDirectory, to: ffmpegDirectory, filter: ffmpegFiles },
  ],
  beforePack: async ({ packager }) => {
    execFileSync('cmd.exe', ['/d', '/c', 'scripts\\build-thumbnail.cmd'], {cwd: packager.projectDir, stdio: 'inherit'});
    // electron-builder can skip absent extraResources and still produce an installer.
    for (const file of ffmpegFiles) {
      await fs.access(path.join(packager.projectDir, ffmpegDirectory, file));
    }
  },
  afterPack: async ({ appOutDir, packager }) => {
    const fonts = path.join(appOutDir, 'resources', 'vendor', 'fonts');
    for (const [file, digest] of [
      ['families/NotoSansCJKsc-Regular.otf', '2c76254f6fc379fddfce0a7e84fb5385bb135d3e399294f6eeb6680d0365b74b'],
      ['OFL.txt', '6a73f9541c2de74158c0e7cf6b0a58ef774f5a780bf191f2d7ec9cc53efe2bf2'],
    ]) {
      const contents = await fs.readFile(path.join(fonts, file));
      if (createHash('sha256').update(contents).digest('hex') !== digest) throw Error('字幕字体资源校验失败 ' + file);
    }
    const sourceFonts = path.join(packager.projectDir, 'vendor', 'fonts');
    for (const { file, license } of captionFonts) {
      for (const resource of [path.join('families', file), path.join('licenses', license)]) {
        const [original, packed] = await Promise.all([
          fs.readFile(path.join(sourceFonts, resource)),
          fs.readFile(path.join(fonts, resource)),
        ]);
        if (!packed.length || !packed.equals(original)) throw Error('字幕字体资源校验失败 ' + resource);
      }
    }
    const executable = path.join(appOutDir, packager.appInfo.productFilename + '.exe');
    execFileSync(executable, ['--no-global-search-paths', require.resolve('./scripts/verify-packaged-updater.cjs')], {
      cwd: appOutDir, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '' },
      stdio: 'inherit', windowsHide: true, timeout: 30_000,
    });
  },
  win: { target: ['nsis'], icon: 'src/ui/assets/jiajian-logo.ico' },
  nsis: {
    oneClick: true,
    perMachine: false,
    deleteAppDataOnUninstall: false,
    include: 'scripts/windows-installer.nsh',
    uninstallDisplayName: '${productName}',
    artifactName: 'Jiajian-Setup-${version}-${arch}.${ext}',
  },
  publish: releaseConfig(require('./package.json').version),
};
