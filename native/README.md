# DSH AI 划词工具栏 · Windows 原生端

本程序是独立 Rust/Win32 进程，不依赖 Electron、WebView2、Node 原生扩展或 C/C++ 编译步骤。

## 构建环境

本机核实：Rust/Cargo 1.100.0，目标 x86_64-pc-windows-gnu。Windows 绑定固定为 windows 0.58.0，直接生成源码已核对。首次调查时默认 Cargo registry 不存在；实施获授权后已下载本项目依赖并生成 Cargo.lock。

在本目录执行：

~~~bash
cargo build --offline --locked --release
~~~

.cargo/config.toml 只影响本目录项目，显式选择当前机器 Rust 工具链附带的 rust-lld.exe，采用 GNU ld.lld 模式和自包含库。工具链附带 GCC wrapper 虽然存在，但实际构建证明它将中文输出路径错误编码后传给 ld，不能用于此中文工作目录。本项目改用 LLD，无需安装系统 GCC。迁移到其它机器时应将 linker 路径改为其 rustc --print sysroot 下对应文件。

## 运行与协议

由 DSH Node 端使用子进程的 stdin/stdout 连接。每行一个 UTF-8 JSON 对象。stdout 仅输出协议，中文诊断写入 stderr，不打印选中内容或模型结果。

Host → Rust：

~~~json
{"type":"config","enabled":true,"readSkills":[{"id":"translate","name":"翻译","kind":"builtin"}],"editSkills":[],"maxSelectionLength":12000,"theme":"auto","accent":"#6366f1","toolbarScale":1,"excludeApps":[]}
{"type":"capture"}
{"type":"show","text":"用户明确粘贴的文本","mode":"read"}
{"type":"result","requestId":"native-123-1","text":"累计完整结果","done":true}
{"type":"shutdown"}
~~~

result.text 默认替换累计全文。增量片段可使用 append:true。error 字符串显示到结果窗。收到过期 requestId 时忽略。stdin 关闭后退出。

Rust → Host：ready、run、settings、cancel；run 包含 requestId、skillId、text、mode，可选 question 和 previous。requestId 在当前进程中唯一。

## 交互行为

- 全局 WH_MOUSE_LL 只识别拖动/双击并投递任务；MTA COM 工作线程延后读取 UIAutomation 文本选区，不在鼠标钩子内跨进程调用 UIA。
- 焦点元素及鼠标位置元素尝试 TextPattern，最多向父元素回溯五层。密码元素跳过；当前进程元素跳过；排除程序按可执行文件完整路径大小写不敏感子串匹配。
- 自动选区超过 Unicode 字符上限或包含超过32个分离范围时整体拒绝，不截断后提交。范围读取保留额外一个字符用于检测超限；提示不包含选中内容。
- 使用 IsReadOnly 文本属性及 ValuePattern 的 CurrentIsReadOnly 决定 read/edit。此判定不改动原程序、不自动替换文本。
- 工具栏采用 WS_EX_NOACTIVATE、WM_MOUSEACTIVATE/MA_NOACTIVATE、SWP_NOACTIVATE，弹出时不夺走原选区焦点。执行技能是明确用户动作，结果窗随后激活。
- 前五个技能直接显示，其余在原生“更多”菜单；“设置”回传宿主打开配置页。点击外部隐藏工具栏。
- 选区矩形与鼠标定位均使用屏幕物理坐标，依最近显示器工作区约束位置；启用 Per Monitor V2 DPI。
- Ctrl+Shift+Space 重新读取当前 UIA 选区。未实现模拟 Ctrl+C 的剪贴板兜底；UIA 不支持的程序需要在设置页手动粘贴文字。自动划词和热键均不改剪贴板。
- kind=copy 或 id=copy 的“复制”动作在用户点击时直接写入 CF_UNICODETEXT 并隐藏工具栏，不请求模型、不取消或覆盖已有 AI 结果上下文。“复制结果”也仅在用户点击时写剪贴板。结果窗提供原生可选择文本、追问输入、取消生成和设置。
- 主题、强调色、缩放作用于工具栏；system/auto 只读查询当前用户注册表 AppsUseLightTheme，缺失时使用浅色；结果窗使用 Windows 原生控件外观。
- kind=speak 或 id=speak 的“朗读”动作只在点击后运行独立 SAPI COM 线程，使用系统已装语音，不调用模型；“取消生成”也会停止朗读。未安装语音或输出设备不可用时，在结果窗显示明确错误。
- 追问绑定首轮执行时的文本与 read/edit 场景；之后在其它窗口重新划词不会替换旧结果的上下文。

## 核验入口

~~~bash
bin/dsh-selection-toolbar.exe --self-test
bin/dsh-selection-toolbar.exe --protocol-self-test
bin/dsh-selection-toolbar.exe --demo
~~~

--self-test 校验配置反序列化、Unicode 截断、JSON 行输出以及真实 COM/UIAutomation 对象创建，同时只探测 SAPI 系统语音是否可用，不发声。
--protocol-self-test 通过真实窗口检验 show→run→result→取消，读取结果控件文本作断言，验证过期结果被忽略、追问保持首轮文本与场景快照。
--demo 显示工具栏与结果窗口，12 秒自动退出，不调用模型。

## 精确绑定定义

以 Cargo registry 的 windows-0.58.0/src/Windows/Win32 为相对根：

- UI/Accessibility/mod.rs:3114：IUIAutomation::GetFocusedElement(&self) -> Result<IUIAutomationElement>
- UI/Accessibility/mod.rs:4161：IUIAutomationElement::GetCurrentPatternAs<T>(&self, patternid: UIA_PATTERN_ID) -> Result<T>，T: Interface。
- UI/Accessibility/mod.rs:6472：IUIAutomationTextPattern::GetSelection(&self) -> Result<IUIAutomationTextRangeArray>
- UI/Accessibility/mod.rs:6715、6719：Length(&self) -> Result<i32>；GetElement(&self, index: i32) -> Result<IUIAutomationTextRange>
- UI/Accessibility/mod.rs:6586：IUIAutomationTextRange::GetText(&self, maxlength: i32) -> Result<BSTR>
- UI/Accessibility/mod.rs:6578：GetBoundingRectangles(&self) -> Result<*mut SAFEARRAY>；成功取得的数组用 SafeArrayDestroy 释放。
- System/Com/mod.rs:314：CoInitializeEx(Option<*const c_void>, COINIT) -> HRESULT，需要调用 .ok() 或检查 HRESULT。
- UI/WindowsAndMessaging/mod.rs:3099：SetWindowsHookExW(WINDOWS_HOOK_ID, HOOKPROC, P0, u32) -> Result<HHOOK>，P0: Param<HINSTANCE>。

- Media/Speech/mod.rs:3013：ISpVoice::Speak<P0>(&self, pwcs:P0, dwflags:u32, pulstreamnumber:Option<*mut u32>) -> Result<()>，P0: Param<PCWSTR>。
- Media/Speech/mod.rs:3068：SpeakCompleteEvent(&self) -> HANDLE；异步语音完成事件交给 WaitForSingleObject 等待，以保留取消能力。
- System/Registry/mod.rs:355：RegGetValueW(hkey,subkey,value,REG_ROUTINE_FLAGS,Option<*mut REG_VALUE_TYPE>,Option<*mut c_void>,Option<*mut u32>) -> WIN32_ERROR，仅查询主题。

全部 API 调用为 unsafe，COM 对象只在创建它的工作线程中使用。
