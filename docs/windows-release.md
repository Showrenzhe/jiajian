# Windows 版本发布

## 当前分发渠道

佳剪 Windows x64 公开安装版从 `Showrenzhe/jiajian` 的 GitHub Releases 获取更新。默认通道为「稳定」，可在设置的「软件更新与通道」中切换。[公开版本列表](https://github.com/Showrenzhe/jiajian/releases)

| 通道 | 发布标签 | 更新清单 | GitHub 发布标记 |
| --- | --- | --- | --- |
| 稳定 | `v主版本.次版本.修订号` | `latest.yml` | Latest |
| 预览 | `v主版本.次版本.修订号-preview.序号` | `preview.yml` | Pre-release |

稳定通道只接收正式版。预览通道允许接收预览版。切回稳定通道后，可等版本号高于当前预览版的正式版再更新。

### 检查更新

默认在每次启动时检查，持续运行期间每隔 24 小时可再检查。在「软件更新与通道」可改为「启动时及每 3 天」「启动时及每周」或「仅手动」。启用自动检查时，佳剪每小时判断一次是否到期，窗口重新获得焦点、电脑从睡眠恢复时也会判断。手动检查同样会重新计算间隔。

要手动检查，在标题栏打开「软件更新」，点「检查更新」或「再次检查」。发现新版后点「下载更新」，下载完成后点「保存并重启更新」。

### 从旧版升级

- 公开安装版 0.8.x 可从「软件更新」下载新版并保存草稿、重启安装。
- 已安装内部离线版 0.9.0 的同事，请保存草稿并退出佳剪，从公开发布页下载 `Jiajian-Setup-0.9.0-x64.exe`，手动覆盖安装一次。重开后从「最近草稿」继续编辑，后续版本可在应用内更新。[0.9.0 发布页](https://github.com/Showrenzhe/jiajian/releases/tag/v0.9.0)
- 从离线 ZIP 换用安装版时，先备份并迁移旧程序旁的 `run-data`。[从离线 ZIP 迁移](migration.md#从离线-zip-迁移)

## 关于代码签名

当前佳剪 Windows 安装包没有代码签名，Windows 无法通过签名确认发布者身份，首次安装可能出现「Windows 已保护你的电脑」的蓝色提示。内部同事在确认版本来自佳剪官方发布页、校验码相符且单位允许安装后，可点「更多信息 → 仍要运行」。对外发放或接入联网激活前，应重新评估是否申请代码签名。

采用下述流程发布的版本会附带 `SHA256SUMS.txt`。从同一版本的官方发布页取得清单和安装包，在下载目录运行下面的命令，把示例文件名换成实际文件名。找到清单中同名安装包的那一行，核对全部 64 位，忽略大小写。匹配表示下载内容与该清单记录的一致。若来源无法确认、清单缺失或校验不符，请先联系负责人。[同事首次安装指南](install-guide.md)

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath '.\Jiajian-Setup-版本号-x64.exe' | Select-Object -ExpandProperty Hash
```

## 构建与发布

1. 正式版的发布 PR 合入 `main`。独立预览版从正式基线建立 `release/preview` 分支，后续预览 PR 合入该分支。已合入 `main` 的提交也可发布预览版。在发布 PR 中核对 `package.json` 的版本及 `release-notes/v版本.md` 的更新说明，填写「自检结论」和「给负责人的结论」，等 Windows 检查通过再合并。
2. 在合入目标分支的发布提交上创建并推送对应标签。正式标签形如 `v0.9.0`，预览标签形如 `v0.9.1-preview.1`。Actions 核对标签与远程分支的提交关系，校验离线授权公钥，安装依赖，校验 FFmpeg 与许可，运行单元和更新测试，再生成并核对安装包。
3. 发布作业为 Windows x64 安装包、同名 `.blockmap` 和对应通道的 YAML 清单生成 `SHA256SUMS.txt`。草稿上传这三份文件及校验清单，共四份附件。全部附件的 SHA-256 与构建目录相符、发布正文与应用更新说明一致后，草稿转为公开版本。
4. 若上传中断，在 Actions 的「发布佳剪 Windows 版本」中选择同一标签重跑。手动重跑独立预览版时，将工作流分支设为 `release/preview`，输入原预览标签。脚本会续用草稿，发现额外附件时停止并要求核对。已公开的同版本重跑只复查发布记录。历史标签沿用该标签首次发布时的附件规则。

在 Windows 上可用 Node.js 24、Visual Studio C++ 构建工具和 Windows SDK 本地复核产物。若需自定义输出目录，在构建命令末尾追加 `"-c.directories.output=目录绝对路径"`，运行校验前再将 `$env:JIAJIAN_DIST_DIR` 设为同一目录。

```powershell
npm ci
./scripts/prepare-release-tools.ps1
npm test
npm run test:updates
./test/release-publish.test.ps1
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
node scripts/release-notes.cjs "v$version" "$env:TEMP/jiajian-notes.md"
npm run dist:win -- "-c.releaseInfo.releaseNotesFile=$env:TEMP/jiajian-notes.md"
node scripts/verify-release.cjs "$env:TEMP/jiajian-notes.md"
$dist = if ($env:JIAJIAN_DIST_DIR) { $env:JIAJIAN_DIST_DIR } else { 'dist' }
./scripts/release-assets.ps1 -Version $version -Dist $dist -WriteChecksums
```

## 升级验收

1. 正式版公开后，用 0.8.x 公开安装版打开「软件更新」，核对版本和更新说明，再下载。在重启安装前保存测试草稿，升级后核对版本号、素材和草稿。
2. 在此前使用离线版 0.9.0 的测试机上先保存草稿并退出，运行公开版同版本安装包覆盖一次，重开原工程。下一个版本公开后核实能在应用内检查并安装更新。
3. 发布预览版时，在低版本测试机分别检查两个通道。预览通道可收到对应预览版，稳定通道继续显示正式版。已安装预览版的用户可等版本更高的正式版，或备份工程后手动安装所需正式版。
4. 需要回退时，备份工程和素材，退出佳剪，从版本列表安装上一稳定版，再用升级前的工程副本检查画面与口播。

## 公开源码的合并检查

合入 `main` 前，作者完成自检，负责人按开发指南核对 PR 及两项必需检查。[合并规则](development.md#合并规则)

管理员可在临时 PR 中提交一个确定失败的测试，确认合并受阻。恢复测试后，等 `Windows / 单元与桌面冒烟` 和 `Windows / 大工程帧间隔` 都通过，再关闭演练 PR。

## 公开安装包检查记录

2026-11-24 检查了当日仍公开的十个 Windows x64 安装包。逐包核对发布清单的 SHA-256、解开安装包和 app.asar，检查自有源码及包清单中的常见密钥特征、内网 IPv4 地址，以及工程、证书、环境配置和常见测试媒体文件名。

| 版本 | 核对的自有文本文件数 | 规则命中 |
| --- | ---: | ---: |
| v0.8.9 | 94 | 0 |
| v0.8.8 | 94 | 0 |
| v0.8.7 | 94 | 0 |
| v0.8.6 | 94 | 0 |
| v0.8.5 | 94 | 0 |
| v0.8.4 | 94 | 0 |
| v0.8.3 | 93 | 0 |
| v0.8.2 | 84 | 0 |
| v0.8.1 | 83 | 0 |
| v0.8.0 | 83 | 0 |

范围包括当前可下载的安装包。该记录无法判断已下载副本的去向、历史已撤回附件或第三方二进制中的任意内容。

## 如何暂停某个版本的推送

### 稳定通道怎样找到最新版？

佳剪公开安装版 0.9.0 和 0.10.0 使用同一版更新器。每次成功检查时，更新器先读 GitHub 的公开版本列表，再向仓库的 `/releases/latest` 询问哪一个标签是最新正式版。例如返回 `v0.10.0` 时，它会读取该标签附件中的 `latest.yml`。佳剪核对清单里的版本号、标签和安装包文件名，版本高于本机才提示更新。若被选中的新版本缺少清单，稳定通道会报错。[最新版入口](https://github.com/Showrenzhe/jiajian/releases/latest) · [佳剪更新逻辑](../src/app-updates.cjs)

### 将 v0.10.0 标成预发布后，谁还能看到？

GitHub 的最新正式版排除预发布。修改生效后，下次成功检查的稳定通道会读取新的 Latest 所指版本。已经打开的窗口可能保留上次发现的更新，检查失败时也可能显示旧提示。已经标成预发布的版本仍有公开页面和手动下载链接。单改页面标记不会把 `v0.10.0` 变成佳剪预览通道识别的 `-preview.N` 标签。[GitHub 发布接口说明](https://docs.github.com/en/rest/releases/releases#get-the-latest-release)

### 隐藏或删除版本，下载好的安装包会怎样？

GitHub 的改动只影响后续在线检查或下载，电脑上已下载的文件仍在。佳剪关闭了自动下载和正常退出时自动安装。在当前会话已显示「已下载」的电脑上，「保存并重启更新」仍可启动本机安装包。请同事避开该按钮，保存工程并正常退出。重新打开后可再检查稳定通道。手工下载到文件夹的安装包也请先勿运行。

### 已经装了 0.10.0，怎样回到 0.9.0？

1. 保存工作并退出佳剪。先备份 `%APPDATA%\佳剪\run-data`、另存的工程、工程旁的素材库及源素材。保留当前 v8 工程副本，供以后用支持 v8 的版本打开。
2. 在官方 **v0.9.0** 页面下载 `Jiajian-Setup-0.9.0-x64.exe`，在同一个 Windows 账户中手动安装。佳剪的自动更新不会降级。[v0.9.0 发布页](https://github.com/Showrenzhe/jiajian/releases/tag/v0.9.0)
3. 打开 0.9.0 核对版本，从「打开工程」选择升级前用 0.9.0 保存的工程副本，或其首次覆盖保存时生成的备份，例如 `样片.pre-v8.jiajian`、`样片.jiajian.pre-v8/样片.jiajian`。本地草稿也可从升级前的备份恢复。核对画面与口播后再继续剪。0.9.0 无法读取 v8。如果只有在 0.10.0 新建或保存后的 v8 文件，需使用支持 v8 的版本继续编辑。[升级与回退](migration.md#更新与回退) · [旧工程备份与恢复](time-model.md#旧工程备份与恢复)

### 负责人怎样暂停 v0.10.0？

1. 先通知同事暂停「下载更新」及「保存并重启更新」。从仓库首页右侧进入 Releases，打开准备接替的正式版，确认它有安装包、同名差分文件及可下载的 `latest.yml`。2026-11-30 的只读核对中，Latest 为 v0.10.0，v0.9.0 的稳定清单可读且版本号正确。操作当天重新核对。[版本列表](https://github.com/Showrenzhe/jiajian/releases)
2. 负责人决定暂停后，使用有写入权限的账户，在 v0.10.0 旁点铅笔 **Edit**，勾选 **This is a pre-release**（预发布），点 **Update release** 保存。[GitHub 编辑发布说明](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository#editing-a-release)
3. 打开公开的「最新正式版」入口，确认落到准备接替的正式版。如果落点与预期不同，编辑预期的正式版，例如 v0.9.0，勾选 **Set as the latest release**，点 **Update release**，再验证一次。[最新正式版](https://github.com/Showrenzhe/jiajian/releases/latest)
4. 用公开安装版 0.9.0 的测试机正常退出、重开，选择「稳定」后点「检查更新」。若 Latest 已指向 0.9.0，预期显示「已是最新版本」。若检查报错或仍提示 0.10.0，保持暂停通知，再核对公开入口、清单及网络。实际切换后的线上结果须由负责人操作后确认。
