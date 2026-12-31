//! Per-device shell state. OS file opens never grant paths to the webview.
use std::{
    io::{Read, Write},
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, RunEvent, WebviewWindow};

#[derive(Default)]
pub struct Launch(Mutex<Option<(PathBuf, Instant)>>);
impl Launch {
    pub fn initial() -> Self {
        let launch = Self::default();
        if let Some(path) = std::env::args_os().nth(1) {
            launch.offer(path.into());
        }
        launch
    }
    fn offer(&self, path: PathBuf) -> bool {
        if !path.is_absolute()
            || !path
                .extension()
                .is_some_and(|s| s.eq_ignore_ascii_case("vkm"))
        {
            return false;
        }
        // Check the local disk prefix before any filesystem calls, including
        // for paths supplied by another instance. Claim reuses package() to
        // check regular files, application paths and symlink ancestors.
        #[cfg(windows)]
        if !matches!(path.components().next(), Some(std::path::Component::Prefix(p)) if matches!(p.kind(),std::path::Prefix::Disk(_)))
        {
            return false;
        }
        if let Ok(mut state) = self.0.lock() {
            *state = Some((path, Instant::now() + Duration::from_secs(1800)));
            return true;
        }
        false
    }
    pub fn pending(&self) -> bool {
        self.0.lock().is_ok_and(|v| {
            v.as_ref()
                .is_some_and(|(_, expires)| Instant::now() < *expires)
        })
    }
    pub fn claim(&self) -> Option<PathBuf> {
        let (path, expires) = self.0.lock().ok()?.take()?;
        (Instant::now() < expires).then_some(path)
    }
}

#[cfg(any(target_os = "macos", windows))]
pub fn activate(app: &AppHandle, path: Option<PathBuf>) {
    let review = path.is_some_and(|p| app.state::<Launch>().offer(p));
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        if review {
            dispatch(&win, "openPackage");
        }
    }
}

pub fn dispatch(win: &WebviewWindow, id: &str) {
    let _ = win.eval(format!(
        "window.dispatchEvent(new CustomEvent('vkm-command',{{detail:'{id}'}}))"
    ));
}

// Physical origin identifies the monitor. Logical client dimensions survive
// DPI changes. A disconnected monitor falls back to the primary work area.
#[derive(serde::Serialize, serde::Deserialize, Clone, Copy)]
struct Bounds {
    x: i32,
    y: i32,
    w: u32,
    h: u32,
    maximized: bool,
}
impl Bounds {
    fn fit(
        self,
        origin: (i32, i32),
        area: (u32, u32),
        scale: f64,
    ) -> (PhysicalPosition<i32>, PhysicalSize<u32>) {
        fn axis(start: i32, range: u32, pos: i32, size: u32) -> i32 {
            pos.clamp(
                start,
                start.saturating_add(range.saturating_sub(size).min(i32::MAX as u32) as i32),
            )
        }
        let w = ((self.w.clamp(640, 16384) as f64 * scale).round() as u32).min(area.0);
        let h = ((self.h.clamp(480, 16384) as f64 * scale).round() as u32).min(area.1);
        (
            PhysicalPosition::new(
                axis(origin.0, area.0, self.x, w),
                axis(origin.1, area.1, self.y, h),
            ),
            PhysicalSize::new(w, h),
        )
    }
}
fn path(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_local_data_dir().ok()?.join("window.json"))
}
fn read(app: &AppHandle) -> Option<Bounds> {
    let mut buf = Vec::new();
    std::fs::File::open(path(app)?)
        .ok()?
        .take(513)
        .read_to_end(&mut buf)
        .ok()?;
    if buf.len() > 512 {
        return None;
    }
    serde_json::from_slice(&buf).ok()
}
fn restore(win: &WebviewWindow, saved: Bounds) -> Option<()> {
    let monitor = win
        // Invisible Windows resize borders can leave a corner outside the display.
        .monitor_from_point(saved.x as f64 + 16., saved.y as f64 + 16.)
        .ok()
        .flatten()
        .or_else(|| win.primary_monitor().ok().flatten())?;
    let area = monitor.work_area();
    // Tauri resizes the client area, while the work area must include
    // native borders, title bar and menu. Measure them at the current DPI.
    let outer = win.outer_size().ok()?;
    let inner = win.inner_size().ok()?;
    let ratio = monitor.scale_factor() / win.scale_factor().ok()?;
    let space = |extent: u32, outer: u32, inner: u32| {
        extent.saturating_sub((outer.saturating_sub(inner) as f64 * ratio).ceil() as u32)
    };
    let (pos, size) = saved.fit(
        (area.position.x, area.position.y),
        (
            space(area.size.width, outer.width, inner.width),
            space(area.size.height, outer.height, inner.height),
        ),
        monitor.scale_factor(),
    );
    win.set_position(pos).ok()?;
    win.set_size(size).ok()?;
    if saved.maximized {
        win.maximize().ok()?;
    }
    Some(())
}
fn persist(app: &AppHandle) -> Option<()> {
    let win = app.get_webview_window("main")?;
    if win.is_minimized().ok()? || win.is_fullscreen().ok()? {
        return None;
    }
    let pos = win.outer_position().ok()?;
    let size = win
        .inner_size()
        .ok()?
        .to_logical::<u32>(win.scale_factor().ok()?);
    let mut state = Bounds {
        x: pos.x,
        y: pos.y,
        w: size.width,
        h: size.height,
        maximized: false,
    };
    if win.is_maximized().ok()? {
        state = read(app).unwrap_or(Bounds {
            w: 1100,
            h: 720,
            ..state
        });
        // Move to the most recently used display, preserving normal size.
        let monitor = win.current_monitor().ok()??;
        state.x = monitor.work_area().position.x;
        state.y = monitor.work_area().position.y;
        state.maximized = true;
    }
    let dest = path(app)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dest.parent()?).ok()?;
    tmp.write_all(&serde_json::to_vec(&state).ok()?).ok()?;
    tmp.persist(dest).ok()?;
    Some(())
}

pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    if let Some(win) = app.get_webview_window("main") {
        #[cfg(any(windows, target_os = "macos"))]
        {
            use tauri::menu::{Menu, SubmenuBuilder};
            let workspace = SubmenuBuilder::new(app, "Workspace")
                .text("board", "New Board…")
                .text("folder", "New Folder…")
                .separator()
                .text("capture", "Quick Capture…")
                .text("inbox", "Capture Inbox…")
                .separator()
                .text("documents", "Import Files or Export Notes…")
                .text("package", "Portable Package…")
                .text("exportBoard", "Export Board…")
                .build()?;
            let tools = SubmenuBuilder::new(app, "Tools")
                .text("palette", "Command Palette…")
                .text("search", "Universal Search…")
                .separator()
                .text("shortcuts", "Keyboard Shortcuts…")
                .text("settings", "Settings…")
                .build()?;
            #[cfg(target_os = "macos")]
            {
                let menu = Menu::default(app)?;
                // Muda's stock macOS Quit sends NSApplication terminate:
                // directly. Route Cmd+Q through Tauri's cancellable exit
                // request so captures and active editors can finish first.
                // In Tauri 2 the app submenu is first and Quit is last.
                if let Some(application) = menu.items()?.first().and_then(|item| item.as_submenu())
                {
                    if let Some(last) = application.items()?.len().checked_sub(1) {
                        application.remove_at(last)?;
                        application.append(&tauri::menu::MenuItem::with_id(
                            app,
                            "quit",
                            "Quit Visual Knowledge Manager",
                            true,
                            Some("Cmd+Q"),
                        )?)?;
                    }
                }
                menu.insert(&workspace, 2)?;
                menu.insert(&tools, 4)?;
                app.set_menu(menu)?;
            }
            #[cfg(windows)]
            {
                let menu = Menu::with_items(app, &[&workspace, &tools])?;
                win.set_menu(menu)?;
            }
        }
        if let Some(saved) = read(app) {
            restore(&win, saved);
        }
    }
    Ok(())
}

pub fn handle(app: &AppHandle, event: &RunEvent) -> bool {
    match event {
        #[cfg(target_os = "macos")]
        RunEvent::Opened { urls, .. } => {
            activate(app, urls.first().and_then(|url| url.to_file_path().ok()));
            return true;
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => {
            activate(app, None);
            return true;
        }
        #[cfg(any(target_os = "macos", windows))]
        RunEvent::MenuEvent(event) => {
            let id = event.id().as_ref();
            #[cfg(target_os = "macos")]
            if id == "quit" {
                app.exit(0);
                return true;
            }
            if matches!(
                id,
                "palette"
                    | "shortcuts"
                    | "capture"
                    | "inbox"
                    | "board"
                    | "folder"
                    | "search"
                    | "documents"
                    | "package"
                    | "exportBoard"
                    | "settings"
            ) {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.set_focus();
                    dispatch(&window, id)
                }
            }
            return true;
        }
        RunEvent::WindowEvent {
            event: tauri::WindowEvent::CloseRequested { .. },
            label,
            ..
        } if label == "capture" || label == "main" => {}
        RunEvent::ExitRequested { .. } => {}
        _ => return false,
    }
    // The main window owns the auxiliary webview. Never destroy an active
    // capture behind its user's back, even on title-bar close or Cmd+Q.
    if let Some(web) = app
        .get_webview_window("capture")
        .filter(|w| w.is_visible().unwrap_or(true))
    {
        match event {
            RunEvent::WindowEvent {
                event: tauri::WindowEvent::CloseRequested { api, .. },
                ..
            } => api.prevent_close(),
            RunEvent::ExitRequested { api, .. } => api.prevent_exit(),
            _ => return false,
        }
        let _ = web.set_focus();
        let _ = web.eval("window.dispatchEvent(new Event('vkm-dismiss'))");
        return true;
    }
    if !matches!(event,RunEvent::WindowEvent{label,..} if label=="capture") {
        persist(app);
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn grant_is_local_typed_and_consumed_once() {
        let grant = Launch::default();
        assert!(!grant.offer("foo.vkm".into()));
        assert!(!grant.offer(std::env::temp_dir().join("foo.vkm.exe")));
        let good = std::env::temp_dir().join("海.VKM");
        assert!(grant.offer(good.clone()));
        assert!(grant.pending());
        assert_eq!(grant.claim(), Some(good.clone()));
        assert!(grant.claim().is_none());
        *grant.0.lock().unwrap() = Some((good, Instant::now()));
        assert!(!grant.pending());
        assert!(grant.claim().is_none());
    }
    #[test]
    fn clamp_to_remaining_screen_and_adapt_to_dpi() {
        let bounds = Bounds {
            x: -1700,
            y: 60,
            w: 1100,
            h: 720,
            maximized: false,
        };
        let (pos, size) = bounds.fit((-1920, 0), (1920, 1080), 1.25);
        assert_eq!(pos.x, -1700);
        assert_eq!(size.width, 1375);
        let (pos, size) = bounds.fit((0, 34), (1360, 960), 2.);
        assert_eq!(pos, PhysicalPosition::new(0, 34));
        assert_eq!(size, PhysicalSize::new(1360, 960));
    }
}
