# Kitty Mobile 快速上手

[English](../README.md) · [固定域名与已有隧道](../README.md#cloudflare-tunnel) · [参数与卸载](reference.md)

电脑需要 Linux 或 macOS（AMD64 或 ARM64）和 [Kitty](https://sw.kovidgoyal.net/kitty/)。先把手机和电脑接入同一个可信 Wi-Fi。手动安装和交给 Agent 二选一。

## 手动安装

用自己的账号在电脑上运行下面一条命令，无需 `sudo`。

**只在同一局域网使用**

```sh
curl -fsSL https://raw.githubusercontent.com/stonega/kitty-mobile/main/scripts/install.sh | sh -s -- --lan
```

**还需要通过 4G/5G 访问**

```sh
curl -fsSL https://raw.githubusercontent.com/stonega/kitty-mobile/main/scripts/install.sh | sh -s -- --tunnel
```

安装器会在修改已有的 `kitty.conf` 前备份文件，并在终端启动 `kitty-bridge`。如果发现配置冲突或已有 Cloudflare 隧道配置，请先按提示检查。两种模式都会在所有网络接口监听 `8787` 端口，局域网连接使用明文 HTTP，请勿在路由器上开放此端口。

## 交给 Agent

把下面这段发给运行在电脑上的编程 Agent。需要外网访问时，把「仅局域网」改成「局域网和 Cloudflare Tunnel」。

```text
请在这台电脑上安装 https://github.com/stonega/kitty-mobile，仅局域网。
阅读 scripts/install.sh，检查系统和 Kitty 配置，用 --configure-kitty 安装。
只有我要求外网访问时才加 --with-cloudflared。保留现有设置和会话，遇到冲突请说明。
用 ~/.local/bin/kitty-bridge -version 验证安装。不要启动服务或隧道，不要读取令牌或展示二维码。
最后告诉我是否要打开新的 Kitty 进程，并给出我在自己终端运行的配对命令。
```

在自己的终端执行 Agent 给出的启动命令。

## 手机配对

1. 如果安装器修改了配置，打开一个新的 Kitty 进程。旧进程中新开的标签页仍沿用旧配置，可以保留正在运行的任务。
2. 打开 Kitty Mobile。还没有应用时，在手机安装 [Expo Go](https://expo.dev/go)。电脑安装 Git、Node.js 和 [Bun](https://bun.sh/) 后，另开一个终端运行下面的命令，扫 Expo 二维码打开应用。

   ```sh
   git clone https://github.com/stonega/kitty-mobile.git
   cd kitty-mobile/mobile
   bun install
   bun run start
   ```

3. 在 Kitty Mobile 里点 **设置 → 新增服务器 → 扫描 kitty-bridge 配对二维码**，扫描第一个终端的二维码，再点 **测试并添加**。二维码含有访问令牌，请勿分享。
4. 回到会话列表，打开一个空闲的终端。在电脑上执行 `pwd`，确认手机同步显示结果。保持桥接进程运行，按 `Ctrl+C` 停止共享。

## 继续编辑草稿

断线时可以继续输入。切换终端或返回首页时，文字、待发送的图片和回车设置会保留在各自窗口中。点 **筛选 → 有草稿的会话** 可以找回草稿。需要在另一个窗口粘贴同一张图片时，长按图片按钮。

草稿只保存在内存中。在手机上关闭窗口、修改服务器连接信息、删除服务器或结束应用进程都会清除相关草稿。恢复连接后不会自动发送。如果提示未收到发送确认，请先检查终端，避免重复执行命令。

## 语音输入

在[原生安装包](reference.md#mobile-builds)里，点普通输入栏的麦克风，右上角可以选择听写语言。首次使用时先下载语言包，再点 **开始听写** 并允许麦克风权限。中文包和人声检测模型共约 37.4 MiB，简繁中文共用一份。缓存可用时，下次点麦克风就能直接说话。

常用语音时，可以在设置中开启 **默认使用语音输入**。输入栏为空时，中间会显示大麦克风，点右侧键盘图标可切回打字。收起键盘后，如果还有文字草稿，输入框会保留到草稿发出或清空为止。

下载进度显示在按钮内。录音开始时，App 会请求暂停其他音频，结束后由播放器决定是否恢复。标题显示 **正在听写** 时，点阵屏会实时显示识别文字，底部按钮左侧显示操作图标，右侧显示实时波形。

看到发送图标时，点按钮任意位置即可结束听写并发送。最终文字会追加到当前输入框，连同已有文字和图片一起发给终端。语音和文字共用输入栏的回车开关。使用 Codex 时，选 **↵** 会在发送后按一次 Enter 提交，选 **Aa** 只会填入文字。

离线时图标会变为软盘，点击只保存草稿，恢复连接后需手动发送。关闭听写界面或切到后台会取消本次听写。录音只在手机内存中处理。RAW 模式和 Expo Go 不显示麦克风。

## 下次启动

- 局域网运行 `~/.local/bin/kitty-bridge -addr 0.0.0.0:8787`。
- 外网运行 `~/.local/bin/kitty-bridge -tunnel`。如果尚未配置隧道，程序会创建临时公网地址，无需账号或域名。地址变化后重新扫码。关闭手机 Wi-Fi 并刷新会话，出现 `REMOTE` 即表示通过外网连接。
- 需要固定域名时，按 [Cloudflare Tunnel 配置指南](../README.md#cloudflare-tunnel) 把域名指向 `http://127.0.0.1:8787`。
