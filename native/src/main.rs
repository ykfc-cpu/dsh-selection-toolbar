use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    cell::RefCell,
    io::{self, BufRead, Read, Write},
    sync::{
        atomic::{AtomicBool, AtomicI32, AtomicIsize, AtomicU32, Ordering},
        mpsc::{self, Receiver, Sender, SyncSender},
        Arc, Mutex, OnceLock,
    },
    thread,
    time::{Duration, Instant},
};
use windows::{
    core::{w, PCWSTR, PWSTR},
    Win32::{
        Foundation::*,
        Graphics::Gdi::*,
        Media::Speech::*,
        System::{
            Com::*, DataExchange::*, LibraryLoader::GetModuleHandleW, Memory::*, Ole::*,
            Registry::*, Threading::*,
        },
        UI::{
            Accessibility::*, Controls::*, HiDpi::*, Input::KeyboardAndMouse::*,
            WindowsAndMessaging::*,
        },
    },
};

mod webview;

const VERSION: &str = "0.1.1";
const HOTKEY: i32 = 713;
const STATIC_LEFT_NO_WRAP: WINDOW_STYLE = WINDOW_STYLE(12);
const ID_COPY: usize = 201;
const ID_ASK: usize = 202;
const ID_CANCEL: usize = 203;
static EVENTS: OnceLock<Sender<Event>> = OnceLock::new();
static CAPTURE: OnceLock<SyncSender<Capture>> = OnceLock::new();
static ENABLED: AtomicBool = AtomicBool::new(true);
static TOOLBAR: AtomicIsize = AtomicIsize::new(0);
static MENU_WND: AtomicIsize = AtomicIsize::new(0);
static RESULT: AtomicIsize = AtomicIsize::new(0);
static DOWN_X: AtomicI32 = AtomicI32::new(0);
static DOWN_Y: AtomicI32 = AtomicI32::new(0);
static LAST_UP: AtomicU32 = AtomicU32::new(0);
static CAPTURE_EPOCH: AtomicU32 = AtomicU32::new(0);
static SPEECH_EPOCH: AtomicU32 = AtomicU32::new(0);
static QUESTION_PROC: AtomicIsize = AtomicIsize::new(0);
static IME_COMPOSING: AtomicBool = AtomicBool::new(false);
thread_local! {
    static APP: RefCell<Option<App>> = const { RefCell::new(None) };
    static UI_THEME: RefCell<Option<UiTheme>> = const { RefCell::new(None) };
    static IME_ENDED: RefCell<Option<Instant>> = const { RefCell::new(None) };
}

#[derive(Clone, Deserialize, Serialize, Default)]
#[serde(default)]
struct Skill {
    id: String,
    name: String,
    kind: String,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct Config {
    enabled: bool,
    read_skills: Vec<Skill>,
    edit_skills: Vec<Skill>,
    max_selection_length: usize,
    theme: String,
    accent: String,
    toolbar_scale: f64,
    exclude_apps: Vec<String>,
}
impl Default for Config {
    fn default() -> Self {
        let skill = |id: &str, name: &str| Skill {
            id: id.into(),
            name: name.into(),
            kind: "builtin".into(),
        };
        Self {
            enabled: true,
            read_skills: vec![
                skill("translate", "翻译"),
                skill("explain", "解释"),
                skill("summarize", "总结"),
                skill("ask", "问一问"),
            ],
            edit_skills: vec![
                skill("polish", "润色"),
                skill("rewrite", "改写"),
                skill("translate", "翻译"),
            ],
            max_selection_length: 12000,
            theme: "system".into(),
            accent: "#6366f1".into(),
            toolbar_scale: 1.0,
            exclude_apps: vec![],
        }
    }
}
#[derive(Clone, Copy)]
struct Capture {
    x: i32,
    y: i32,
    source: isize,
    explicit: bool,
    epoch: u32,
}
enum Event {
    Input(Value),
    Selection {
        text: String,
        mode: String,
        x: i32,
        y: i32,
        source: isize,
        epoch: u32,
    },
    Hide,
    Notice(&'static str),
    SpeechResult {
        epoch: u32,
        error: Option<String>,
    },
}
struct App {
    toolbar: HWND,
    result: HWND,
    menu: HWND,
    menu_open: bool,
    menu_items: Vec<(String, usize)>,
    menu_hover: Option<usize>,
    menu_item_rects: Vec<RECT>,
    output: HWND,
    question: HWND,
    question_label: HWND,
    status: HWND,
    heading: HWND,
    summary: HWND,
    controls: Vec<(HWND, usize)>,
    config: Config,
    shared: Arc<Mutex<Config>>,
    rx: Receiver<Event>,
    selected: String,
    mode: String,
    anchor: POINT,
    source: isize,
    result_text: String,
    active_id: String,
    active_skill: String,
    active_text: String,
    active_mode: String,
    counter: u64,
    font: HFONT,
    toolbar_font: HFONT,
    heading_font: HFONT,
    hover: Option<usize>,
    request_started: Option<Instant>,
    elapsed_secs: u64,
    status_note: String,
    phase: String,
    pending_previous: String,
    request_question: Option<String>,
    request_previous: String,
    error_text: String,
    speech_running: bool,
    last_page_push: String,
    controls_hidden: bool,
    scale: f64,
    width: i32,
    height: i32,
    labels: Vec<(String, usize, RECT)>,
    demo_until: Option<Instant>,
}
fn wide(text: &str) -> Vec<u16> {
    text.replace('\0', "")
        .encode_utf16()
        .chain(Some(0))
        .collect()
}
fn append_selection(target: &mut String, part: &str, max: usize) -> bool {
    let extra = usize::from(!target.is_empty() && !part.is_empty());
    if target
        .chars()
        .count()
        .saturating_add(extra)
        .saturating_add(part.chars().count())
        > max
    {
        return false;
    }
    if extra != 0 {
        target.push('\n');
    }
    target.push_str(part);
    true
}
fn is_copy_skill(skill: &Skill) -> bool {
    skill.kind == "copy" || skill.id == "copy"
}
fn clipped(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}
fn emit(value: Value) {
    let mut out = io::stdout().lock();
    if serde_json::to_writer(&mut out, &value).is_ok() {
        let _ = out.write_all(b"\n");
        let _ = out.flush();
    }
}
fn post(event: Event) {
    if let Some(tx) = EVENTS.get() {
        let _ = tx.send(event);
    }
}
unsafe fn measure_text(hwnd: HWND, font: HFONT, text: &str) -> i32 {
    let dc = GetDC(hwnd);
    if dc.0.is_null() {
        return 0;
    }
    let old = SelectObject(dc, font);
    let wide: Vec<u16> = text.encode_utf16().collect();
    let mut size = SIZE::default();
    let ok = GetTextExtentPoint32W(dc, &wide, &mut size).as_bool();
    SelectObject(dc, old);
    let _ = ReleaseDC(hwnd, dc);
    if ok { size.cx } else { 0 }
}
fn own_window(hwnd: HWND) -> bool {
    let h = hwnd.0 as isize;
    h != 0 && (h == TOOLBAR.load(Ordering::Relaxed)
        || h == RESULT.load(Ordering::Relaxed)
        || h == MENU_WND.load(Ordering::Relaxed))
}
unsafe fn request_capture(explicit: bool, x: i32, y: i32) {
    if !ENABLED.load(Ordering::Relaxed) {
        return;
    }
    let source = GetForegroundWindow();
    if own_window(source) {
        return;
    }
    if let Some(tx) = CAPTURE.get() {
        let _ = tx.try_send(Capture {
            x,
            y,
            source: source.0 as isize,
            explicit,
            epoch: CAPTURE_EPOCH.load(Ordering::Relaxed),
        });
    }
}
unsafe extern "system" fn mouse_hook(code: i32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if code >= 0 && ENABLED.load(Ordering::Relaxed) {
        let m = &*(lp.0 as *const MSLLHOOKSTRUCT);
        let root = GetAncestor(WindowFromPoint(m.pt), GA_ROOT);
        if !own_window(root) {
            if wp.0 as u32 == WM_LBUTTONDOWN {
                CAPTURE_EPOCH.fetch_add(1, Ordering::Relaxed);
                DOWN_X.store(m.pt.x, Ordering::Relaxed);
                DOWN_Y.store(m.pt.y, Ordering::Relaxed);
                post(Event::Hide);
            }
            if wp.0 as u32 == WM_LBUTTONUP {
                let moved = (m.pt.x - DOWN_X.load(Ordering::Relaxed)).abs()
                    + (m.pt.y - DOWN_Y.load(Ordering::Relaxed)).abs()
                    > 5;
                let previous = LAST_UP.swap(m.time, Ordering::Relaxed);
                if moved || m.time.wrapping_sub(previous) < GetDoubleClickTime() {
                    request_capture(false, m.pt.x, m.pt.y);
                }
            }
        }
    }
    CallNextHookEx(None, code, wp, lp)
}
unsafe fn process_name(source: isize) -> Option<String> {
    let mut id = 0;
    GetWindowThreadProcessId(HWND(source as *mut _), Some(&mut id));
    let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, id).ok()?;
    let mut buffer = vec![0u16; 32768];
    let mut len = buffer.len() as u32;
    let ok =
        QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buffer.as_mut_ptr()), &mut len)
            .is_ok();
    let _ = CloseHandle(h);
    if !ok {
        return None;
    }
    Some(String::from_utf16_lossy(&buffer[..len as usize]).to_lowercase())
}
unsafe fn selection_rect(range: &IUIAutomationTextRange) -> Option<POINT> {
    let array = range.GetBoundingRectangles().ok()?;
    if array.is_null() {
        return None;
    }
    let point = (|| {
        let lo = SafeArrayGetLBound(array, 1).ok()?;
        let hi = SafeArrayGetUBound(array, 1).ok()?;
        if hi - lo + 1 < 4 {
            return None;
        }
        let mut data = std::ptr::null_mut();
        SafeArrayAccessData(array, &mut data).ok()?;
        let n = (hi - lo + 1) as usize;
        let values = std::slice::from_raw_parts(data as *const f64, n);
        let last = (n / 4 - 1) * 4;
        let x = values[last] + values[last + 2];
        let y = values[last + 1] + values[last + 3];
        let answer = if x.is_finite() && y.is_finite() {
            Some(POINT {
                x: x as i32,
                y: y as i32,
            })
        } else {
            None
        };
        let _ = SafeArrayUnaccessData(array);
        answer
    })();
    let _ = SafeArrayDestroy(array);
    point
}
unsafe fn capture_text(
    uia: &IUIAutomation,
    req: Capture,
    cfg: &Config,
    too_long: &mut bool,
) -> Option<(String, String, POINT)> {
    if GetForegroundWindow().0 as isize != req.source
        || CAPTURE_EPOCH.load(Ordering::Relaxed) != req.epoch
    {
        return None;
    }
    if !cfg.exclude_apps.is_empty() {
        if let Some(name) = process_name(req.source) {
            if cfg
                .exclude_apps
                .iter()
                .any(|s| !s.is_empty() && name.contains(&s.to_lowercase()))
            {
                return None;
            }
        }
    }
    let focus = uia.GetFocusedElement().ok();
    if let Some(ref e) = focus {
        if e.CurrentIsPassword().map(|b| b.as_bool()).unwrap_or(true) {
            return None;
        }
    }
    let point = POINT { x: req.x, y: req.y };
    let mut candidates = Vec::new();
    if let Some(e) = focus {
        candidates.push(e);
    }
    if let Ok(e) = uia.ElementFromPoint(point) {
        candidates.push(e);
    }
    let walker = uia.ControlViewWalker().ok();
    for first in candidates {
        let mut element = first;
        for _ in 0..5 {
            if element
                .CurrentIsPassword()
                .map(|b| b.as_bool())
                .unwrap_or(true)
            {
                break;
            }
            if element.CurrentProcessId().ok() == Some(std::process::id() as i32) {
                break;
            }
            if let Ok(pattern) =
                element.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId)
            {
                if let Ok(ranges) = pattern.GetSelection() {
                    let count = ranges.Length().ok()?;
                    if count > 32 {
                        *too_long = true;
                        return None;
                    }
                    let mut text = String::new();
                    let mut anchor = point;
                    let mut readonly = true;
                    for i in 0..count {
                        let range = ranges.GetElement(i).ok()?;
                        let remaining = cfg
                            .max_selection_length
                            .saturating_sub(text.chars().count());
                        let value = match range
                            .GetText((remaining.saturating_add(1).min(100001) * 2) as i32)
                        {
                            Ok(value) => value,
                            Err(_) => return None,
                        };
                        if !append_selection(
                            &mut text,
                            &value.to_string(),
                            cfg.max_selection_length,
                        ) {
                            *too_long = true;
                            return None;
                        }
                        if let Some(p) = selection_rect(&range) {
                            anchor = p;
                        }
                        if let Ok(value) = range.GetAttributeValue(UIA_IsReadOnlyAttributeId) {
                            if let Ok(ro) = bool::try_from(&value) {
                                readonly = ro;
                            }
                        }
                    }
                    if !text.trim().is_empty() {
                        if let Ok(value) = element
                            .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                        {
                            readonly = value
                                .CurrentIsReadOnly()
                                .map(|b| b.as_bool())
                                .unwrap_or(readonly);
                        }
                        if GetForegroundWindow().0 as isize == req.source {
                            return Some((
                                text,
                                if readonly {
                                    "read".into()
                                } else {
                                    "edit".into()
                                },
                                anchor,
                            ));
                        }
                    }
                }
            }
            let Some(ref walker) = walker else {
                break;
            };
            let Ok(parent) = walker.GetParentElement(&element) else {
                break;
            };
            element = parent;
        }
    }
    None
}
fn start_worker(rx: Receiver<Capture>, shared: Arc<Mutex<Config>>) {
    thread::spawn(move || unsafe {
        if CoInitializeEx(None, COINIT_MULTITHREADED).is_err() {
            eprintln!("[划词原生] UIAutomation COM初始化失败");
            return;
        }
        let uia: windows::core::Result<IUIAutomation> =
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER);
        let Ok(uia) = uia else {
            eprintln!("[划词原生] UIAutomation创建失败");
            CoUninitialize();
            return;
        };
        while let Ok(req) = rx.recv() {
            thread::sleep(Duration::from_millis(95));
            let cfg = shared.lock().unwrap_or_else(|e| e.into_inner()).clone();
            if !cfg.enabled {
                continue;
            }
            let mut too_long = false;
            if let Some((text, mode, p)) = capture_text(&uia, req, &cfg, &mut too_long) {
                if CAPTURE_EPOCH.load(Ordering::Relaxed) == req.epoch {
                    post(Event::Selection {
                        text,
                        mode,
                        x: p.x,
                        y: p.y,
                        source: req.source,
                        epoch: req.epoch,
                    });
                }
            } else if too_long && CAPTURE_EPOCH.load(Ordering::Relaxed) == req.epoch {
                post(Event::Notice("选区超过上限，请缩小选区后重试。"));
                eprintln!("[划词原生] 已拒绝超过上限的选区");
            } else if req.explicit {
                post(Event::Notice(
                    "未取得UIAutomation选区。可在设置页手动粘贴文字后运行；本程序不会模拟复制。",
                ));
            }
        }
        drop(uia);
        CoUninitialize();
    });
}
fn start_speech(text: String, epoch: u32) {
    thread::spawn(move || unsafe {
        if CoInitializeEx(None, COINIT_MULTITHREADED).is_err() {
            post(Event::SpeechResult {
                epoch,
                error: Some("系统语音COM初始化失败".into()),
            });
            return;
        }
        let result = (|| -> windows::core::Result<()> {
            let voice: ISpVoice = CoCreateInstance(&SpVoice, None, CLSCTX_INPROC_SERVER)?;
            let _token = voice.GetVoice()?;
            if SPEECH_EPOCH.load(Ordering::Relaxed) != epoch {
                return Ok(());
            }
            let input = wide(&text);
            voice.Speak(
                PCWSTR(input.as_ptr()),
                (SPF_ASYNC.0 | SPF_PURGEBEFORESPEAK.0 | SPF_IS_NOT_XML.0) as u32,
                None,
            )?;
            eprintln!("[划词原生] 系统朗读已开始");
            let done = voice.SpeakCompleteEvent();
            loop {
                if SPEECH_EPOCH.load(Ordering::Relaxed) != epoch {
                    voice.Speak(PCWSTR::null(), SPF_PURGEBEFORESPEAK.0 as u32, None)?;
                    eprintln!("[划词原生] 系统朗读已取消");
                    break;
                }
                let wait = WaitForSingleObject(done, 120);
                if wait == WAIT_OBJECT_0 {
                    break;
                }
                if wait == WAIT_FAILED {
                    return Err(windows::core::Error::from_win32());
                }
            }
            Ok(())
        })();
        let error = result
            .err()
            .map(|e| format!("系统朗读不可用，请检查Windows已安装的语音和输出设备。{}", e));
        if error.is_some() {
            eprintln!("[划词原生] 系统朗读失败，语音或输出设备不可用");
        }
        if SPEECH_EPOCH.load(Ordering::Relaxed) == epoch {
            post(Event::SpeechResult { epoch, error });
        }
        CoUninitialize();
    });
}
unsafe fn child(
    class: PCWSTR,
    text: &str,
    style: WINDOW_STYLE,
    parent: HWND,
    id: usize,
) -> windows::core::Result<HWND> {
    let title = wide(text);
    CreateWindowExW(
        WINDOW_EX_STYLE::default(),
        class,
        PCWSTR(title.as_ptr()),
        WS_CHILD | WS_VISIBLE | style,
        0,
        0,
        0,
        0,
        parent,
        HMENU(id as *mut _),
        GetModuleHandleW(None)?,
        None,
    )
}
unsafe fn window_text(hwnd: HWND) -> String {
    let n = GetWindowTextLengthW(hwnd).max(0) as usize;
    let mut b = vec![0; n + 1];
    let n = GetWindowTextW(hwnd, &mut b);
    String::from_utf16_lossy(&b[..n.max(0) as usize])
}
unsafe fn copy_text(owner: HWND, text: &str) -> windows::core::Result<()> {
    let value = wide(text);
    OpenClipboard(owner)?;
    let result = (|| {
        let memory = GlobalAlloc(GMEM_MOVEABLE, value.len() * 2)?;
        let p = GlobalLock(memory) as *mut u16;
        if p.is_null() {
            let _ = GlobalFree(memory);
            return Err(windows::core::Error::from_win32());
        }
        std::ptr::copy_nonoverlapping(value.as_ptr(), p, value.len());
        let _ = GlobalUnlock(memory);
        if let Err(e) = EmptyClipboard() {
            let _ = GlobalFree(memory);
            return Err(e);
        }
        if let Err(e) = SetClipboardData(13, HANDLE(memory.0)) {
            let _ = GlobalFree(memory);
            return Err(e);
        }
        Ok(())
    })();
    let _ = CloseClipboard();
    result
}
fn rgb(r: u8, g: u8, b: u8) -> COLORREF {
    COLORREF(r as u32 | ((g as u32) << 8) | ((b as u32) << 16))
}
unsafe fn system_dark() -> bool {
    let mut light = 1u32;
    let mut size = 4u32;
    let result = RegGetValueW(
        HKEY_CURRENT_USER,
        w!("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize"),
        w!("AppsUseLightTheme"),
        RRF_RT_REG_DWORD,
        None,
        Some((&mut light as *mut u32).cast()),
        Some(&mut size),
    );
    result == ERROR_SUCCESS && light == 0
}
fn accent(s: &str) -> COLORREF {
    let s = s.trim_start_matches('#');
    if s.len() == 6 {
        if let Ok(n) = u32::from_str_radix(s, 16) {
            return rgb((n >> 16) as u8, (n >> 8) as u8, n as u8);
        }
    }
    rgb(99, 102, 241)
}
#[derive(Clone, Copy)]
struct UiTheme {
    background: COLORREF,
    card: COLORREF,
    foreground: COLORREF,
    muted: COLORREF,
    border: COLORREF,
    hover: COLORREF,
    primary: COLORREF,
    background_brush: HBRUSH,
    card_brush: HBRUSH,
}
unsafe fn set_theme(config: &Config) {
    let dark = config.theme == "dark"
        || (matches!(config.theme.as_str(), "auto" | "system") && system_dark());
    let (background, card, foreground, muted, border, hover) = if dark {
        (rgb(29, 30, 36), rgb(37, 38, 46), rgb(237, 237, 244),
         rgb(161, 162, 180), rgb(63, 64, 77), rgb(54, 52, 70))
    } else {
        (rgb(247, 247, 251), rgb(255, 255, 255), rgb(39, 40, 52),
         rgb(119, 121, 139), rgb(227, 227, 237), rgb(239, 236, 251))
    };
    let theme = UiTheme {
        background, card, foreground, muted, border, hover,
        primary: accent(&config.accent),
        background_brush: CreateSolidBrush(background),
        card_brush: CreateSolidBrush(card),
    };
    UI_THEME.with(|cell| {
        if let Some(old) = cell.replace(Some(theme)) {
            let _ = DeleteObject(old.background_brush);
            let _ = DeleteObject(old.card_brush);
        }
    });
}
unsafe fn clear_theme() {
    UI_THEME.with(|cell| {
        if let Some(old) = cell.borrow_mut().take() {
            let _ = DeleteObject(old.background_brush);
            let _ = DeleteObject(old.card_brush);
        }
    });
}
fn theme() -> Option<UiTheme> {
    UI_THEME.with(|cell| *cell.borrow())
}
unsafe fn round_box(dc: HDC, rect: RECT, radius: i32, fill: COLORREF, border: COLORREF) {
    let brush = CreateSolidBrush(fill);
    let pen = CreatePen(PS_SOLID, 1, border);
    let old_brush = SelectObject(dc, brush);
    let old_pen = SelectObject(dc, pen);
    let _ = RoundRect(dc, rect.left, rect.top, rect.right, rect.bottom, radius, radius);
    SelectObject(dc, old_pen);
    SelectObject(dc, old_brush);
    let _ = DeleteObject(pen);
    let _ = DeleteObject(brush);
}
fn skill_icon(skill: &Skill) -> &str {
    if matches!(skill.kind.as_str(), "copy" | "speak") {
        return skill.kind.as_str();
    }
    match skill.id.as_str() {
        "shorten" => "rewrite",
        "copy" | "ask" | "summarize" | "translate" | "polish" | "rewrite" | "explain" | "speak" => skill.id.as_str(),
        _ => skill.kind.as_str(),
    }
}
unsafe fn draw_icon(dc: HDC, kind: &str, x: i32, y: i32, scale: f64, color: COLORREF) {
    let p = |a: f64, b: f64| POINT {
        x: x + (a * scale).round() as i32,
        y: y + (b * scale).round() as i32,
    };
    let line = |points: &[(f64, f64)]| {
        let points: Vec<POINT> = points.iter().map(|&(a, b)| p(a, b)).collect();
        let _ = Polyline(dc, &points);
    };
    let pen = CreatePen(PS_SOLID, (1.4 * scale).round().max(1.0) as i32, color);
    let old_pen = SelectObject(dc, pen);
    let old_brush = SelectObject(dc, GetStockObject(NULL_BRUSH));
    match kind {
        "copy" => {
            let a = p(5.0, 5.0); let b = p(14.0, 15.0);
            let _ = RoundRect(dc, a.x, a.y, b.x, b.y, 2, 2);
            line(&[(3.0, 11.0), (1.5, 11.0), (1.5, 1.5), (10.0, 1.5), (10.0, 3.0)]);
        }
        "ask" => {
            let a = p(1.0, 1.5); let b = p(15.0, 12.0);
            let _ = RoundRect(dc, a.x, a.y, b.x, b.y, 4, 4);
            line(&[(4.0, 11.5), (4.0, 15.0), (8.0, 11.5)]);
            line(&[(4.0, 5.0), (12.0, 5.0)]);
            line(&[(4.0, 8.0), (9.0, 8.0)]);
        }
        "summarize" => {
            for (row, end) in [(3.0, 14.0), (7.5, 14.0), (12.0, 10.0)] {
                line(&[(2.0, row), (end, row)]);
            }
        }
        "translate" => {
            line(&[(1.0, 10.0), (4.0, 2.0), (7.0, 10.0)]);
            line(&[(2.2, 7.0), (5.8, 7.0)]);
            line(&[(8.0, 5.0), (15.0, 5.0)]);
            line(&[(11.5, 2.0), (11.5, 5.0)]);
            line(&[(9.0, 7.0), (14.0, 14.0)]);
            line(&[(14.0, 6.0), (12.5, 10.0), (8.0, 14.0)]);
        }
        "polish" | "rewrite" => {
            line(&[(2.0, 14.0), (3.0, 10.0), (11.0, 2.0), (14.0, 5.0), (6.0, 13.0), (2.0, 14.0)]);
            line(&[(9.0, 4.0), (12.0, 7.0)]);
            line(&[(9.0, 14.0), (15.0, 14.0)]);
        }
        "more" => line(&[(4.0, 6.0), (8.0, 10.0), (12.0, 6.0)]),
        "send" => {
            line(&[(8.0, 13.0), (8.0, 3.0)]);
            line(&[(4.0, 7.0), (8.0, 3.0), (12.0, 7.0)]);
        }
        "close" => {
            line(&[(4.5, 4.5), (11.5, 11.5)]);
            line(&[(11.5, 4.5), (4.5, 11.5)]);
        }
        "settings" => {
            let points: Vec<(f64, f64)> = (0..=32).map(|i| {
                let angle = i as f64 * std::f64::consts::PI / 16.0;
                let r = if i % 4 == 0 || i % 4 == 3 { 7.0 } else { 5.5 };
                (8.0 + r * angle.cos(), 8.0 + r * angle.sin())
            }).collect();
            line(&points);
            let a = p(5.5, 5.5); let b = p(10.5, 10.5);
            let _ = Ellipse(dc, a.x, a.y, b.x, b.y);
        }
        "explain" => {
            let a = p(1.0, 1.0); let b = p(15.0, 15.0);
            let _ = Ellipse(dc, a.x, a.y, b.x, b.y);
            line(&[(8.0, 7.0), (8.0, 12.0)]);
            line(&[(8.0, 4.0), (8.0, 5.0)]);
        }
        "speak" => {
            line(&[(1.0, 6.0), (4.0, 6.0), (8.0, 2.0), (8.0, 14.0), (4.0, 10.0), (1.0, 10.0), (1.0, 6.0)]);
            line(&[(11.0, 5.0), (13.0, 8.0), (11.0, 11.0)]);
        }
        _ => {
            let brush = CreateSolidBrush(color);
            let previous = SelectObject(dc, brush);
            let points: Vec<POINT> = [(8.0, 0.5), (10.0, 5.5), (15.5, 8.0), (10.0, 10.0),
                (8.0, 15.5), (6.0, 10.0), (0.5, 8.0), (6.0, 5.5)]
                .iter().map(|&(a, b)| p(a, b)).collect();
            let _ = Polygon(dc, &points);
            SelectObject(dc, previous);
            let _ = DeleteObject(brush);
        }
    }
    SelectObject(dc, old_brush);
    SelectObject(dc, old_pen);
    let _ = DeleteObject(pen);
}
unsafe extern "system" fn question_proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if msg == 0x010D { IME_COMPOSING.store(true, Ordering::Relaxed); }
    if msg == 0x010E {
        IME_COMPOSING.store(false, Ordering::Relaxed);
        IME_ENDED.with(|cell| *cell.borrow_mut() = Some(Instant::now()));
    }
    let ime_just_ended = IME_ENDED.with(|cell| cell.borrow().is_some_and(|ended| ended.elapsed() < Duration::from_millis(180)));
    if msg == WM_KEYDOWN && wp.0 == VK_RETURN.0 as usize
        && !IME_COMPOSING.load(Ordering::Relaxed) && !ime_just_ended
        && GetKeyState(VK_SHIFT.0 as i32) >= 0
    {
        if lp.0 & (1isize << 30) == 0 {
            let _ = PostMessageW(HWND(RESULT.load(Ordering::Relaxed) as *mut _),
                WM_COMMAND, WPARAM(ID_ASK), LPARAM(0));
        }
        return LRESULT(0);
    }
    if msg == WM_CHAR && wp.0 == 13 { return LRESULT(0); }
    let previous: WNDPROC = std::mem::transmute(QUESTION_PROC.load(Ordering::Relaxed));
    CallWindowProcW(previous, hwnd, msg, wp, lp)
}
impl App {
    unsafe fn create(
        config: Config,
        shared: Arc<Mutex<Config>>,
        rx: Receiver<Event>,
        demo: bool,
    ) -> windows::core::Result<Self> {
        set_theme(&config);
        let instance = GetModuleHandleW(None)?;
        let class = WNDCLASSW {
            style: CS_DROPSHADOW,
            lpfnWndProc: Some(wndproc),
            hInstance: instance.into(),
            lpszClassName: w!("DSHSelectionToolbarWindow"),
            hCursor: LoadCursorW(None, IDC_ARROW)?,
            hbrBackground: HBRUSH::default(),
            ..Default::default()
        };
        if RegisterClassW(&class) == 0 {
            return Err(windows::core::Error::from_win32());
        }
        let toolbar = CreateWindowExW(
            WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST,
            class.lpszClassName,
            w!("DSH AI划词工具栏"),
            WS_POPUP,
            0,
            0,
            100,
            48,
            None,
            None,
            instance,
            None,
        )?;
        let result = CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_CONTROLPARENT,
            class.lpszClassName,
            w!("DSH AI · 结果气泡"),
            WS_POPUP | WS_CLIPCHILDREN,
            0,
            0,
            440,
            330,
            None,
            None,
            instance,
            None,
        )?;
        let menu = CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_TOPMOST,
            class.lpszClassName,
            w!("DSH AI · 更多技能"),
            WS_POPUP,
            0,
            0,
            200,
            100,
            None,
            None,
            instance,
            None,
        )?;
        TOOLBAR.store(toolbar.0 as isize, Ordering::Relaxed);
        RESULT.store(result.0 as isize, Ordering::Relaxed);
        MENU_WND.store(menu.0 as isize, Ordering::Relaxed);
        let heading = child(w!("STATIC"), "AI 助手", STATIC_LEFT_NO_WRAP, result, 213)?;
        let summary = child(w!("STATIC"), "选中文字，即可开始处理", STATIC_LEFT_NO_WRAP, result, 214)?;
        let status = child(
            w!("STATIC"),
            "等待执行技能",
            WINDOW_STYLE(2),
            result,
            210,
        )?;
        let output = child(
            w!("EDIT"),
            "",
            WS_TABSTOP
                | WS_VSCROLL
                | WINDOW_STYLE((ES_MULTILINE | ES_AUTOVSCROLL | ES_READONLY) as u32),
            result,
            211,
        )?;
        let question = child(
            w!("EDIT"),
            "",
            WINDOW_STYLE(ES_AUTOHSCROLL as u32) | WS_TABSTOP,
            result,
            212,
        )?;
        let question_label = child(w!("STATIC"), "继续追问", STATIC_LEFT_NO_WRAP, result, 215)?;
        let mut controls = Vec::new();
        for (id, label) in [
            (ID_COPY, "复制结果"),
            (ID_ASK, "发送追问"),
            (ID_CANCEL, "取消生成"),
        ] {
            controls.push((
                child(
                    w!("BUTTON"),
                    label,
                    WS_TABSTOP | WINDOW_STYLE(BS_OWNERDRAW as u32),
                    result,
                    id,
                )?,
                id,
            ));
        }
        let result_scale = GetDpiForWindow(result).max(96) as f64 / 96.0;
        let _ = SetWindowPos(result, None, 0, 0, (440.0 * result_scale).round() as i32,
            (330.0 * result_scale).round() as i32, SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
        let font = CreateFontW(
            -(14.0 * result_scale).round() as i32,
            0,
            0,
            0,
            400,
            0,
            0,
            0,
            1,
            0,
            0,
            5,
            0,
            w!("Microsoft YaHei UI"),
        );
        let heading_font = CreateFontW(-(17.0 * result_scale).round() as i32, 0, 0, 0, 600, 0, 0, 0, 1, 0, 0, 5, 0, w!("Microsoft YaHei UI"));
        SendMessageW(heading, WM_SETFONT, WPARAM(heading_font.0 as usize), LPARAM(1));
        for hwnd in [status, summary, output, question, question_label]
            .into_iter()
            .chain(controls.iter().map(|c| c.0))
        {
            SendMessageW(hwnd, WM_SETFONT, WPARAM(font.0 as usize), LPARAM(1));
        }
        SendMessageW(output, EM_SETLIMITTEXT, WPARAM(2_000_000), LPARAM(0));
        SendMessageW(question, EM_SETLIMITTEXT, WPARAM(16000), LPARAM(0));
        SendMessageW(question, EM_SETCUEBANNER, WPARAM(1),
            LPARAM(wide("继续追问…  Enter 发送，输入法选词时不发送").as_ptr() as isize));
        QUESTION_PROC.store(SetWindowLongPtrW(question, GWLP_WNDPROC, question_proc as *const () as isize), Ordering::Relaxed);
        let mut app = Self {
            toolbar,
            result,
            menu,
            menu_open: false,
            menu_items: Vec::new(),
            menu_hover: None,
            menu_item_rects: Vec::new(),
            output,
            question,
            question_label,
            status,
            heading,
            summary,
            controls,
            config,
            shared,
            rx,
            selected: String::new(),
            mode: "read".into(),
            anchor: POINT { x: 400, y: 300 },
            source: 0,
            result_text: String::new(),
            active_id: String::new(),
            active_skill: String::new(),
            active_text: String::new(),
            active_mode: "read".into(),
            counter: 0,
            font,
            toolbar_font: HFONT::default(),
            heading_font,
            hover: None,
            request_started: None,
            elapsed_secs: 0,
            status_note: "等待执行技能".into(),
            phase: String::new(),
            pending_previous: String::new(),
            request_question: None,
            request_previous: String::new(),
            error_text: String::new(),
            speech_running: false,
            last_page_push: String::new(),
            controls_hidden: false,
            scale: 1.0,
            width: 600,
            height: 48,
            labels: Vec::new(),
            demo_until: if demo {
                Some(Instant::now() + Duration::from_secs(45))
            } else {
                None
            },
        };
        app.layout_result();
        app.layout_toolbar();
        app.update_controls();
        SetTimer(toolbar, 1, 40, None);
        if RegisterHotKey(
            toolbar,
            HOTKEY,
            MOD_CONTROL | MOD_SHIFT | MOD_NOREPEAT,
            VK_SPACE.0 as u32,
        )
        .is_err()
        {
            eprintln!("[划词原生] 全局热键注册失败，可能已被占用");
        }
        let notify_source = EVENTS.get().cloned();
        if webview::attach(
            result,
            include_str!("../../assets/bubble.html"),
            Box::new(move |text: String| {
                if let (Some(tx), Ok(value)) = (notify_source.clone(), serde_json::from_str::<Value>(&text)) {
                    let _ = tx.send(Event::Input(value));
                }
            }),
        ) {
            eprintln!("[划词原生] 气泡页面初始化已提交");
        }
        Ok(app)
    }
    fn skills(&self) -> &[Skill] {
        if self.mode == "edit" {
            &self.config.edit_skills
        } else {
            &self.config.read_skills
        }
    }
    unsafe fn layout_toolbar(&mut self) {
        self.scale = self.config.toolbar_scale.clamp(0.75, 1.8)
            * GetDpiForWindow(self.toolbar).max(96) as f64 / 96.0;
        let unit = |n: f64| (n * self.scale).round() as i32;
        self.height = unit(38.0);
        if !self.toolbar_font.is_invalid() { let _ = DeleteObject(self.toolbar_font); }
        self.toolbar_font = CreateFontW(-unit(13.0), 0, 0, 0, 400, 0, 0, 0, 1, 0, 0, 5, 0, w!("Microsoft YaHei UI"));
        self.hover = None;
        let mut x = unit(6.0);
        self.labels.clear();
        self.labels.push((String::new(), 900, RECT {
            left: x, top: unit(6.0), right: x + unit(26.0), bottom: self.height - unit(6.0),
        }));
        x += unit(30.0);
        let visible: Vec<Skill> = self.skills().iter().take(5).cloned().collect();
        let widest = visible
            .iter()
            .map(|skill| measure_text(self.toolbar, self.toolbar_font, &skill.name))
            .max()
            .unwrap_or(0);
        let button_width = (widest + unit(35.0)).clamp(unit(56.0), unit(140.0));
        for (i, skill) in visible.iter().enumerate() {
            let width = button_width;
            self.labels.push((skill.name.clone(), 100 + i, RECT {
                left: x, top: unit(6.0), right: x + width, bottom: self.height - unit(6.0),
            }));
            x += width + unit(1.0);
        }
        x += unit(5.0);
        for id in [901] {
            self.labels.push((String::new(), id, RECT {
                left: x, top: unit(6.0), right: x + unit(26.0), bottom: self.height - unit(6.0),
            }));
            x += unit(28.0);
        }
        self.width = x + unit(5.0);
        eprintln!(
            "[划词原生] 工具条布局 宽={} 高={} 按钮={:?}",
            self.width,
            self.height,
            self.labels.iter().map(|(name, id, rect)| format!("{}#{}:{}", name, id, rect.right - rect.left)).collect::<Vec<_>>()
        );
        let _ = SetWindowPos(self.toolbar, HWND_TOPMOST, 0, 0, self.width, self.height, SWP_NOMOVE | SWP_NOACTIVATE);
        let region = CreateRoundRectRgn(0, 0, self.width + 1, self.height + 1, unit(14.0), unit(14.0));
        if SetWindowRgn(self.toolbar, region, true) == 0 { let _ = DeleteObject(region); }
        let _ = InvalidateRect(self.toolbar, None, false);
    }
    unsafe fn show_selection(&mut self, text: String, mode: String, x: i32, y: i32, source: isize) {
        if !self.config.enabled {
            return;
        }
        self.selected = clipped(&text, self.config.max_selection_length.clamp(1, 100000));
        if self.selected.trim().is_empty() {
            return;
        }
        self.mode = if mode == "edit" {
            "edit".into()
        } else {
            "read".into()
        };
        self.source = source;
        self.anchor = POINT { x, y };
        self.layout_toolbar();
        let monitor = MonitorFromPoint(self.anchor, MONITOR_DEFAULTTONEAREST);
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        let _ = GetMonitorInfoW(monitor, &mut info);
        let work = info.rcWork;
        let mut left = x - self.width / 2;
        let mut top = y + 10;
        if top + self.height > work.bottom - 8 {
            top = y - self.height - 16;
        }
        left = left.clamp(
            work.left + 8,
            (work.right - self.width - 8).max(work.left + 8),
        );
        top = top.clamp(
            work.top + 8,
            (work.bottom - self.height - 8).max(work.top + 8),
        );
        let _ = SetWindowPos(
            self.toolbar,
            HWND_TOPMOST,
            left,
            top,
            self.width,
            self.height,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
        let _ = ShowWindow(self.toolbar, SW_SHOWNOACTIVATE);
        let _ = InvalidateRect(self.toolbar, None, false);
        eprintln!(
            "[划词原生] 工具条定位 left={} top={} 尺寸={}x{} 可见={}",
            left, top, self.width, self.height, IsWindowVisible(self.toolbar).as_bool()
        );
    }
    unsafe fn layout_result(&self) {
        let mut rc = RECT::default();
        let _ = GetClientRect(self.result, &mut rc);
        let scale = GetDpiForWindow(self.result).max(96) as f64 / 96.0;
        let u = |v: f64| (v * scale).round() as i32;
        let width = rc.right.max(u(320.0));
        let height = rc.bottom.max(u(300.0));
        let _ = MoveWindow(self.heading, u(44.0), u(12.0), width - u(122.0), u(24.0), true);
        let _ = MoveWindow(self.summary, u(44.0), u(36.0), width - u(64.0), u(16.0), true);
        let _ = MoveWindow(self.output, u(18.0), u(60.0), width - u(36.0), height - u(172.0), true);
        let _ = MoveWindow(self.status, width - u(212.0), height - u(96.0), u(196.0), u(20.0), true);
        let _ = MoveWindow(self.question, u(16.0), height - u(64.0), width - u(88.0), u(30.0), true);
        let _ = MoveWindow(self.question_label, 0, 0, 0, 0, true);
        for (hwnd, id) in &self.controls {
            let (x, y, w, h) = match *id {
                ID_COPY => (u(16.0), height - u(100.0), u(28.0), u(28.0)),
                ID_CANCEL => (u(50.0), height - u(100.0), u(28.0), u(28.0)),
                ID_ASK => (width - u(60.0), height - u(65.0), u(32.0), u(32.0)),
                _ => (u(16.0), height - u(100.0), u(28.0), u(28.0)),
            };
            let _ = MoveWindow(*hwnd, x, y, w, h, true);
        }
        let pill = CreateRoundRectRgn(0, 0, width - u(88.0) + 1, u(30.0) + 1, u(15.0), u(15.0));
        if SetWindowRgn(self.question, pill, true) == 0 { let _ = DeleteObject(pill); }
        let _ = InvalidateRect(self.result, None, true);
        webview::sync_bounds();
    }
    unsafe fn paint(&self) {
        let mut ps = PAINTSTRUCT::default();
        let dc = BeginPaint(self.toolbar, &mut ps);
        if let Some(colors) = theme() {
            let u = |v: f64| (v * self.scale).round() as i32;
            round_box(dc, RECT { left: 0, top: 0, right: self.width, bottom: self.height }, u(14.0), colors.background, colors.border);
            let old = SelectObject(dc, self.toolbar_font);
            SetBkMode(dc, TRANSPARENT);
            for (label, id, rect) in &self.labels {
                if self.hover == Some(*id) && *id != 900 {
                    round_box(dc, *rect, u(9.0), colors.hover, colors.hover);
                }
                let (kind, color) = match *id {
                    900 => ("brand", rgb(132, 101, 221)),
                    901 => ("more", colors.muted),
                    _ => (self.skills().get(id - 100).map(skill_icon).unwrap_or("brand"), colors.foreground),
                };
                let icon_x = if *id >= 900 { rect.left + u(6.0) } else { rect.left + u(8.0) };
                draw_icon(dc, kind, icon_x, (self.height - u(14.0)) / 2, self.scale, color);
                if !label.is_empty() {
                    let mut text: Vec<u16> = label.encode_utf16().collect();
                    let mut text_rect = RECT { left: rect.left + u(26.0), right: rect.right - u(5.0), ..*rect };
                    SetTextColor(dc, colors.foreground);
                    DrawTextW(dc, &mut text, &mut text_rect, DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS);
                }
                if *id == 901 {
                    let separator = RECT { left: rect.left - u(4.0), right: rect.left - u(4.0) + 1, top: u(12.0), bottom: self.height - u(12.0) };
                    let b = CreateSolidBrush(colors.border);
                    FillRect(dc, &separator, b);
                    let _ = DeleteObject(b);
                }
            }
            SelectObject(dc, old);
        }
        let _ = EndPaint(self.toolbar, &ps);
    }
    unsafe fn paint_result(&self) {
        let mut ps = PAINTSTRUCT::default();
        let dc = BeginPaint(self.result, &mut ps);
        if let Some(colors) = theme() {
            let mut rc = RECT::default();
            let _ = GetClientRect(self.result, &mut rc);
            FillRect(dc, &rc, colors.background_brush);
            let scale = GetDpiForWindow(self.result).max(96) as f64 / 96.0;
            let u = |v: f64| (v * scale).round() as i32;
            round_box(dc, RECT { left: u(15.0), top: u(56.0), right: rc.right - u(15.0), bottom: rc.bottom - u(104.0) }, u(13.0), colors.card, colors.border);
            round_box(dc, RECT { left: u(15.0), top: rc.bottom - u(70.0), right: rc.right - u(72.0), bottom: rc.bottom - u(28.0) }, u(15.0), colors.card, colors.border);
            let avatar = CreateSolidBrush(colors.primary);
            let old_brush = SelectObject(dc, avatar);
            let old_pen = SelectObject(dc, GetStockObject(NULL_PEN));
            let _ = Ellipse(dc, u(16.0), u(15.0), u(36.0), u(35.0));
            SelectObject(dc, old_pen);
            SelectObject(dc, old_brush);
            let _ = DeleteObject(avatar);
        }
        let _ = EndPaint(self.result, &ps);
    }
    unsafe fn draw_button(&self, item: &DRAWITEMSTRUCT) {
        if let Some(colors) = theme() {
            let id = item.CtlID as usize;
            let enabled = IsWindowEnabled(item.hwndItem).as_bool();
            let pressed = item.itemState.0 & ODS_SELECTED.0 != 0;
            let scale = GetDpiForWindow(self.result).max(96) as f64 / 96.0;
            let rect = item.rcItem;
            FillRect(item.hDC, &rect, colors.background_brush);
            let cx = (rect.left + rect.right) / 2;
            let cy = (rect.top + rect.bottom) / 2;
            let icon = (8.0 * scale).round() as i32;
            if id == ID_ASK {
                let fill = if enabled { colors.primary } else { colors.hover };
                let radius = ((rect.right - rect.left).min(rect.bottom - rect.top) / 2).max(1);
                let brush = CreateSolidBrush(fill);
                let pen = CreatePen(PS_SOLID, 1, fill);
                let old_brush = SelectObject(item.hDC, brush);
                let old_pen = SelectObject(item.hDC, pen);
                let _ = Ellipse(item.hDC, cx - radius, cy - radius, cx + radius, cy + radius);
                SelectObject(item.hDC, old_pen);
                SelectObject(item.hDC, old_brush);
                let _ = DeleteObject(brush);
                let _ = DeleteObject(pen);
                draw_icon(item.hDC, "send", cx - icon, cy - icon, scale, if enabled { rgb(255, 255, 255) } else { colors.muted });
            } else {
                if pressed || self.hover == Some(id) {
                    round_box(item.hDC, rect, (8.0 * scale).round() as i32, colors.hover, colors.hover);
                }
                let kind = if id == ID_COPY { "copy" } else { "close" };
                draw_icon(item.hDC, kind, cx - icon, cy - icon, scale, if enabled { colors.foreground } else { colors.muted });
            }
        }
    }
    unsafe fn refresh_status(&mut self) {
        if let Some(started) = self.request_started { self.elapsed_secs = started.elapsed().as_secs(); }
        let text = if self.request_started.is_some() || self.elapsed_secs > 0 {
            format!("{} · {} 秒", self.status_note, self.elapsed_secs)
        } else { self.status_note.clone() };
        let _ = SetWindowTextW(self.status, PCWSTR(wide(&text).as_ptr()));
    }
    unsafe fn set_status(&mut self, text: &str) {
        self.status_note = text.into();
        self.refresh_status();
    }
    unsafe fn bubble_theme(&self) -> &'static str {
        match self.config.theme.as_str() {
            "dark" => "dark",
            "light" => "light",
            _ => if system_dark() { "dark" } else { "light" },
        }
    }
    fn displayed_text(&self) -> &str {
        if self.result_text.is_empty() { &self.pending_previous } else { &self.result_text }
    }
    unsafe fn bubble_payload(&self) -> Value {
        let title = self
            .config
            .read_skills
            .iter()
            .chain(self.config.edit_skills.iter())
            .find(|skill| skill.id == self.active_skill)
            .map(|skill| skill.name.clone())
            .unwrap_or_else(|| window_text(self.heading));
        let text = self.displayed_text();
        json!({
            "theme": self.bubble_theme(),
            "accent": self.config.accent,
            "title": title,
            "summary": format!("选区 · {} 字", self.active_text.chars().count()),
            "langs": self.active_skill == "translate",
            "text": text,
            "error": self.error_text,
            "status": self.status_note,
            "running": !self.active_id.is_empty(),
            "speechRunning": self.speech_running,
            "canRetry": !self.active_skill.is_empty(),
            "canAsk": !self.active_skill.is_empty(),
        })
    }
    unsafe fn push_bubble(&mut self, force: bool) {
        if !webview::is_ready() {
            return;
        }
        if !self.controls_hidden {
            for hwnd in [self.heading, self.summary, self.output, self.status, self.question, self.question_label]
                .into_iter()
                .chain(self.controls.iter().map(|c| c.0))
            {
                let _ = ShowWindow(hwnd, SW_HIDE);
            }
            self.controls_hidden = true;
            eprintln!("[划词原生] 气泡接管显示，旧控件已隐藏");
        }
        let text = self.bubble_payload().to_string();
        if force || text != self.last_page_push {
            self.last_page_push = text.clone();
            webview::post_json(&text);
        }
    }
    unsafe fn update_controls(&self) {
        for &(hwnd, id) in &self.controls {
            let enabled = match id {
                ID_COPY => !self.displayed_text().is_empty(),
                ID_ASK => !self.active_skill.is_empty() && !window_text(self.question).trim().is_empty(),
                ID_CANCEL => !self.active_id.is_empty() || self.speech_running,
                _ => true,
            };
            let _ = EnableWindow(hwnd, enabled);
            let _ = InvalidateRect(hwnd, None, true);
        }
    }
    unsafe fn show_answer(&self, text: &str) {
        let text = text.replace("\r\n", "\n").replace('\n', "\r\n");
        let _ = SetWindowTextW(self.output, PCWSTR(wide(&text).as_ptr()));
    }
    unsafe fn update_summary(&self) {
        let compact = self.active_text.split_whitespace().collect::<Vec<_>>().join(" ");
        let text = format!("选区 · {} 字   {}", self.active_text.chars().count(), clipped(&compact, 90));
        let _ = SetWindowTextW(self.summary, PCWSTR(wide(&text).as_ptr()));
    }
    unsafe fn launch_skill(&mut self, index: usize, question: Option<String>) {
        self.close_menu();
        let Some(skill) = self.skills().get(index).cloned() else {
            return;
        };
        if self.selected.trim().is_empty() {
            return;
        }
        if is_copy_skill(&skill) {
            let copied = copy_text(self.toolbar, &self.selected).is_ok();
            let _ = ShowWindow(self.toolbar, SW_HIDE);
            if copied {
                eprintln!("[划词原生] 用户已复制选区");
            } else {
                eprintln!("[划词原生] 复制选区失败，剪贴板暂不可用");
                let _ = MessageBoxW(
                    self.toolbar,
                    w!("无法打开或写入系统剪贴板，请稍后重试。"),
                    w!("复制未完成"),
                    MB_OK | MB_ICONWARNING,
                );
            }
            return;
        }
        if skill.kind == "speak" || skill.id == "speak" {
            self.cancel();
            self.active_skill.clear();
            self.error_text.clear();
            self.result_text = self.selected.clone();
            let epoch = SPEECH_EPOCH.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
            let _ = SetWindowTextW(self.output, PCWSTR(wide(&self.selected).as_ptr()));
            self.speech_running = true;
            self.request_started = Some(Instant::now());
            self.elapsed_secs = 0;
            let _ = SetWindowTextW(self.heading, w!("系统朗读"));
            self.active_text = self.selected.clone();
            self.update_summary();
            self.set_status("正在使用系统语音朗读 · 可取消");
            self.update_controls();
            let _ = ShowWindow(self.toolbar, SW_HIDE);
            self.show_result(true);
            start_speech(self.selected.clone(), epoch);
            return;
        }
        self.cancel();
        self.counter += 1;
        self.active_id = format!("native-{}-{}", std::process::id(), self.counter);
        self.active_skill = skill.id.clone();
        self.active_text = self.selected.clone();
        self.active_mode = self.mode.clone();
        self.request_question = question.clone();
        self.request_previous.clear();
        self.error_text.clear();
        self.result_text.clear();
        self.pending_previous.clear();
        self.request_started = Some(Instant::now());
        self.elapsed_secs = 0;
        self.phase = "connecting".into();
        let _ = SetWindowTextW(self.heading, PCWSTR(wide(&skill.name).as_ptr()));
        let _ = SetWindowTextW(self.question, w!(""));
        self.update_summary();
        self.show_answer("");
        self.set_status("正在连接模型…");
        self.update_controls();
        let _ = ShowWindow(self.toolbar, SW_HIDE);
        self.show_result(true);
        emit(
            json!({"type":"run","requestId":self.active_id,"skillId":skill.id,"text":self.active_text,"mode":self.active_mode,"question":question}),
        );
        eprintln!(
            "[划词原生] 请求阶段 id={} phase=connecting",
            self.active_id
        );
    }
    unsafe fn apply_bubble_region(&self) {
        let mut rc = RECT::default();
        let _ = GetClientRect(self.result, &mut rc);
        let scale = GetDpiForWindow(self.result).max(96) as f64 / 96.0;
        let radius = (14.0 * scale).round() as i32;
        let region = CreateRoundRectRgn(0, 0, rc.right + 1, rc.bottom + 1, radius, radius);
        if SetWindowRgn(self.result, region, true) == 0 { let _ = DeleteObject(region); }
    }
    unsafe fn place_bubble(&self) {
        let mut bar = RECT::default();
        if GetWindowRect(self.toolbar, &mut bar).is_err() { return; }
        let mut size = RECT::default();
        if GetWindowRect(self.result, &mut size).is_err() { return; }
        let width = size.right - size.left;
        let height = size.bottom - size.top;
        let monitor = MonitorFromRect(&bar, MONITOR_DEFAULTTONEAREST);
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        let _ = GetMonitorInfoW(monitor, &mut info);
        let work = info.rcWork;
        let mut left = bar.left;
        let mut top = bar.bottom + 8;
        if top + height > work.bottom - 8 { top = bar.top - height - 8; }
        if top < work.top + 8 { top = work.top + 8; }
        left = left.clamp(work.left + 8, (work.right - width - 8).max(work.left + 8));
        let _ = SetWindowPos(self.result, HWND_TOPMOST, left, top, width, height, SWP_NOACTIVATE);
    }
    unsafe fn show_result(&self, activate: bool) {
        self.place_bubble();
        let mut flags = SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW;
        if !activate { flags |= SWP_NOACTIVATE; }
        if let Err(error) = SetWindowPos(self.result, HWND_TOPMOST, 0, 0, 0, 0, flags) {
            eprintln!("[划词原生] 结果气泡显示失败：{}", error);
        }
        self.layout_result();
        self.apply_bubble_region();
        if activate { let _ = SetForegroundWindow(self.result); }
        eprintln!("[划词原生] 结果气泡已显示 可见={} 最小化={}",
            IsWindowVisible(self.result).as_bool(), IsIconic(self.result).as_bool());
    }
    unsafe fn finish_request(&mut self) {
        if let Some(started) = self.request_started.take() { self.elapsed_secs = started.elapsed().as_secs(); }
        self.active_id.clear();
        self.phase.clear();
        self.update_controls();
    }
    unsafe fn cancel(&mut self) -> bool {
        let running = !self.active_id.is_empty() || self.speech_running;
        SPEECH_EPOCH.fetch_add(1, Ordering::Relaxed);
        self.speech_running = false;
        if !self.active_id.is_empty() {
            emit(json!({"type":"cancel","requestId":self.active_id}));
            eprintln!("[划词原生] 请求阶段 id={} phase=cancelled", self.active_id);
        }
        if self.result_text.is_empty() && !self.pending_previous.is_empty() {
            self.result_text = std::mem::take(&mut self.pending_previous);
            self.show_answer(&self.result_text);
        }
        self.finish_request();
        running
    }
    unsafe fn retry(&mut self) {
        if !self.active_id.is_empty() || self.speech_running
            || self.active_skill.is_empty() || self.active_text.trim().is_empty()
        {
            return;
        }
        self.cancel();
        self.counter += 1;
        self.active_id = format!("native-{}-{}", std::process::id(), self.counter);
        self.pending_previous = self.result_text.clone();
        self.result_text.clear();
        self.error_text.clear();
        self.request_started = Some(Instant::now());
        self.elapsed_secs = 0;
        self.phase = "connecting".into();
        self.show_answer(&self.pending_previous);
        self.set_status("正在重新生成…");
        self.update_controls();
        emit(json!({"type":"run","requestId":self.active_id,"skillId":self.active_skill,
            "text":self.active_text,"mode":self.active_mode,
            "question":self.request_question,"previous":self.request_previous}));
        eprintln!("[划词原生] 用户重新生成 id={}", self.active_id);
    }
    unsafe fn speak_result(&mut self) {
        if self.result_text.trim().is_empty() || self.speech_running || !self.active_id.is_empty() {
            return;
        }
        let epoch = SPEECH_EPOCH.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
        self.error_text.clear();
        self.speech_running = true;
        self.request_started = Some(Instant::now());
        self.elapsed_secs = 0;
        self.set_status("正在使用系统语音朗读 · 可取消");
        self.update_controls();
        start_speech(self.result_text.clone(), epoch);
        eprintln!("[划词原生] 用户朗读结果");
    }
    fn menu_item_rect(&self, index: usize) -> RECT {
        self.menu_item_rects.get(index).copied().unwrap_or_default()
    }
    unsafe fn close_menu(&mut self) {
        if !self.menu_open {
            return;
        }
        self.menu_open = false;
        self.menu_hover = None;
        let _ = ShowWindow(self.menu, SW_HIDE);
    }
    unsafe fn layout_menu(&mut self) {
        let scale = GetDpiForWindow(self.menu).max(96) as f64 / 96.0;
        let u = |value: f64| (value * scale).round() as i32;
        let rows = self.menu_items.len().max(1) as i32;
        let widest = self
            .menu_items
            .iter()
            .map(|(name, _)| measure_text(self.menu, self.toolbar_font, name))
            .max()
            .unwrap_or(0);
        let width = (widest + u(46.0)).clamp(u(104.0), u(220.0));
        let row_height = u(34.0);
        let padding = u(6.0);
        let height = padding * 2 + rows * row_height;
        self.menu_item_rects = (0..rows)
            .map(|i| RECT {
                left: padding,
                top: padding + i * row_height,
                right: width - padding,
                bottom: padding + (i + 1) * row_height,
            })
            .collect();
        let mut bar = RECT::default();
        let _ = GetWindowRect(self.toolbar, &mut bar);
        let more_left = self
            .labels
            .iter()
            .find(|(_, id, _)| *id == 901)
            .map(|(_, _, rect)| rect.left)
            .unwrap_or(0);
        let monitor = MonitorFromRect(&bar, MONITOR_DEFAULTTONEAREST);
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        let _ = GetMonitorInfoW(monitor, &mut info);
        let work = info.rcWork;
        let mut left = bar.left + more_left - width + u(26.0);
        let mut top = bar.bottom + u(4.0);
        if top + height > work.bottom - 8 {
            top = bar.top - height - u(4.0);
        }
        left = left.clamp(work.left + 8, (work.right - width - 8).max(work.left + 8));
        top = top.clamp(work.top + 8, (work.bottom - height - 8).max(work.top + 8));
        let _ = SetWindowPos(self.menu, HWND_TOPMOST, left, top, width, height, SWP_NOACTIVATE);
        let region = CreateRoundRectRgn(0, 0, width + 1, height + 1, u(12.0), u(12.0));
        if SetWindowRgn(self.menu, region, true) == 0 {
            let _ = DeleteObject(region);
        }
    }
    unsafe fn paint_menu(&self) {
        let mut ps = PAINTSTRUCT::default();
        let dc = BeginPaint(self.menu, &mut ps);
        if let Some(colors) = theme() {
            let scale = GetDpiForWindow(self.menu).max(96) as f64 / 96.0;
            let u = |value: f64| (value * scale).round() as i32;
            let mut rc = RECT::default();
            let _ = GetClientRect(self.menu, &mut rc);
            round_box(dc, rc, u(12.0), colors.background, colors.border);
            let old = SelectObject(dc, self.toolbar_font);
            SetBkMode(dc, TRANSPARENT);
            if self.menu_items.is_empty() {
                let mut text: Vec<u16> = "暂无更多技能".encode_utf16().collect();
                let mut text_rect = RECT { left: rc.left + u(12.0), right: rc.right - u(12.0), ..rc };
                SetTextColor(dc, colors.muted);
                DrawTextW(dc, &mut text, &mut text_rect, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
            }
            for (index, (name, _)) in self.menu_items.iter().enumerate() {
                let rect = self.menu_item_rect(index);
                if self.menu_hover == Some(index) {
                    round_box(dc, rect, u(8.0), colors.hover, colors.hover);
                }
                let icon_index = self.menu_items[index].1;
                if let Some(skill) = self.skills().get(icon_index) {
                    let icon_x = rect.left + u(10.0);
                    draw_icon(dc, skill_icon(skill), icon_x, (rect.top + rect.bottom) / 2 - u(7.0), scale, colors.foreground);
                }
                let mut text: Vec<u16> = name.encode_utf16().collect();
                let mut text_rect = RECT { left: rect.left + u(30.0), right: rect.right - u(10.0), ..rect };
                SetTextColor(dc, colors.foreground);
                DrawTextW(dc, &mut text, &mut text_rect, DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS);
            }
            SelectObject(dc, old);
        }
        let _ = EndPaint(self.menu, &ps);
    }
    unsafe fn more(&mut self) {
        if self.menu_open {
            self.close_menu();
            return;
        }
        self.menu_items = self
            .skills()
            .iter()
            .enumerate()
            .skip(5)
            .map(|(index, skill)| (skill.name.clone(), index))
            .collect();
        self.menu_hover = None;
        self.layout_menu();
        self.menu_open = true;
        let _ = ShowWindow(self.menu, SW_SHOWNOACTIVATE);
        let _ = InvalidateRect(self.menu, None, true);
        eprintln!("[划词原生] 更多菜单已展开 共{}项", self.menu_items.len());
    }
    unsafe fn command(&mut self, id: usize) {
        match id {
            ID_COPY => {
                if !self.displayed_text().is_empty() {
                    if copy_text(self.result, self.displayed_text()).is_ok() {
                        self.set_status("结果已复制");
                        eprintln!("[划词原生] 用户复制结果");
                    }
                }
            }
            ID_ASK => {
                let question = window_text(self.question);
                if !question.trim().is_empty() && !self.active_skill.is_empty() {
                    self.cancel();
                    self.counter += 1;
                    self.active_id = format!("native-{}-{}", std::process::id(), self.counter);
                    let previous = self.result_text.clone();
                    self.pending_previous = previous.clone();
                    self.request_question = Some(question.clone());
                    self.request_previous = previous.clone();
                    self.error_text.clear();
                    self.result_text.clear();
                    self.request_started = Some(Instant::now());
                    self.elapsed_secs = 0;
                    self.phase = "connecting".into();
                    emit(
                        json!({"type":"run","requestId":self.active_id,"skillId":self.active_skill,"text":self.active_text,"mode":self.active_mode,"question":question,"previous":previous}),
                    );
                    self.show_answer(&previous);
                    self.set_status("正在连接模型…");
                    let _ = SetWindowTextW(self.question, w!(""));
                    self.update_controls();
                    eprintln!("[划词原生] 追问阶段 id={} phase=connecting", self.active_id);
                }
            }
            ID_CANCEL => {
                if self.cancel() {
                    self.set_status("已取消生成 · 已保留已有结果");
                    self.update_controls();
                }
            }
            _ => {}
        }
    }
    unsafe fn handle(&mut self, event: Event) {
        match event {
            Event::Hide => {
                self.close_menu();
                if IsWindowVisible(self.result).as_bool() {
                    self.cancel();
                    let _ = ShowWindow(self.result, SW_HIDE);
                }
                let _ = ShowWindow(self.toolbar, SW_HIDE);
            }
            Event::SpeechResult { epoch, error } => {
                if SPEECH_EPOCH.load(Ordering::Relaxed) == epoch {
                    self.speech_running = false;
                    self.finish_request();
                    if let Some(error) = error {
                        self.error_text = error.clone();
                        if self.result_text.is_empty() {
                            self.show_answer(&error);
                        }
                        self.set_status("系统朗读失败");
                    } else {
                        self.error_text.clear();
                        self.set_status("系统朗读已完成");
                    }
                }
            }
            Event::Notice(text) => {
                let _ = SetWindowTextW(self.output, PCWSTR(wide(text).as_ptr()));
                let _ = SetWindowTextW(self.status, w!("取词提示"));
                self.show_result(false);
            }
            Event::Selection {
                text,
                mode,
                x,
                y,
                source,
                epoch,
            } => {
                if source == 0
                    || (GetForegroundWindow().0 as isize == source
                        && CAPTURE_EPOCH.load(Ordering::Relaxed) == epoch)
                {
                    self.show_selection(text, mode, x, y, source);
                }
            }
            Event::Input(value) => match value.get("type").and_then(Value::as_str).unwrap_or("") {
                "config" => {
                    if let Ok(mut cfg) = serde_json::from_value::<Config>(value) {
                        cfg.max_selection_length = cfg.max_selection_length.clamp(1, 100000);
                        if !cfg.toolbar_scale.is_finite() {
                            cfg.toolbar_scale = 1.0;
                        }
                        cfg.toolbar_scale = cfg.toolbar_scale.clamp(0.75, 1.8);
                        ENABLED.store(cfg.enabled, Ordering::Relaxed);
                        *self.shared.lock().unwrap_or_else(|e| e.into_inner()) = cfg.clone();
                        self.config = cfg;
                        set_theme(&self.config);
                        self.layout_toolbar();
                        let _ = InvalidateRect(self.result, None, true);
                        let _ = ShowWindow(self.toolbar, SW_HIDE);
                        eprintln!("[划词原生] 配置已更新 enabled={}", self.config.enabled);
                    }
                }
                "capture" => {
                    let mut p = POINT::default();
                    let _ = GetCursorPos(&mut p);
                    request_capture(true, p.x, p.y);
                }
                "show" => {
                    let text = value.get("text").and_then(Value::as_str).unwrap_or("");
                    let mode = value.get("mode").and_then(Value::as_str).unwrap_or("read");
                    let mut p = POINT::default();
                    let _ = GetCursorPos(&mut p);
                    self.show_selection(text.into(), mode.into(), p.x, p.y, 0);
                }
                "bubble" => {
                    let action = value.get("action").and_then(Value::as_str).unwrap_or("");
                    match action {
                        "ready" => self.push_bubble(true),
                        "copy" => self.command(ID_COPY),
                        "speak" => self.speak_result(),
                        "retry" => self.retry(),
                        "cancel" => {
                            if self.cancel() {
                                self.set_status("已取消生成 · 已保留已有结果");
                            }
                        }
                        "close" => {
                            self.cancel();
                            let _ = ShowWindow(self.result, SW_HIDE);
                        }
                        "ask" => {
                            if let Some(question) = value.get("question").and_then(Value::as_str) {
                                let _ = SetWindowTextW(self.question, PCWSTR(wide(question).as_ptr()));
                                self.command(ID_ASK);
                            }
                        }
                        _ => {}
                    }
                    self.push_bubble(false);
                }
                "progress" => {
                    let id = value.get("requestId").and_then(Value::as_str).unwrap_or("");
                    let phase = value.get("phase").and_then(Value::as_str).unwrap_or("");
                    if !id.is_empty() && id == self.active_id
                        && matches!(phase, "connecting" | "thinking" | "generating")
                        && !(self.phase == "generating" && phase != "generating")
                    {
                        if self.phase != phase {
                            eprintln!("[划词原生] 请求阶段 id={} phase={}", id, phase);
                            self.phase = phase.into();
                        }
                        let fallback = match phase {
                            "connecting" => "正在连接模型…",
                            "thinking" => "正在思考…",
                            _ => "正在生成…",
                        };
                        let status = value.get("status").and_then(Value::as_str).unwrap_or(fallback);
                        self.set_status(&clipped(status, 120));
                    }
                }
                "result" => {
                    let id = value.get("requestId").and_then(Value::as_str).unwrap_or("");
                    if id == self.active_id && !id.is_empty() {
                        let text = value.get("text").and_then(Value::as_str).unwrap_or("");
                        if !text.is_empty() {
                            if value.get("append").and_then(Value::as_bool).unwrap_or(false) {
                                self.result_text.push_str(text);
                            } else { self.result_text = text.into(); }
                            self.result_text = clipped(&self.result_text, 1_000_000);
                            self.pending_previous.clear();
                            self.show_answer(&self.result_text);
                        }
                        let done = value.get("done").and_then(Value::as_bool).unwrap_or(false);
                        let error = value.get("error").filter(|v| !v.is_null())
                            .map(|v| v.as_str().unwrap_or("请求失败"));
                        if let Some(error) = error {
                            self.error_text = clipped(error, 2000);
                            let lower = error.to_lowercase();
                            let cancelled = error.contains("取消") || lower.contains("cancel") || lower.contains("abort");
                            let timeout = error.contains("超时") || lower.contains("timeout") || lower.contains("timed out");
                            if self.result_text.is_empty() && !self.pending_previous.is_empty() {
                                self.result_text = std::mem::take(&mut self.pending_previous);
                            }
                            if self.result_text.is_empty() {
                                self.show_answer(&format!("请求未能完成，请检查模型配置后重试。\r\n\r\n{}", error));
                            } else { self.show_answer(&self.result_text); }
                            eprintln!("[划词原生] 请求阶段 id={} phase={}", id,
                                if cancelled { "cancelled" } else if timeout { "timeout" } else { "failed" });
                            self.finish_request();
                            self.set_status(if cancelled {
                                if self.result_text.is_empty() { "已取消生成 · 未收到正文" }
                                else { "已取消生成 · 已保留已有结果" }
                            } else if timeout {
                                if self.result_text.is_empty() { "请求超时 · 未收到正文，可重试" }
                                else { "请求超时 · 已保留已有结果，可重试" }
                            } else if self.result_text.is_empty() {
                                "处理失败 · 请查看错误原因后重试"
                            } else { "处理失败 · 已保留已有结果，请查看错误原因" });
                        } else if done {
                            self.error_text.clear();
                            eprintln!("[划词原生] 请求阶段 id={} phase=completed", id);
                            self.finish_request();
                            if self.result_text.is_empty() {
                                if !self.pending_previous.is_empty() {
                                    self.result_text = std::mem::take(&mut self.pending_previous);
                                    self.show_answer(&self.result_text);
                                } else {
                                    self.error_text = "模型没有返回正文，请重试或检查模型配置。".into();
                                    self.show_answer(&self.error_text);
                                }
                                self.set_status("未收到新正文 · 可重试或继续追问");
                            } else { self.set_status("已完成 · 可复制或继续追问"); }
                            self.update_controls();
                        } else if !text.is_empty() {
                            if self.phase != "generating" {
                                eprintln!("[划词原生] 请求阶段 id={} phase=generating", id);
                                self.phase = "generating".into();
                            }
                            self.set_status("正在生成…");
                            self.update_controls();
                        }
                    }
                }
                "shutdown" => {
                    self.cancel();
                    PostQuitMessage(0);
                }
                _ => {}
            },
        }
    }
    unsafe fn tick(&mut self) {
        while let Ok(event) = self.rx.try_recv() {
            self.handle(event);
        }
        if let Some(started) = self.request_started {
            if started.elapsed().as_secs() != self.elapsed_secs { self.refresh_status(); }
        }
        if GetAsyncKeyState(VK_ESCAPE.0 as i32) < 0 && !IME_COMPOSING.load(Ordering::Relaxed) {
            self.hover = None;
            if self.menu_open {
                self.close_menu();
            } else if IsWindowVisible(self.result).as_bool() {
                self.cancel();
                let _ = ShowWindow(self.result, SW_HIDE);
            } else if IsWindowVisible(self.toolbar).as_bool() {
                let _ = ShowWindow(self.toolbar, SW_HIDE);
            }
        }
        if self.demo_until.is_some_and(|end| Instant::now() > end) {
            PostQuitMessage(0);
        }
        self.push_bubble(false);
    }
}
unsafe extern "system" fn wndproc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    let is_toolbar = hwnd.0 as isize == TOOLBAR.load(Ordering::Relaxed);
    if msg == WM_MOUSEACTIVATE && (is_toolbar || hwnd.0 as isize == MENU_WND.load(Ordering::Relaxed)) {
        return LRESULT(MA_NOACTIVATE as isize);
    }
    if msg == WM_NCHITTEST && hwnd.0 as isize == RESULT.load(Ordering::Relaxed) {
        let x = (lp.0 as u16) as i16 as i32;
        let y = ((lp.0 >> 16) as u16) as i16 as i32;
        let mut rect = RECT::default();
        let _ = GetWindowRect(hwnd, &mut rect);
        let scale = GetDpiForWindow(hwnd).max(96) as f64 / 96.0;
        let grip = rect.top + (54.0 * scale).round() as i32;
        if y >= rect.top && y < grip && x >= rect.left && x < rect.right {
            return LRESULT(HTCAPTION as isize);
        }
    }
    if msg == WM_ERASEBKGND { return LRESULT(1); }
    if msg == WM_CTLCOLOREDIT || msg == WM_CTLCOLORSTATIC {
        if let Some(colors) = theme() {
            let dc = HDC(wp.0 as *mut _);
            let id = GetDlgCtrlID(HWND(lp.0 as *mut _));
            let card = id == 211 || id == 212 || id == 215;
            SetTextColor(dc, if id == 210 || id == 214 || id == 215 { colors.muted } else { colors.foreground });
            SetBkColor(dc, if card { colors.card } else { colors.background });
            SetBkMode(dc, OPAQUE);
            return LRESULT(if card { colors.card_brush.0 } else { colors.background_brush.0 } as isize);
        }
    }
    let mut handled = false;
    APP.with(|cell| {
        let Ok(mut borrow) = cell.try_borrow_mut() else {
            return;
        };
        let Some(app) = borrow.as_mut() else {
            return;
        };
        match msg {
            WM_TIMER if is_toolbar => {
                app.tick();
                handled = true;
            }
            WM_PAINT if is_toolbar => {
                app.paint();
                handled = true;
            }
            WM_PAINT if hwnd == app.result => {
                app.paint_result();
                handled = true;
            }
            WM_PAINT if hwnd == app.menu => {
                app.paint_menu();
                handled = true;
            }
            WM_MOUSEMOVE if hwnd == app.menu => {
                let x = (lp.0 as u16) as i16 as i32;
                let y = ((lp.0 >> 16) as u16) as i16 as i32;
                let next = (0..app.menu_items.len()).find(|index| {
                    let rect = app.menu_item_rect(*index);
                    x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom
                });
                if next != app.menu_hover {
                    app.menu_hover = next;
                    let _ = InvalidateRect(hwnd, None, false);
                }
                let mut track = TRACKMOUSEEVENT {
                    cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                    dwFlags: TME_LEAVE, hwndTrack: hwnd, dwHoverTime: 0,
                };
                let _ = TrackMouseEvent(&mut track);
                handled = true;
            }
            WM_MOUSELEAVE if hwnd == app.menu => {
                app.menu_hover = None;
                let _ = InvalidateRect(hwnd, None, false);
                handled = true;
            }
            WM_LBUTTONUP if hwnd == app.menu => {
                let x = (lp.0 as u16) as i16 as i32;
                let y = ((lp.0 >> 16) as u16) as i16 as i32;
                let hit = (0..app.menu_items.len()).find(|index| {
                    let rect = app.menu_item_rect(*index);
                    x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom
                });
                if let Some(index) = hit {
                    let skill_index = app.menu_items[index].1;
                    app.close_menu();
                    app.launch_skill(skill_index, None);
                } else {
                    app.close_menu();
                }
                handled = true;
            }
            WM_DRAWITEM if hwnd == app.result && lp.0 != 0 => {
                app.draw_button(&*(lp.0 as *const DRAWITEMSTRUCT));
                handled = true;
            }
            WM_MOUSEMOVE if is_toolbar => {
                let x = (lp.0 as u16) as i16 as i32;
                let y = ((lp.0 >> 16) as u16) as i16 as i32;
                let next = app.labels.iter().find(|(_, id, r)| *id != 900 && x >= r.left && x < r.right && y >= r.top && y < r.bottom).map(|l| l.1);
                if next != app.hover {
                    app.hover = next;
                    let _ = InvalidateRect(hwnd, None, false);
                }
                let mut track = TRACKMOUSEEVENT {
                    cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                    dwFlags: TME_LEAVE, hwndTrack: hwnd, dwHoverTime: 0,
                };
                let _ = TrackMouseEvent(&mut track);
                if next.is_some() { if let Ok(cursor) = LoadCursorW(None, IDC_HAND) { SetCursor(cursor); } }
                handled = true;
            }
            WM_MOUSELEAVE if is_toolbar => {
                app.hover = None;
                let _ = InvalidateRect(hwnd, None, false);
                handled = true;
            }
            WM_SETCURSOR if is_toolbar && app.hover.is_some() => {
                if let Ok(cursor) = LoadCursorW(None, IDC_HAND) { SetCursor(cursor); }
                handled = true;
            }
            WM_HOTKEY if wp.0 as i32 == HOTKEY => {
                let mut p = POINT::default();
                let _ = GetCursorPos(&mut p);
                request_capture(true, p.x, p.y);
                handled = true;
            }
            WM_SIZE if hwnd == app.result => {
                app.layout_result();
                handled = true;
            }
            WM_GETMINMAXINFO if hwnd == app.result => {
                let limits = &mut *(lp.0 as *mut MINMAXINFO);
                let dpi = GetDpiForWindow(hwnd).max(96) as f64 / 96.0;
                limits.ptMinTrackSize = POINT { x: (520.0 * dpi).round() as i32, y: (370.0 * dpi).round() as i32 };
                handled = true;
            }
            WM_LBUTTONUP if is_toolbar => {
                let x = (lp.0 as u16) as i16 as i32;
                let y = ((lp.0 >> 16) as u16) as i16 as i32;
                let hit = app
                    .labels
                    .iter()
                    .find(|(_, _, r)| x >= r.left && x < r.right && y >= r.top && y < r.bottom)
                    .map(|l| l.1);
                if let Some(id) = hit {
                    match id {
                        100..=899 => app.launch_skill(id - 100, None),
                        901 => app.more(),
                        _ => {}
                    }
                }
                handled = true;
            }
            WM_COMMAND if hwnd == app.result => {
                let id = wp.0 & 0xffff;
                if id == 212 && (wp.0 >> 16) as u32 == EN_CHANGE {
                    app.update_controls();
                } else if id == 2 {
                    app.cancel();
                    let _ = ShowWindow(hwnd, SW_HIDE);
                } else { app.command(id); }
                handled = true;
            }
            WM_CLOSE if hwnd == app.result => {
                app.cancel();
                let _ = ShowWindow(hwnd, SW_HIDE);
                handled = true;
            }
            WM_DPICHANGED if is_toolbar => {
                app.layout_toolbar();
                handled = true;
            }
            WM_SETTINGCHANGE => {
                set_theme(&app.config);
                let _ = InvalidateRect(app.toolbar, None, true);
                let _ = InvalidateRect(app.result, None, true);
                let _ = InvalidateRect(app.output, None, true);
                let _ = InvalidateRect(app.question, None, true);
                app.update_controls();
            }
            _ => {}
        }
    });
    if handled {
        LRESULT(if msg == WM_DRAWITEM || msg == WM_SETCURSOR { 1 } else { 0 })
    } else {
        DefWindowProcW(hwnd, msg, wp, lp)
    }
}
unsafe fn self_test() -> windows::core::Result<()> {
    let cfg:Config=serde_json::from_value(json!({"enabled":true,"readSkills":[{"id":"translate","name":"翻译","kind":"builtin"}],"maxSelectionLength":100})).unwrap();
    assert_eq!(cfg.read_skills[0].id, "translate");
    assert_eq!(clipped("划词🦀验证", 3), "划词🦀");
    let mut bounded = String::new();
    assert!(append_selection(&mut bounded, "甲🦀", 2));
    assert!(!append_selection(&mut bounded, "乙", 2));
    assert_eq!(bounded, "甲🦀");
    let mut disjoint = "甲".to_owned();
    assert!(!append_selection(&mut disjoint, "乙", 2));
    assert!(append_selection(&mut disjoint, "乙", 3));
    assert_eq!(disjoint, "甲\n乙");
    assert!(is_copy_skill(&Skill {
        id: "custom-copy".into(),
        name: "复制".into(),
        kind: "copy".into()
    }));
    assert!(is_copy_skill(&Skill {
        id: "copy".into(),
        name: "复制".into(),
        kind: "builtin".into()
    }));
    assert!(!is_copy_skill(&Skill {
        id: "translate".into(),
        name: "翻译".into(),
        kind: "ai".into()
    }));
    CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
    let _: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)?;
    let speech_available = (|| -> windows::core::Result<()> {
        let voice: ISpVoice = CoCreateInstance(&SpVoice, None, CLSCTX_INPROC_SERVER)?;
        let _ = voice.GetVoice()?;
        Ok(())
    })()
    .is_ok();
    CoUninitialize();
    emit(
        json!({"type":"self-test","ok":true,"version":VERSION,"windowsCrate":"0.58.0","checks":["jsonl","unicode","config","uia-com","copy-local-dispatch","selection-limit-no-truncation"],"clipboardFallback":false,"speechAvailable":speech_available}),
    );
    eprintln!("[划词原生] 自检通过：协议、Unicode、配置、UIAutomation");
    Ok(())
}
unsafe fn protocol_self_test() -> windows::core::Result<()> {
    for id in ["translate", "explain", "summarize", "ask", "polish", "rewrite"] {
        assert_eq!(skill_icon(&Skill { id: id.into(), name: id.into(), kind: "ai".into() }), id);
    }
    assert_eq!(skill_icon(&Skill { id: "translate".into(), name: "复制".into(), kind: "copy".into() }), "copy");
    assert_eq!(skill_icon(&Skill { id: "custom-voice".into(), name: "朗读".into(), kind: "speak".into() }), "speak");
    let (_, rx) = mpsc::channel();
    let cfg = Config::default();
    let shared = Arc::new(Mutex::new(cfg.clone()));
    let mut app = App::create(cfg, shared, rx, false)?;
    app.handle(Event::Input(json!({"type":"config","enabled":true,"readSkills":[{"id":"protocol-test","name":"协议验证","kind":"builtin"}],"editSkills":[]})));
    app.handle(Event::Input(json!({"type":"show","text":"原生完整协议测试","mode":"read"})));
    assert_eq!(app.selected, "原生完整协议测试");
    assert!(IsWindowVisible(app.toolbar).as_bool());
    assert_eq!(app.height, (38.0 * app.scale).round() as i32);
    app.launch_skill(0, None);
    let request = app.active_id.clone();
    assert!(!request.is_empty());
    assert!(IsWindowVisible(app.result).as_bool(), "隐藏启动后结果窗必须可见");
    assert!(!IsIconic(app.result).as_bool(), "结果窗必须还原显示");
    assert_eq!(window_text(app.heading), "协议验证");
    assert!(window_text(app.summary).contains("原生完整协议测试"));
    app.handle(Event::Input(json!({"type":"progress","requestId":"stale-id","phase":"thinking","status":"过期进度"})));
    assert!(!window_text(app.status).contains("过期进度"));
    app.handle(Event::Input(json!({"type":"progress","requestId":request,"phase":"thinking","status":"正在思考…","text":"推理内容不得显示为正文"})));
    assert!(window_text(app.status).contains("正在思考"));
    assert!(window_text(app.output).is_empty());
    app.handle(Event::Input(json!({"type":"result","requestId":request,"text":"结果","append":true,"done":false})));
    app.handle(Event::Input(json!({"type":"progress","requestId":request,"phase":"generating","status":"正在生成…"})));
    assert_eq!(window_text(app.output), "结果");
    app.handle(Event::Input(json!({"type":"result","requestId":request,"text":"回传验证成功","append":true,"done":false})));
    app.handle(Event::Input(json!({"type":"result","requestId":request,"text":"","done":true})));
    assert_eq!(window_text(app.output), "结果回传验证成功");
    assert!(app.active_id.is_empty());
    assert!(!app.cancel());
    let completed_status = window_text(app.status);
    app.command(ID_CANCEL);
    assert_eq!(window_text(app.status), completed_status);
    app.handle(Event::Input(json!({"type":"result","requestId":request,"text":"过期结果","done":true})));
    app.handle(Event::Input(json!({"type":"progress","requestId":request,"phase":"thinking","status":"完成后过期进度"})));
    assert_eq!(window_text(app.output), "结果回传验证成功");
    assert_eq!(window_text(app.status), completed_status);
    app.show_selection("另一应用的新选区".into(), "edit".into(), 500, 400, 0);
    assert_eq!(app.active_text, "原生完整协议测试");
    assert_eq!(app.active_mode, "read");
    let _ = SetWindowTextW(app.question, w!("请继续解释"));
    app.command(ID_ASK);
    assert_eq!(app.active_text, "原生完整协议测试");
    assert_eq!(app.active_mode, "read");
    assert_eq!(window_text(app.output), "结果回传验证成功");
    assert_eq!(app.bubble_payload()["text"], "结果回传验证成功");
    assert_eq!(app.bubble_payload()["canAsk"], true);
    app.command(ID_CANCEL);
    assert!(app.active_id.is_empty());
    assert_eq!(app.result_text, "结果回传验证成功");
    assert!(window_text(app.status).starts_with("已取消生成"));
    let _ = SetWindowTextW(app.question, w!("请继续解释"));
    app.command(ID_ASK);
    let followup = app.active_id.clone();
    app.handle(Event::Input(json!({"type":"result","requestId":followup,"text":"追问部分结果","append":true,"done":false})));
    app.command(ID_CANCEL);
    assert_eq!(app.result_text, "追问部分结果");
    assert_eq!(window_text(app.output), "追问部分结果");
    let _ = SetWindowTextW(app.question, w!("再试一次"));
    app.command(ID_ASK);
    let timeout_request = app.active_id.clone();
    app.handle(Event::Input(json!({"type":"result","requestId":timeout_request,"done":true,"error":"模型请求超时"})));
    assert!(app.active_id.is_empty());
    assert_eq!(app.result_text, "追问部分结果");
    assert!(window_text(app.status).contains("请求超时"));
    let _ = SetWindowTextW(app.question, w!("再试一次"));
    app.command(ID_ASK);
    let cancelled = app.active_id.clone();
    app.handle(Event::Input(json!({"type":"result","requestId":cancelled,"done":true,"error":"用户已取消请求"})));
    assert!(app.active_id.is_empty());
    assert_eq!(app.result_text, "追问部分结果");
    assert!(window_text(app.status).starts_with("已取消生成"));
    assert!(own_window(app.menu), "更多菜单必须识别为自身窗口");
    assert!(!own_window(HWND::default()));
    let last_question = app.request_question.clone();
    let last_context = app.request_previous.clone();
    app.error_text = "上一次错误".into();
    app.handle(Event::Input(json!({"type":"bubble","action":"retry"})));
    let retry_request = app.active_id.clone();
    assert!(!retry_request.is_empty());
    assert_eq!(app.active_text, "原生完整协议测试");
    assert_eq!(app.active_mode, "read");
    assert_eq!(app.request_question, last_question);
    assert_eq!(app.request_previous, last_context);
    assert!(app.error_text.is_empty());
    assert_eq!(app.bubble_payload()["text"], "追问部分结果");
    assert!(app.result_text.is_empty());
    let retry_counter = app.counter;
    app.handle(Event::Input(json!({"type":"bubble","action":"retry"})));
    app.handle(Event::Input(json!({"type":"bubble","action":"speak"})));
    assert_eq!(app.counter, retry_counter, "生成中不得重复提交重试");
    assert!(!app.speech_running, "生成中不得并发朗读");
    app.handle(Event::Input(json!({"type":"result","requestId":retry_request,"done":true,"error":"模型请求超时"})));
    assert_eq!(app.result_text, "追问部分结果");
    assert_eq!(app.bubble_payload()["error"], "模型请求超时");
    app.handle(Event::Input(json!({"type":"bubble","action":"retry"})));
    let next_retry = app.active_id.clone();
    app.handle(Event::Input(json!({"type":"result","requestId":next_retry,"text":"重试新正文","append":true,"done":true})));
    assert_eq!(app.bubble_payload()["text"], "重试新正文");
    assert!(app.pending_previous.is_empty());
    app.show_selection("首次失败验证".into(), "read".into(), 500, 400, 0);
    app.launch_skill(0, None);
    let failed_request = app.active_id.clone();
    app.handle(Event::Input(json!({"type":"result","requestId":failed_request,"done":true,"error":"尚未在 DSH 中配置默认模型"})));
    let failure = app.bubble_payload();
    assert_eq!(failure["text"], "");
    assert_eq!(failure["error"], "尚未在 DSH 中配置默认模型");
    assert!(!app.status_note.contains("已保留"));
    app.handle(Event::Input(json!({"type":"bubble","action":"retry"})));
    assert!(app.error_text.is_empty());
    let recovered_request = app.active_id.clone();
    app.handle(Event::Input(json!({"type":"result","requestId":recovered_request,"text":"恢复验证成功","done":true})));
    assert_eq!(app.bubble_payload()["text"], "恢复验证成功");
    assert_eq!(app.bubble_payload()["error"], "");
    app.speech_running = true;
    assert_eq!(app.bubble_payload()["speechRunning"], true);
    assert_eq!(app.bubble_payload()["running"], false);
    let speech_counter = app.counter;
    app.handle(Event::Input(json!({"type":"bubble","action":"retry"})));
    assert_eq!(app.counter, speech_counter, "朗读中不得重新生成");
    app.handle(Event::SpeechResult { epoch: SPEECH_EPOCH.load(Ordering::Relaxed), error: Some("系统语音不可用".into()) });
    assert_eq!(app.bubble_payload()["speechRunning"], false);
    assert_eq!(app.bubble_payload()["error"], "系统语音不可用");
    assert_eq!(app.result_text, "恢复验证成功");
    app.active_skill.clear();
    let _ = SetWindowTextW(app.heading, w!("系统朗读"));
    assert_eq!(app.bubble_payload()["canAsk"], false);
    assert_eq!(app.bubble_payload()["canRetry"], false);
    assert_eq!(app.bubble_payload()["title"], "系统朗读");
    let _ = UnregisterHotKey(app.toolbar, HOTKEY);
    let _ = DestroyWindow(app.result);
    let _ = DestroyWindow(app.toolbar);
    let _ = DeleteObject(app.font);
    let _ = DeleteObject(app.toolbar_font);
    let _ = DeleteObject(app.heading_font);
    clear_theme();
    emit(json!({"type":"self-test","ok":true,"version":VERSION,"checks":["ai-kind-skill-icons","config","show","run","result-window","hidden-start-result-visible","progress-only-status","stale-progress-ignored","stream-append","empty-done-preserves-body","completed-not-cancelled","stale-result-ignored","followup-context-isolation","cancel-preserves-partial","timeout-preserves-body","remote-cancel","menu-window-owned","bubble-retry-context","bubble-action-busy-guard","bubble-error-payload","speech-state-payload","pending-body-visible","retry-first-chunk-replaces","speech-followup-disabled"]}));
    eprintln!("[划词原生] 完整协议自检通过：进度隔离、正文流、重试上下文、气泡错误、菜单识别与朗读状态");
    Ok(())
}
unsafe fn run() -> windows::core::Result<()> {
    if std::env::args().any(|arg| arg == "--self-test") {
        return self_test();
    }
    if std::env::args().any(|arg| arg == "--protocol-self-test") {
        return protocol_self_test();
    }
    let com = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
    eprintln!("[划词原生] COM 初始化结果：{:?}", com);
    let demo = std::env::args().any(|arg| arg == "--demo");
    let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    let (tx, rx) = mpsc::channel();
    let _ = EVENTS.set(tx);
    let (cap_tx, cap_rx) = mpsc::sync_channel(1);
    let _ = CAPTURE.set(cap_tx);
    let cfg = Config::default();
    let shared = Arc::new(Mutex::new(cfg.clone()));
    start_worker(cap_rx, shared.clone());
    let app = App::create(cfg, shared, rx, demo)?;
    APP.with(|cell| *cell.borrow_mut() = Some(app));
    let hook = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_hook), GetModuleHandleW(None)?, 0)?;
    if !demo {
        thread::spawn(|| {
            let input = io::stdin();
            let mut input = input.lock();
            loop {
                let mut line = String::new();
                match input.by_ref().take(4_194_305).read_line(&mut line) {
                    Ok(0) => {
                        post(Event::Input(json!({"type":"shutdown"})));
                        break;
                    }
                    Ok(_) => {
                        if line.len() > 4_194_304 {
                            eprintln!("[划词原生] 协议行超过限制");
                            post(Event::Input(json!({"type":"shutdown"})));
                            break;
                        }
                        match serde_json::from_str::<Value>(&line) {
                            Ok(value) => post(Event::Input(value)),
                            Err(_) => eprintln!("[划词原生] 忽略无效JSON协议行"),
                        }
                    }
                    Err(_) => {
                        post(Event::Input(json!({"type":"shutdown"})));
                        break;
                    }
                }
            }
        });
    }
    emit(json!({"type":"ready","version":VERSION}));
    eprintln!("[划词原生] 窗口和全局鼠标监听已就绪");
    if demo {
        APP.with(|c| {
            let mut b = c.borrow_mut();
            if let Some(a) = b.as_mut() {
                a.config.enabled = true;
                a.show_selection("这是原生划词工具栏的演示选区，可用于翻译、解释与总结。".into(), "read".into(), 650, 320, 0);
                a.active_text = "这是原生划词工具栏的演示选区，可用于翻译、解释与总结。".into();
                a.active_skill = "translate".into();
                a.active_mode = "read".into();
                a.result_text = "原生结果气泡\r\n\r\n这里显示 DSH 返回的结果。支持选择文字、复制结果、输入追问与取消生成。\r\n\r\n演示将在45秒后自动关闭。".into();
                let text = a.result_text.clone();
                a.show_answer(&text);
                a.set_status("原生演示 · 未调用模型");
                a.show_result(false);
            }
        });
    }
    let mut message = MSG::default();
    loop {
        let got = GetMessageW(&mut message, None, 0, 0).0;
        if got == 0 {
            break;
        }
        if got < 0 {
            return Err(windows::core::Error::from_win32());
        }
        let result = HWND(RESULT.load(Ordering::Relaxed) as *mut _);
        let question_enter = message.message == WM_KEYDOWN && message.wParam.0 == VK_RETURN.0 as usize
            && GetDlgCtrlID(message.hwnd) == 212;
        if !question_enter && IsWindowVisible(result).as_bool() && IsDialogMessageW(result, &message).as_bool() {
            continue;
        }
        let _ = TranslateMessage(&message);
        DispatchMessageW(&message);
    }
    let _ = UnhookWindowsHookEx(hook);
    let _ = UnregisterHotKey(HWND(TOOLBAR.load(Ordering::Relaxed) as *mut _), HOTKEY);
    APP.with(|c| {
        if let Some(mut a) = c.borrow_mut().take() {
            a.cancel();
            let _ = DestroyWindow(a.result);
            let _ = DestroyWindow(a.toolbar);
            let _ = DeleteObject(a.font);
            let _ = DeleteObject(a.toolbar_font);
            let _ = DeleteObject(a.heading_font);
        }
    });
    clear_theme();
    eprintln!("[划词原生] 已停止监听并退出");
    Ok(())
}
fn main() {
    if let Err(error) = unsafe { run() } {
        eprintln!("[划词原生] 启动失败：{}", error);
        std::process::exit(1);
    }
}
