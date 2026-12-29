# Kitty Mobile 快速上手

[English](../README.md) · [Tailscale](#tailscale) · [固定域名与已有隧道](guide.md#cloudflare-tunnel) · [重装与卸载](#重装与卸载) · [参数](reference.md)

电脑需要 Linux 或 macOS（AMD64 或 ARM64）和 [Kitty](https://sw.kovidgoyal.net/kitty/)，移动设备支持 iPhone、iPad 或 Android 手机。手动安装和交给 Agent 二选一。

> **iOS 获取说明**：Kitty Mobile iOS（支持 iPhone 与 iPad）已在**非中国大陆区 App Store** 上架（一次性买断 **$4.99**，无订阅、免账号：[App Store 链接](https://apps.apple.com/app/id6847439976)），**暂未在中国大陆区 App Store 提供**。中国大陆 iOS 用户可使用非大陆区 Apple ID 购买，或通过下方[源码构建 / Expo Go](#手机配对)方式体验；Android 用户可直接从 [GitHub Releases](https://github.com/stonega/kitty-mobile/releases/latest) 下载免费 APK。

## 手动安装

在运行 Kitty 的电脑上用普通用户执行以下命令。**局域网和临时跨网访问都无需注册账号或购买域名。**

```sh
curl -fsSL https://raw.githubusercontent.com/stonega/kitty-mobile/main/scripts/install.sh | sh -s -- --setup
```

安装脚本会安装 `kitty-bridge` 并在当前终端运行 `kitty-bridge setup`（只有启用 Cloudflare 连接时才会按需下载 `cloudflared`）。全程使用 **↑/↓** 选择、**Enter** 确认，分 4 步完成配置。

1. **步骤 1 · Kitty：** 核对向导列出的 `kitty.conf` 改动，选择 **允许并继续**（可在这一步选择 **语言** 切换中英文）。如果设置可能冲突，向导会再次询问并默认选中 **取消设置**，选择 **确认覆盖** 才会覆盖同名设置。向导会先备份已有文件，再将列出的设置追加到末尾。完成后请重启 Kitty 使配置生效。
2. **步骤 2 · 连接配置：** 用 **↑/↓** 移动光标，按**空格**快速开关连接，按 **Enter** 进入该连接的编辑页修改端口或服务配置。**LAN · 同一 Wi-Fi** 排在首位并默认开启（仅限可信网络）。只用局域网时，保持远程连接关闭，选 **继续并确认 →** 即可。Tailscale 或 Cloudflare 命名隧道尚未就绪时，向导会引导完成服务配置。
3. **步骤 3 · 确认并应用：** 按手机优先顺序核对所有已启用的连接，选择 **保存并启动桥接**（运行中时为 **保存并重启桥接**）、**仅保存配置**，或选 **返回连接列表** 回到上一步修改。
4. **步骤 4 · 完成：** 桥接就绪后，向导会打印二维码和扫码说明并退出。Kitty 中的像素小猫会眨眼，其他终端显示字符二维码。用手机[扫码配对](#手机配对)后即可关闭设置终端。请勿分享二维码或包含它的终端记录。

安装脚本最后会显示安装目录（默认为 `~/.local/bin`）。如果该目录尚未加入 `PATH`，请在当前终端运行提示中的 `export` 命令，并将同一行加入 `~/.zshrc`（zsh）或 `~/.bashrc`（bash），这样新开的终端也能直接运行 `kitty-bridge`。

已安装时，直接运行 `~/.local/bin/kitty-bridge` 进入 **查看界面（View UI）**，运行 `~/.local/bin/kitty-bridge setup` 进入分步 **配置向导（Setup UI）**，运行 `~/.local/bin/kitty-bridge setup --dry-run` 可以只检查 Kitty 配置。

| 连接方式 | `setup` 向导 | 日常菜单 | 使用场景 |
| --- | --- | --- | --- |
| Tailscale | **1** | **4** | 需要 Tailscale 账号。手机和电脑都要安装 Tailscale 并接入同一私网。 |
| Cloudflare 固定域名 | **2** | **3** | 需要 Cloudflare 账号和托管在 Cloudflare 的域名。可以在向导中为[命名隧道](guide.md#cloudflare-tunnel)新建本地配置。 |
| Cloudflare 临时隧道 | **3** | **2** | 临时公网 HTTPS 地址，手机无需安装 VPN。如果地址变化且其他连接都不可用，请重新扫码更新。 |
| LAN · 同一 Wi-Fi | **4**（默认启用） | **1** | 可信局域网内通过 HTTP 直连。桥接会监听所有网络接口，请勿在路由器上开放此端口。 |

桥接运行时，在私密终端直接运行 `kitty-bridge` 进入查看界面，显示配对码、电脑名称、按手机优先顺序排列的连接状态、Kitty 套接字数量以及开机自启状态。按 **Enter** 打开 **↑/↓** 菜单（启停/重启桥接、运行配置向导、开机自启、切换语言、安装与维护），按**空格**隐藏/显示二维码，按 **Q** 退出（后台桥接继续运行）。

完成向导后，用 `kitty-bridge start` 按保存的设置启动后台桥接，`kitty-bridge restart` 重启，`kitty-bridge stop` 停止。重启临时隧道会获得新地址，直接运行 `kitty-bridge` 即可重新扫码。启停命令会一起管理当前令牌下保存的所有后台连接与已安装的用户自启服务。

使用日常菜单在前台运行桥接时，首次验证令牌成功后，二维码会自动隐藏。按 **P** 可再次显示或隐藏，按 **M** 确认停止共享并重新选择，按 **Q** 退出。选择界面里的 **P** 用于更改端口，**R** 用于重新检查环境。

使用本机客户端或自行管理代理时，在日常菜单按 **A** 打开**高级设置 → 仅限本机**。按 **P** 可修改端口，按 **Enter** 启动，按 **Esc** 返回。此模式只监听本机回环地址，不生成手机配对码。

[临时隧道](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)使用空闲的本机端口，跳过已有的 Cloudflare 隧道配置。任何知道公网地址的人都能访问该服务，控制终端仍需令牌。请勿分享二维码。只用局域网时，也可把安装参数改成 `--lan`，跳过 cloudflared 的安装。

固定域名模式会读取 `~/.cloudflared/config.yml` 或 `config.yaml`，查找指向 `http://127.0.0.1:8787` 或 `http://localhost:8787` 的域名。按 **P** 可以改成配置中使用的端口。已有配置会保留。没有配置文件时，可按提示创建隧道，选择「新建配置」，输入隧道 UUID 和域名。确认写入后，按提示在另一个终端创建所需的 DNS 记录。启动隧道后，所有转发规则都会生效。

如果后台已经运行新版桥接，日常菜单会标出「已在运行」。选择 **1** 通过局域网配对，或选择 **3** 通过已配置的固定域名配对。按 **Enter** 即可显示对应的配对码。这个页面一分钟后自动关闭，按 **Esc** 返回或按 **Q** 退出都会保留后台服务。仅监听本机的桥接无法用于局域网直连。

## Tailscale

1. 如果之前有其他隧道转发到 `8787`，请先停掉这些转发。已安装桥接时，直接运行 `~/.local/bin/kitty-bridge -tailscale`。也可以在 `setup` 向导中选择 **1** 或在日常菜单中选择 **4**。
2. 首次使用 [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) 时，按提示启用 [MagicDNS 和 HTTPS](https://tailscale.com/docs/how-to/set-up-https-certificates)，可能需要管理员批准。证书公开日志会记录设备完整域名，服务只对私网内有权限的设备开放。Linux 若提示权限不足，请检查 [Tailscale 操作员权限](https://tailscale.com/docs/reference/troubleshooting/linux/linux-operator-permission)，用普通用户运行桥接。
3. 按下方步骤[扫码配对](#手机配对)。二维码里的地址类似 `https://laptop.example.ts.net:8787`。保持两端 Tailscale 在线，关闭手机 Wi-Fi 并刷新会话，看到 `REMOTE` 即可。按 `Ctrl+C` 会同时停止桥接和本次转发。设备域名和端口不变时，重启后无需重新扫码。

- **从 Cloudflare 切换**时，在设置里编辑原服务器，再扫 Tailscale 二维码。如果没有自动同步，请确认 Tailscale 地址后点**测试并更新**。如果不希望回退到公网，请关闭「允许通过公网地址连接」。
- **需要开机自启**时，先完成配对并按 `Ctrl+C`，再运行 `~/.local/bin/kitty-bridge -install-service -tailscale`。查看[后台服务和自定义端口说明](reference.md#tailscale-serve)。
- **手机需要一直运行其他 VPN** 时，可以选择 Cloudflare。手机通常[只能同时启用一个 VPN](https://tailscale.com/docs/reference/faq/other-vpns)。
- **旧版桥接没有 `-tailscale`** 时，另开终端运行 `tailscale serve --https=8787 8787`，再用 `~/.local/bin/kitty-bridge -addr 127.0.0.1:8787 -public-url https://laptop.example.ts.net:8787` 配对，请把示例地址换成 Serve 输出的完整地址。

## 交给 Agent

把下面这段发给运行在电脑上的编程 Agent。需要远程访问时，把「仅局域网」改成「Tailscale」或「局域网和 Cloudflare Tunnel」。

```text
请在这台电脑上安装 https://github.com/stonega/kitty-mobile，仅局域网。
阅读 scripts/install.sh，检查系统和 Kitty 配置，用 --configure-kitty 安装。
只有我要求 Cloudflare 时才加 --with-cloudflared。选 Tailscale 时检查其 CLI，配对命令用 kitty-bridge -tailscale。
保留现有设置和会话，遇到冲突请说明。
用 ~/.local/bin/kitty-bridge -version 验证安装。不要启动服务或隧道，不要读取令牌或展示二维码。
最后告诉我是否要打开新的 Kitty 进程，并给出我在自己终端运行的配对命令。
```

在自己的终端执行 Agent 给出的启动命令。

## 手机配对

1. 在新的 Kitty 窗口中运行要共享的会话。如果修改配置后没有自动打开窗口，macOS 上运行 `open -na kitty`，Linux 上运行 `kitty --detach`。旧进程中新开的标签页仍沿用原来的套接字设置，正在运行的任务可以保留。
2. 安装并打开 Kitty Mobile：
   - **iPhone / iPad**：在**非中国大陆区** [App Store 购买下载](https://apps.apple.com/app/id6847439976)（一次性买断 $4.99；中国大陆区暂未上架，大陆用户可切换非大陆区 Apple ID，或选择下方的[自行构建原生应用](reference.md#manual-builds) / Expo Go 体验）。
   - **Android**：在 [最新 Release](https://github.com/stonega/kitty-mobile/releases/latest) 的 **Assets** 中下载 `.apk` 安装。
   - **Expo Go 临时体验**（不含离线语音听写）：在手机安装 [Expo Go](https://expo.dev/go)，电脑安装 Git、Node.js 和 [Bun](https://bun.sh/) 后，另开一个终端运行下面的命令，扫 Expo 二维码打开应用。

   ```sh
   git clone https://github.com/stonega/kitty-mobile.git
   cd kitty-mobile/mobile
   bun install
   bun run start
   ```

3. 在 Kitty Mobile 里点 **设置 → 新增服务器 → 扫描 kitty-bridge 配对二维码**，扫描第一个终端的二维码，再点 **测试并添加**。二维码含有访问令牌，请勿分享。
4. 回到会话列表，打开一个空闲的终端。在电脑上执行 `pwd`，确认手机同步显示结果。保持桥接进程运行，按 `Ctrl+C` 停止共享。

## 在家和公司连接同一台电脑

新版手机端和桥接按设备身份保存连接。同一用户配置下使用相同令牌的桥接进程会共享可用地址。手机依次尝试 **局域网（同一 Wi-Fi）→ Tailscale → Cloudflare 固定域名 → 临时隧道**。局域网可用时，手机直接连接这台电脑，无需探测远程地址。只有开启「允许通过公网地址连接」才会使用 Cloudflare。首次扫码时，主地址是公网地址则默认开启，主地址是 Tailscale 则需手动开启。

**电脑换 Wi-Fi 后**，保持局域网桥接运行。只要手机能通过已获准的 Tailscale 或 Cloudflare 连接到电脑，就能自动获取新 IP，无需扫码。App 回到前台时立即检查，之后每 30 秒检查一次，包括其他已配对电脑。编辑服务器期间暂停同步。通过设备签名验证后，新地址会替换旧地址，保留自定义名称和公网授权。手机会立即尝试新地址。已经打开的终端会等局域网连接建立后再断开远程连接。

**只有局域网连接时**，让手机连上电脑所在的新 Wi-Fi，在电脑上运行 `kitty-bridge`。从手机的**设置 → 新增服务器**扫码，设备密钥和令牌一致时，App 会自动验证并保存新的局域网地址。终端历史中已打印的旧码仍然包含旧 IP。

**手机还没装 Tailscale 也能新增设备。** 手机会先尝试其他获准的连接。若暂时都无法访问，App 会保存新设备，恢复连接后自动验证。要使用私网地址，请在手机安装 Tailscale 并连接电脑所在的私网。设备签名校验失败时会拒绝配对。

**令牌变化或二维码没有局域网地址时**，扫描新配对码，点**测试并更新**即可保留原记录和自定义名称。手机上没有这台电脑时，点**测试并添加**。测试失败不会覆盖原记录。

小终端显示的精简码也包含备用地址。手机验证电脑身份后会同步最新的地址列表。旧记录仍可手动维护局域网地址。新版 App 扫描设备码时，如果只有一条旧记录的令牌匹配，会提示更新这条记录。

## 查看终端里的图片

更新手机 App 和电脑上的 `kitty-bridge`，在电脑的 Kitty 窗格里运行 `kitten icat ./photo.png`，把路径换成已有的图片。手机打开同一窗格即可看到图片，双指缩放时图片会跟着文字一起缩放。

请保持该窗格在电脑上当前选中的标签页里可见。要查看滚出屏幕的图片，可用手机上的桌面滚动按钮翻回去。纯文本阅读和历史记录模式只显示文字。此功能需要 Kitty 允许 `kitten` 和 `screenshot` 远程控制命令。

## 在终端里点开电脑上的文件

更新手机 App 和电脑上的 kitty-bridge，原有配对继续有效。点按文件路径即可在手机上只读预览，无需在电脑上确认，也不需要图形桌面。

**请只配对可信设备。** 默认情况下，已配对设备可以预览 bridge 能读取的普通文件，包括当前项目之外、从未在终端显示过的路径。要把预览限制在指定目录，请在 bridge 启动命令末尾加 `-preview-root "$HOME/项目目录"`，可重复指定多个目录。此限制仅适用于文件预览，已配对设备仍能执行终端命令。

在 Kitty 里输出 `./README.md`、`src/app.ts:42:7`、`./output.png` 或 `./demo.mp4`，然后在手机终端或 Reader 里点按路径。长按路径或链接可复制、分享。点按工具栏的 **链接**，可以从列表中选择目标。网页打开前会显示实际网址。点按预览顶部的文件名可查看完整路径。返回时会保留上一个文档或终端页面。查看[支持格式和使用限制](file-preview-plan.zh-CN.md)。

遇到 PDF、无法解码的媒体或超过内置预览上限的文件，点 **用系统打开**。App 会把完整副本临时下载到手机，交给 Android 上的查看器或 iOS 快速查看。找不到可用的查看器时，可以选 **保存或分享**。大文件会占用流量和手机空间。

## 在手机预览本地网站和 Expo Go

请同时更新电脑上的 `kitty-bridge` 和手机上的 [Kitty Mobile 原生安装包](reference.md#mobile-builds)。在手机上打开 **设置 → 开发预览**，确认已开启 **自动发现网页和 Expo**。在 Kitty 里照常启动开发服务，手机应用在前台时每隔约 3 秒检查一次。会话卡片和终端上方会出现带端口号的按钮，设置页也可以查看全部入口。

- **网页预览** 支持绑定到 `localhost`、`127.0.0.1`、`::1` 或所有接口的 HTTP 网站。点击后在应用内打开。网页和同源请求走现有桥接连接，支持 WebSocket 热更新。建议用相对路径访问接口。页面中写死的其他本机端口不会自动转发。
- **Expo Go** 先在手机安装与项目 SDK 兼容的 Expo Go，在 Kitty 里运行 `bunx expo start --go`。Android 原生版可以把电脑上的 Metro 转发到手机同一个端口，也支持 `--localhost`。如果端口冲突，可用 `bunx expo start --go --port 8082` 换端口。iPhone 可在同一局域网打开 Expo 提供的地址，跨网时可用 `bunx expo start --go --tunnel`，这会另建 Expo 隧道。需要自定义原生模块的项目仍要使用相应的开发版应用。

电脑端只检查属于 Kitty 窗口的本地监听进程。识别服务时会读取终端显示的本地地址，并请求网站根路径或 Expo 的 `/_expo/open`。终端中只有一行链接不会触发转发。启动在 Docker、SSH 远端、独立后台服务里的进程可能无法识别。可在设置页关闭自动发现。

## 远程 ADB

电脑需要安装 Android SDK Platform-Tools，确保运行桥接的用户能找到 `adb`。手机需要 Android 11 或更新版本以及 Kitty Mobile 原生安装包。手机与电脑可处于不同网络，远程使用时请连接 HTTPS 桥接地址。手机要保持连接 Wi-Fi，仅用移动数据时系统可能关闭无线调试。无需将 ADB 或开发端口开放到公网。

1. 在手机的 **开发者选项** 中开启 **无线调试**。
2. 在 Kitty Mobile 的 **设置 → 开发预览 → 远程 ADB** 中点 **首次配对**，核对电脑地址并确认授权。
3. 在系统 **无线调试 → 使用配对码配对设备** 中保持配对窗口打开，下拉通知栏，回复 **配对端口、空格、六位配对码**。也可以将设置与 Kitty Mobile 分屏，在应用内输入。
4. 配对后会自动查找本机连接端口。如果查找失败，填写无线调试主页“IP 地址和端口”里的**连接端口**，点 **连接**。它和临时配对端口不同。以后连同一台电脑通常只需点 **连接**。
5. 在电脑运行 `adb devices`，确认手机显示的 `127.0.0.1:端口` 状态为 `device`。重连时端口可能变化，多设备调试请用 `adb -s` 指定当前地址。

只授权可信电脑。ADB 可以安装应用、截屏和执行命令。Android 上的 ADB 与 Expo 转发各自最多运行一小时，可从通知或设置中单独停止。要撤销电脑的长期权限，请在系统无线调试中取消配对。通过 Expo Go 运行 Kitty Mobile 本身时不含这些原生转发功能。

## 继续编辑草稿

断线时可以继续输入。切换终端或返回首页时，文字、待发送的图片和回车设置会保留在各自窗口中。点 **筛选 → 有草稿的会话** 可以找回草稿。需要在另一个窗口粘贴同一张图片时，长按图片按钮。

草稿只保存在内存中。在手机上关闭窗口、修改服务器连接信息、删除服务器或结束应用进程都会清除相关草稿。恢复连接后不会自动发送。如果提示未收到发送确认，请先检查终端，避免重复执行命令。

## 语音输入

在[原生安装包](reference.md#mobile-builds)里，点普通输入栏的麦克风，右上角可以选择听写语言。首次使用时先下载语言包，再点 **开始听写** 并允许麦克风权限。中文包和人声检测模型共约 37.4 MiB，简繁中文共用一份。缓存可用时，下次点麦克风就能直接说话。

常用语音时，可以在设置中开启 **默认使用语音输入**。输入栏为空时，中间会显示大麦克风，点右侧键盘图标可切回打字。收起键盘后，如果还有文字草稿，输入框会保留到草稿发出或清空为止。

下载进度显示在按钮内。录音开始时，App 会请求暂停其他音频，结束后由播放器决定是否恢复。标题显示 **正在听写** 时，点阵屏会实时显示识别文字，底部按钮左侧显示操作图标，右侧显示实时波形。

看到发送图标时，点按钮任意位置即可结束听写并发送。最终文字会追加到当前输入框，连同已有文字和图片一起发给终端。语音和文字共用输入栏的回车开关。使用 Codex 时，选 **↵** 会在发送后按一次 Enter 提交，选 **Aa** 只会填入文字。

离线时图标会变为软盘，点击只保存草稿，恢复连接后需手动发送。关闭听写界面或切到后台会取消本次听写。录音只在手机内存中处理。RAW 模式和 Expo Go 不显示麦克风。

## 重装与卸载

先关闭单独启动的前台桥接。在电脑终端运行 `kitty-bridge`，按 **Enter** 选择 **安装与维护…**，也可以直接执行下表中的一条命令。加上 `--dry-run` 可以先查看影响。

| 命令 | 效果 |
| --- | --- |
| `kitty-bridge reinstall` | 离线重装当前版本，重启运行中的后台服务。保留配对、配置和自启动设置 |
| `kitty-bridge -uninstall-service` | 立即停止后台服务并取消自启动，保留程序和配置 |
| `kitty-bridge reset-config` | 移除后台服务，将配置、令牌和设备密钥移入私有备份。程序保留，下次启动需重新配对 |
| `kitty-bridge uninstall` | 移除后台服务和程序，保留配置和配对 |
| `kitty-bridge uninstall --purge-config` | 同时永久删除当前桥接配置，需输入 `PURGE` 确认 |

例如 `kitty-bridge uninstall --purge-config --dry-run` 会显示将删除的路径。确认时直接按回车可取消。备份中含有配对凭据，请妥善保管。上述操作会保留 Kitty、Cloudflare 和 Tailscale 的独立配置。

已经卸载程序时，请按[手动安装](#手动安装)重新安装。在源码仓库中也可运行 `make install-local`。程序已删除时仍可使用[独立卸载脚本](reference.md#uninstall)。

## 下次启动

运行 `~/.local/bin/kitty-bridge` 重新选择。想跳过向导时可以直接指定连接方式。

- 临时跨网访问运行 `~/.local/bin/kitty-bridge -quick`，免注册。若所有旧地址失效，请重新扫码。
- 局域网运行 `~/.local/bin/kitty-bridge -addr 0.0.0.0:8787`。
- Tailscale 运行 `~/.local/bin/kitty-bridge -tailscale`，保持两端 Tailscale 在线。
- Cloudflare 运行 `~/.local/bin/kitty-bridge -tunnel`。如果尚未配置隧道，程序会创建临时公网地址，无需账号或域名。地址变化后重新扫码。
- 需要固定域名时，按 [Cloudflare Tunnel 配置指南](guide.md#cloudflare-tunnel) 把域名指向 `http://127.0.0.1:8787`。
