# KVMFlow

**一套键盘、一只鼠标、一份剪贴板，在同一局域网内的多台电脑之间共享。**

把光标移出一台屏幕的边缘，它就落到下一台机器上；键盘随之切换，剪贴板自动同步。不需要 KVM 硬件，也不用插线。

KVMFlow 是 [MyKVM](https://github.com/XxMinor/mykvm) v0.9.16 的独立分支，MIT 许可。线协议完全相同，所以一台电脑跑 KVMFlow、另一台继续跑 MyKVM，照样能配对互通。

[English README](./README.md)

## KVMFlow 的不同之处

- **独立的身份。** 新的名字、图标和菜单栏图标，版本从 `0.0.1` 起，有自己的设置和权限。可以和 MyKVM 并存安装，但同一时间只应运行其中一个。
- **Mac 做主控时鼠标侧键可用。** MyKVM 0.9.16 在控制另一台电脑时按后退、前进会变成中键，KVMFlow 按后退、前进转发。
- **只从自己的发布更新。** 应用内更新只查 KVMFlow 自己的 releases，不会被 MyKVM 的安装包覆盖。
- **与 MyKVM 兼容。** 协议、默认端口、配对方式都不变，对端的 MyKVM 0.9.16 不需要任何改动。
- **一条命令看清状况。** `kvmflow status` 说出应用是否在运行、权限是否放行、哪台电脑在线没就绪，以及下一步该做什么。
- **只和本地网络打交道。** 局域网发现和 QUIC 传输只接受本机所在网段的地址，以及 KVMFlow 自己主动联系过的地址；其它来源直接丢弃，不回一个包。
- **AirDrop 转投到 PC。** Mac 做主控时，AirDrop 到 Mac 的文件可以自动转发到对端电脑：默认只在指针停在远端设备上时转发，也可以设为总是转发或从不转发。文件留在 Mac 的 `Downloads`，对端放进自己的接收文件夹。

## 快速开始

1. **两台机器都安装。** 每台装 KVMFlow 或 MyKVM 0.9.16 及以上版本。
   - **Homebrew 安装（macOS）：** `brew tap iqnren/kvmflow https://github.com/iqnren/kvmflow && brew trust iqnren/kvmflow && brew install --cask iqnren/kvmflow/kvmflow`
   - **本地编译签名安装（macOS）：** `npm run mac:build-install`
2. **选择角色。** 在要共享键鼠的那台机器上保持 **服务端**（默认）；在另一台的设置里切换为 **客户端**。
3. **建立连接。** 同一局域网下两台会自动发现；否则打开 **设备**，输入对方地址（`IP` 或 `IP:端口`），点 **添加**。
4. **配对。** 输入对方屏幕上显示的配对码。
5. **排列屏幕。** 在 **布局** 里拖动显示器，让相邻边缘和桌面上的实际位置一致。
6. **跨屏切换。** 把光标推过相邻边缘。

## 权限说明

- **macOS。** 在 系统设置 → 隐私与安全性 中给 KVMFlow 同时授予 **辅助功能** 和 **输入监控**，这是捕获和注入键鼠输入所必需的。
- **开关显示已打开却不生效时。** macOS 把这两项授权绑定在应用的签名上，重新构建或重新签名过的副本需要重新授权，而设置里的开关仍然显示为打开：

  ```bash
  tccutil reset Accessibility io.github.iqnren.kvmflow
  tccutil reset ListenEvent io.github.iqnren.kvmflow
  ```

  然后重新打开这两个开关，并完全退出再重新打开 KVMFlow。
- **Windows。** 常规使用无需特殊权限；只有要控制提权（管理员）窗口时才以管理员身份运行。

## 从 MyKVM 切换

1. 在这台电脑上退出 MyKVM，并移除它的登录项（macOS 上是 `~/Library/LaunchAgents/mykvm.plist`）。
2. 构建并安装 KVMFlow：`npm run mac:build-install`。
3. 想保留现有的配对，就在首次启动前把设置复制过去。KVMFlow 读取的是同一种 `layout.json` 和同一组 QUIC 身份文件：

   ```bash
   src=~/Library/Application\ Support/com.xzhpl.mykvm
   dst=~/Library/Application\ Support/io.github.iqnren.kvmflow
   mkdir -p "$dst" && cp "$src/layout.json" "$src"/quic-transport-*.der "$dst"/
   ```

## 排查

键鼠不能跨屏时，先问 KVMFlow 自己。应用运行期间每几秒把状态写进设置目录，`status` 命令读这份文件，按顺序给出下一步：

```bash
/Applications/KVMFlow.app/Contents/MacOS/kvmflow status
```

```
KVMFlow 0.0.1 (macos)
状态     运行中  ·  pid 13188  ·  2 秒前更新
配置     /Users/you/Library/Application Support/io.github.iqnren.kvmflow
应用     v0.0.1 · macos · 服务端 · 共享已启动
端口     UDP 47833 发现 · QUIC 47834 传输
输入     捕获 就绪 · 注入 未启动
设备
  ● This Mac  macos  本机  v0.0.1
  ● PC  windows  受控端  在线·就绪  192.168.8.19  v0.9.16
下一步
  1. 都就绪了：把指针推过和「PC」相邻的屏幕边缘，就切到那台电脑。
```

没运行、缺权限、对端不在线或还没配对时，「下一步」换成对应的做法，包括要执行的 `tccutil` 命令。

```bash
/Applications/KVMFlow.app/Contents/MacOS/kvmflow status --json   # 给脚本和编码代理
/Applications/KVMFlow.app/Contents/MacOS/kvmflow status --log    # 附上最近的告警
```

退出码是 `0`（运行中）、`3`（没有运行）或 `1`（出错）。提示跟随应用里选择的语言。`status.json` 里没有配对码，也没有配对密钥。

## 安全模型

KVMFlow 面向可信网络。

- 输入、剪贴板和文件走加密的 QUIC（TLS 1.3）连接，并绑定对端广播的证书。
- 设备之间用短配对码配对，客户端只接受已配对的主控端。
- **只听本地网络。** 发现包、配对探测的回复和 QUIC 连接，只接受两类来源：本机某个网卡所在网段内的地址（回环地址也算），以及 KVMFlow 自己刚联系过的地址。后一类是为手动填 IP 的跨网段对端、或端口转发出来的对端留的：只要这台电脑先发起过，对方的回复就能进来。其它来源在解码之前就被丢弃，也不回应，端口扫描看不到这里有人。
- 局域网发现是明文的。请勿把 UDP 47833 和 47834 暴露到公网或不可信网络。
- **转发的是本机下载的文件。** AirDrop 转投只读取 `~/Downloads` 顶层的普通文件，隐藏文件、文件夹和启动前已存在的文件不处理。开启后，AirDrop 到这台 Mac 的内容也会到达对端电脑，请只在可信的局域网上使用。

默认端口：UDP `47833`（发现）和 UDP `47834`（QUIC 传输）。

## 开发

需要 Node.js 22+、Rust stable，以及对应平台的桌面工具链（macOS 为 Xcode Command Line Tools，Windows 为 Microsoft C++ Build Tools）。

```bash
npm install
npm run dev            # 在浏览器里看界面，不涉及输入捕获
npm run tauri:dev      # 桌面端
npm run tauri:build:mac-arm   # Apple silicon 的 release 构建
npm run mac:build-install     # 构建、安装到 /Applications、本地签名并打开
```

提 PR 之前：

```bash
npm run build && npm run lint && npm test
cd src-tauri && cargo check --workspace --all-targets && cargo test --lib
```

提交前缀、版本和发布流程见 [CONTRIBUTING.md](./CONTRIBUTING.md)，给编码代理的规则见 [AGENTS.md](./AGENTS.md)。

## 项目结构

| 路径 | 用途 |
| --- | --- |
| `src/` | React 界面（`App.tsx` 是主控制台，`i18n.ts` 是中英文案） |
| `src-tauri/src/lib.rs` | Tauri 命令、局域网发现、配对、剪贴板同步、文件传输、应用状态 |
| `src-tauri/src/input.rs` | 输入捕获、转发和注入 |
| `src-tauri/src/quic_transport.rs` | 带证书绑定的加密 QUIC 传输 |
| `src-tauri/src/local_net.rs` | 入站过滤：只读本地网段和自己联系过的地址发来的包 |
| `src-tauri/src/status.rs` | `kvmflow status`：运行时写下的状态文件，和「下一步做什么」的判断 |
| `src-tauri/src/airdrop_relay.rs` | AirDrop 转投：轮询 `~/Downloads`，把新到的文件转给对端（仅 macOS） |
| `assets/brand/` | 图标源文件；`scripts/build-icons.sh` 从它们重新生成全部图标 |

## 许可证

MIT。KVMFlow 衍生自 MyKVM，版权归 mykvm contributors 所有，见 [LICENSE](./LICENSE)。
