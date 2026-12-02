//! 用 WebView2 承载结果气泡页面：创建环境与控制器、装载 HTML、双向消息。

use std::sync::{
    atomic::{AtomicIsize, Ordering},
    Mutex, OnceLock,
};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{
    CreateCoreWebView2ControllerCompletedHandler, CreateCoreWebView2EnvironmentCompletedHandler,
    WebMessageReceivedEventHandler,
};
use windows::core::{Interface, Result as WinResult, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::UI::WindowsAndMessaging::GetClientRect;

type Notify = Box<dyn Fn(String) + Send + Sync>;

static CONTROLLER: OnceLock<Mutex<ControllerBox>> = OnceLock::new();
static NOTIFY: OnceLock<Mutex<Option<Notify>>> = OnceLock::new();
static PARENT: AtomicIsize = AtomicIsize::new(0);

/// WebView2 控制器只能在 UI 线程使用，这里包一层以放入共享静态。
struct ControllerBox(Option<ICoreWebView2Controller>);
unsafe impl Send for ControllerBox {}
unsafe impl Sync for ControllerBox {}

fn controller_slot() -> &'static Mutex<ControllerBox> {
    CONTROLLER.get_or_init(|| Mutex::new(ControllerBox(None)))
}

fn notify_slot() -> &'static Mutex<Option<Notify>> {
    NOTIFY.get_or_init(|| Mutex::new(None))
}

fn user_data_dir() -> String {
    let base = std::env::var("LOCALAPPDATA").unwrap_or_else(|_| std::env::temp_dir().to_string_lossy().into_owned());
    let dir = std::path::Path::new(&base).join("dsh-selection-toolbar").join("webview2");
    let _ = std::fs::create_dir_all(&dir);
    dir.to_string_lossy().into_owned()
}

unsafe fn apply_bounds(controller: &ICoreWebView2Controller, parent: HWND) {
    let mut rect = RECT::default();
    if GetClientRect(parent, &mut rect).is_ok() {
        let _ = controller.SetBounds(rect);
    }
}

unsafe fn setup(controller: &ICoreWebView2Controller, parent: HWND, html: &str) {
    if let Ok(transparent) = controller.cast::<ICoreWebView2Controller2>() {
        let _ = transparent.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR { A: 0, R: 0, G: 0, B: 0 });
    }
    if let Err(error) = controller.SetIsVisible(true) {
        eprintln!("[划词原生] 气泡页面显示失败：{}", error.message());
    }
    apply_bounds(controller, parent);
    match controller.CoreWebView2() {
        Ok(webview) => {
            let handler = WebMessageReceivedEventHandler::create(Box::new(move |_sender, args: Option<ICoreWebView2WebMessageReceivedEventArgs>| {
                if let Some(args) = args {
                    let mut payload = PWSTR::null();
                    if args.WebMessageAsJson(&mut payload).is_ok() {
                        let text = payload.to_string().unwrap_or_default();
                        if !text.is_empty() {
                            if let Some(callback) = notify_slot().lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
                                callback(text);
                            }
                        }
                    }
                }
                Ok(())
            }));
            let receiver: ICoreWebView2WebMessageReceivedEventHandler = handler.into();
            let mut token = windows::Win32::System::WinRT::EventRegistrationToken::default();
            if let Err(error) = webview.add_WebMessageReceived(&receiver, &mut token) {
                eprintln!("[划词原生] 页面消息订阅失败：{}", error.message());
            }
            match webview.NavigateToString(&HSTRING::from(html)) {
                Ok(()) => eprintln!("[划词原生] 气泡页面已装载"),
                Err(error) => eprintln!("[划词原生] 气泡页面装载失败：{}", error.message()),
            }
        }
        Err(error) => eprintln!("[划词原生] 取页面对象失败：{}", error.message()),
    }
    controller_slot().lock().unwrap_or_else(|e| e.into_inner()).0 = Some(controller.clone());
}

/// 发起创建；成功只代表请求已提交，实际装载在回调里完成。
pub fn attach(parent: HWND, html: &str, notify: Notify) -> bool {
    *notify_slot().lock().unwrap_or_else(|e| e.into_inner()) = Some(notify);
    let html = html.to_owned();
    let parent_raw = parent.0 as isize;
    PARENT.store(parent_raw, Ordering::Relaxed);
    let handler = CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |result: WinResult<()>, environment: Option<ICoreWebView2Environment>| {
        if let Err(error) = result {
            eprintln!("[划词原生] 气泡环境创建失败：{}", error.message());
            return Ok(());
        }
        let Some(environment) = environment else { return Ok(()) };
        let html = html.clone();
        let controller_handler = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |result: WinResult<()>, controller: Option<ICoreWebView2Controller>| {
            if let Err(error) = result {
                eprintln!("[划词原生] 气泡控制器创建失败：{}", error.message());
                return Ok(());
            }
            if let Some(controller) = controller {
                unsafe { setup(&controller, HWND(parent_raw as *mut _), &html) };
            }
            Ok(())
        }));
        let controller_handler: ICoreWebView2CreateCoreWebView2ControllerCompletedHandler = controller_handler.into();
        if let Err(error) = unsafe { environment.CreateCoreWebView2Controller(parent, &controller_handler) } {
            eprintln!("[划词原生] 气泡控制器请求失败：{}", error.message());
        }
        Ok(())
    }));
    let iface: ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler = handler.into();
    let folder = HSTRING::from(user_data_dir());
    let result = unsafe {
        CreateCoreWebView2EnvironmentWithOptions(PCWSTR::null(), PCWSTR(folder.as_ptr()), None, Some(&iface))
    };
    if let Err(error) = result {
        eprintln!("[划词原生] 气泡环境请求失败：{}", error.message());
        return false;
    }
    true
}

/// 气泡尺寸变化后同步给页面。
pub fn sync_bounds() {
    unsafe {
        let parent = HWND(PARENT.load(Ordering::Relaxed) as *mut _);
        if parent.0.is_null() {
            return;
        }
        let guard = controller_slot().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(controller) = guard.0.as_ref() {
            apply_bounds(controller, parent);
        }
    }
}

/// 向页面发送一条 JSON 消息。
pub fn post_json(payload: &str) {
    let guard = controller_slot().lock().unwrap_or_else(|e| e.into_inner());
    let Some(controller) = guard.0.as_ref() else { return };
    match unsafe { controller.CoreWebView2() } {
        Ok(webview) => {
            if let Err(error) = unsafe { webview.PostWebMessageAsJson(&HSTRING::from(payload)) } {
                eprintln!("[划词原生] 页面消息发送失败：{}", error.message());
            }
        }
        Err(error) => eprintln!("[划词原生] 取页面对象失败：{}", error.message()),
    }
}

pub fn is_ready() -> bool {
    controller_slot().lock().unwrap_or_else(|e| e.into_inner()).0.is_some()
}
