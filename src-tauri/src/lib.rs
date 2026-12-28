//! GitCraft - Git GUI Client
//!
//! A fully-featured, open-source, cross-platform Git GUI client
//! built with Tauri 2.0 and Rust.

pub mod commands;
pub mod error;
pub mod models;
pub mod services;
pub mod utils;

#[cfg(target_os = "macos")]
mod macos_menu;

#[cfg(test)]
mod test_utils;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{Emitter, Listener, Manager};
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt};

use commands::watcher::WatcherState;
use services::ai::mcp::server::create_mcp_state;
use services::ai::AiState;
use services::commit_index::SharedCommitIndex;
use services::{
    create_ai_state, create_autofetch_state, create_update_state, CancellationRegistry,
    RemoteOpRegistry,
};

/// Initialize the application
#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// `gitcraft --mcp-stdio`: bridge stdio JSON-RPC to the running MCP server.
pub fn run_mcp_stdio_bridge() -> i32 {
    services::ai::mcp::stdio::run_from_env()
}

/// Append a panic report to `<data dir>/gitcraft/panic.log`.
///
/// A GUI build runs without a console, so the `eprintln!`/`tracing` output the
/// panic hook also produces is invisible in production. Persisting the panic —
/// together with the source location of the `panic!` call — is what lets a
/// crash be identified after the fact. Best-effort by design: every fallible
/// step ignores its error so the hook can never panic while reporting a panic.
fn write_panic_log(
    thread: &str,
    location: &str,
    message: &str,
    backtrace: &std::backtrace::Backtrace,
) {
    use std::io::Write;

    let path = panic_log_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
    else {
        return;
    };

    let timestamp = chrono::Local::now().format("%Y-%m-%d %H:%M:%S%.3f %z");
    let _ = writeln!(
        file,
        "\n================ GITCRAFT PANIC ================\ntime:     {timestamp}\nthread:   {thread}\nlocation: {location}\nmessage:  {message}\n--- backtrace ---\n{backtrace}\n"
    );
    let _ = file.flush();
}

/// Resolve the panic log location. Prefers the same user data dir the app uses
/// for its own state (`app_paths::data_dir()`), falling back to the temp dir so
/// a panic is always recorded somewhere even if that lookup fails.
fn panic_log_path() -> std::path::PathBuf {
    let base = dirs::data_dir()
        .or_else(dirs::data_local_dir)
        .unwrap_or_else(std::env::temp_dir);
    base.join("gitcraft").join("panic.log")
}

/// Always-compiled wrapper around the macOS-only native menu sync: the
/// `invoke_handler` list cannot be cfg'd per platform, so the body carries
/// the platform split. The TS side gates on `isMacOS()` and never invokes
/// this elsewhere; on other platforms it answers with an error.
#[tauri::command]
fn sync_native_menu(app: tauri::AppHandle, payload: serde_json::Value) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let typed: crate::macos_menu::NativeMenuPayload =
            serde_json::from_value(payload).map_err(|e| e.to_string())?;
        crate::macos_menu::sync_native_menu(app, typed)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, payload);
        Err("native menu is only available on macOS".to_string())
    }
}

/// Tag window-vibrancy stamps on the NSVisualEffectView it inserts behind the
/// window content (`NS_VIEW_TAG_BLUR_VIEW` in its `src/macos/vibrancy.rs`).
/// The constant lives in window-vibrancy's private `macos` module, so it is
/// restated here; window-vibrancy is pinned to the version tauri itself ships
/// (0.8.1), so the value is stable for as long as that pin holds. If the
/// dependency is ever upgraded, re-check the tag before trusting
/// `set_vibrancy_theme_appearance`.
#[cfg(target_os = "macos")]
const NS_VIEW_TAG_BLUR_VIEW: isize = 91_376_254;

/// Re-tint the sidebar vibrancy so its NSVisualEffectView material resolves
/// against the APP theme instead of the system appearance (design §4.6).
///
/// The frontend pushes the resolved theme ('dark' | 'light', never 'system')
/// via `update-vibrancy-theme`. The material itself stays the semantic
/// `Sidebar` one applied in `setup` — what follows the theme is the effect
/// view's `NSAppearance`, which is what a semantic material resolves against.
///
/// Forcing the VIEW's appearance — deliberately not the window's — keeps
/// WKWebView's `prefers-color-scheme` tracking the real system appearance, so
/// settings.store's 'system' theme option (and its matchMedia logic) keeps
/// working; a window-level appearance would mask that signal and could strand
/// the app on a stale theme. The effect view sits behind the web content, so
/// nothing else in the window is affected.
///
/// AppKit calls require the main thread — the listener queues here through
/// `run_on_main_thread` (see the `update-vibrancy-theme` listener in `setup`).
#[cfg(target_os = "macos")]
fn set_vibrancy_theme_appearance(app: &tauri::AppHandle, dark: bool) {
    use objc2_app_kit::{
        NSAppearance, NSAppearanceCustomization, NSAppearanceNameAqua, NSAppearanceNameDarkAqua,
        NSView,
    };
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};

    // SAFETY: AppKit's exported appearance-name constants (static NSStrings
    // with process lifetime); reading them is what names an appearance.
    let name = if dark {
        unsafe { NSAppearanceNameDarkAqua }
    } else {
        unsafe { NSAppearanceNameAqua }
    };
    let Some(appearance) = NSAppearance::appearanceNamed(name) else {
        tracing::warn!("update-vibrancy-theme: NSAppearance is unavailable");
        return;
    };
    let Some(window) = app.get_webview_window("main") else {
        tracing::warn!("update-vibrancy-theme: main window not found");
        return;
    };
    let Ok(handle) = window.window_handle() else {
        tracing::warn!("update-vibrancy-theme: main window has no window handle");
        return;
    };
    let RawWindowHandle::AppKit(appkit) = handle.as_raw() else {
        tracing::warn!("update-vibrancy-theme: unexpected window handle type");
        return;
    };
    // SAFETY: the pointer comes from tauri's own window handle (the root NSView
    // tao installed in the window) and this runs on the main thread; the
    // non-retaining cast is the same pattern window-vibrancy's own apply path
    // uses. The view outlives the call (the window owns it).
    let ns_view: &NSView = unsafe { &*appkit.ns_view.as_ptr().cast::<NSView>() };
    let Some(effect_view) = ns_view.viewWithTag(NS_VIEW_TAG_BLUR_VIEW) else {
        tracing::warn!(
            "update-vibrancy-theme: vibrancy view not found — was apply_vibrancy applied?"
        );
        return;
    };
    NSAppearanceCustomization::setAppearance(&*effect_view, Some(&appearance));
}

pub fn run() {
    // Set up panic hook FIRST so every panic is captured, persisted to disk,
    // and then unwound. GUI builds run without a console, so the hook also
    // writes a report to the app's data dir (see `write_panic_log`).
    std::panic::set_hook(Box::new(|panic_info| {
        let thread = std::thread::current();
        let thread_name = thread.name().unwrap_or("<unnamed>");

        let message = if let Some(s) = panic_info.payload().downcast_ref::<&str>() {
            s.to_string()
        } else if let Some(s) = panic_info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "Unknown panic payload".to_string()
        };

        let location = panic_info
            .location()
            .map(|loc| format!("{}:{}:{}", loc.file(), loc.line(), loc.column()))
            .unwrap_or_else(|| "unknown location".to_string());

        // Use eprintln since tracing may not be initialized or may have issues
        eprintln!("╔══════════════════════════════════════════════════════════════╗");
        eprintln!("║                      PANIC DETECTED                          ║");
        eprintln!("╠══════════════════════════════════════════════════════════════╣");
        eprintln!("║ Thread: {:<54}║", thread_name);
        eprintln!("║ Location: {:<52}║", location);
        eprintln!("╠══════════════════════════════════════════════════════════════╣");
        eprintln!("║ Message:                                                     ║");
        // Wrap long messages
        for line in message.chars().collect::<Vec<_>>().chunks(60) {
            let line_str: String = line.iter().collect();
            eprintln!("║ {:<62}║", line_str);
        }
        eprintln!("╚══════════════════════════════════════════════════════════════╝");

        // Also try to log via tracing if available
        // This may or may not work depending on when the panic occurs
        tracing::error!(
            thread = thread_name,
            location = location,
            message = message,
            "PANIC: Application crashed"
        );

        // Capture backtrace if available
        let backtrace = std::backtrace::Backtrace::force_capture();
        eprintln!("\nBacktrace:\n{}", backtrace);

        // Persist to disk: a GUI build has no console, so the stderr/tracing
        // output above is lost in production. This is the record we diagnose.
        write_panic_log(thread_name, &location, &message, &backtrace);
    }));

    // Initialize tracing
    tracing_subscriber::registry()
        .with(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "gitcraft=debug,git2=warn".into()),
        )
        .with(tracing_subscriber::fmt::layer())
        .init();

    tracing::info!("Starting GitCraft");

    // Build the app with plugins
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build());

    // Single-instance and deep-link plugins (desktop only)
    // Single-instance must be registered BEFORE deep-link for proper callback handling
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        builder = builder
            .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
                // On Windows/Linux, deep links arrive as command line arguments
                if let Some(url) = argv.get(1) {
                    if url.starts_with("gitcraft://") {
                        tracing::info!("Received deep link via single-instance: {}", url);
                        let _ = app.emit("deep-link", url);
                    }
                }
                // Focus the main window when another instance is opened
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.set_focus();
                }
            }))
            .plugin(tauri_plugin_deep_link::init())
            // Remembers window size, position and maximised state across launches.
            // VISIBLE is intentionally excluded: the tray "minimize to tray" feature
            // hides the window via `Window::hide`, and if visibility were persisted
            // the app would relaunch hidden with no obvious way to bring it back.
            // minWidth/minHeight from tauri.conf.json still apply since Tauri clamps
            // any restored size to those constraints. A restored position that no
            // longer matches a connected monitor is left alone by the plugin (it
            // only repositions the window when the saved coordinates intersect an
            // available monitor), so the window can never restore off-screen.
            .plugin(
                tauri_plugin_window_state::Builder::new()
                    .with_state_flags(
                        tauri_plugin_window_state::StateFlags::SIZE
                            | tauri_plugin_window_state::StateFlags::POSITION
                            | tauri_plugin_window_state::StateFlags::MAXIMIZED,
                    )
                    .build(),
            );
    }

    let app = builder
        .manage(WatcherState::default())
        .manage(create_autofetch_state())
        .manage(create_update_state())
        .manage(CancellationRegistry::default())
        .manage(RemoteOpRegistry::default())
        .manage(services::pty::PtyRegistry::default())
        .manage(SharedCommitIndex::default())
        // Offline mode and the remote allowlist, enforced backend-side. The
        // same handle `services::security::global()` hands the guards, so a
        // guard is one line at the top of a command instead of a new `State`
        // parameter on every network command.
        .manage(services::security::global().clone())
        .setup(|app| {
            // Report every `git` subprocess the app runs to the Output panel.
            // Installed before anything else in setup so a command run during
            // startup is not silently dropped. The payload is built (and
            // redacted) in utils::command; this only carries it to the
            // frontend, which `src/services/git-output.service.ts` listens for.
            {
                let emitter = app.handle().clone();
                crate::utils::set_git_command_log_sink(move |entry| {
                    let _ = emitter.emit("git-command-executed", entry);
                });
            }

            // Initialize AI state with config directory
            let config_dir = app.path().app_config_dir().unwrap_or_default();

            // Adopt the security settings the last run was told about, BEFORE
            // anything can run. The frontend pushes them again once its shell
            // mounts, but a fetch triggered in between (auto-fetch resuming a
            // restored repository, a deep link) must not slip through the gap.
            services::security::global().init(config_dir.clone());

            // Keep them in sync from the frontend settings store. Same shape as
            // the tray listener below: the frontend emits on startup and on
            // every change.
            app.listen("update-security-settings", move |event| {
                if let Some(settings) = services::security::global().apply_payload(event.payload())
                {
                    tracing::info!(
                        "Security settings updated: offline={}, allowlist entries={}",
                        settings.offline_mode,
                        settings.remote_allowlist.len()
                    );
                }
            });
            app.manage(create_ai_state(config_dir.clone()));

            // Initialize MCP server state from the saved configuration
            // External MCP servers the AI features may call for context.
            app.manage(std::sync::Arc::new(
                services::ai::mcp_client::ExternalServers::load(&config_dir),
            ));

            let mcp_state = create_mcp_state(config_dir);
            app.manage(mcp_state.clone());

            // MCP write tools ask the user through the UI and announce what
            // they changed; the gate reaches the window through this emitter.
            {
                let handle = app.handle().clone();
                mcp_state
                    .blocking_read()
                    .write_gate()
                    .set_emitter(std::sync::Arc::new(
                        move |event: &str, payload: serde_json::Value| {
                            let _ = handle.emit(event, payload);
                        },
                    ));
            }

            // Restart the MCP server if it was running when the app last exited.
            // A bind failure is recorded in the status so Settings can explain it.
            tauri::async_runtime::spawn(async move {
                let mut server = mcp_state.write().await;
                if server.get_config().enabled {
                    if let Err(e) = server.start().await {
                        tracing::warn!("Failed to auto-start MCP server: {}", e);
                    }
                }
            });

            // Let the MCP insight tools (explain_commit) use the same AI
            // service as the UI.
            {
                let ai_state: tauri::State<'_, AiState> = app.state();
                let mcp: tauri::State<'_, services::ai::mcp::McpState> = app.state();
                let context = mcp.blocking_read().context();
                context.set_ai(ai_state.inner().clone());
            }

            tracing::info!("Application setup complete");

            #[cfg(debug_assertions)]
            {
                if let Some(window) = app.get_webview_window("main") {
                    window.open_devtools();
                } else {
                    tracing::warn!("Main window not found, skipping devtools");
                }
            }

            // Set up system tray
            let minimize_to_tray = Arc::new(AtomicBool::new(false));
            let minimize_to_tray_clone = minimize_to_tray.clone();

            // Listen for tray settings updates from the frontend
            let minimize_to_tray_listener = minimize_to_tray.clone();
            app.listen("update-tray-settings", move |event| {
                if let Ok(settings) = serde_json::from_str::<serde_json::Value>(event.payload()) {
                    if let Some(enabled) = settings.get("minimizeToTray").and_then(|v| v.as_bool())
                    {
                        minimize_to_tray_listener.store(enabled, Ordering::Relaxed);
                        tracing::info!("Minimize to tray setting updated: {}", enabled);
                    }
                }
            });

            // Native menu bar (macOS): relay every menu click to the frontend
            // router as `native-menu-action` with `{ "id": <menu item id> }`.
            // Predefined/section ids are relayed unfiltered — the JS side
            // decides what each id means. The menu itself is pushed by the
            // frontend via `sync_native_menu`; until then the bar stays empty.
            #[cfg(target_os = "macos")]
            {
                app.on_menu_event(|app_handle, event| {
                    let id = event.id().as_ref();
                    let _ = app_handle.emit("native-menu-action", serde_json::json!({ "id": id }));
                });
            }

            // Sidebar vibrancy (macos-support Task 9, design §4.6): a
            // whole-window NSVisualEffectView (semantic Sidebar material,
            // BehindWindow blending) sits behind the web content. The window
            // and webview are transparent (tauri.macos.conf.json) and the
            // sidebar's CSS backgrounds are translucent (ui-shell.ts +
            // macos.css), so the blur reads through the sidebar column; the
            // center/right panels keep opaque backgrounds. Failure is
            // non-fatal — the sidebar then shows its translucent wash over
            // the unblurred backdrop.
            #[cfg(target_os = "macos")]
            {
                if let Some(window) = app.get_webview_window("main") {
                    // Material/state/radius: Sidebar is the material Apple
                    // prescribes for sidebars; the theme channel below re-tints
                    // the view instead of swapping the material, so the
                    // material stays semantic. Defaults: FollowsWindowActiveState,
                    // no corner radius.
                    if let Err(err) = window_vibrancy::apply_vibrancy(
                        &window,
                        window_vibrancy::NSVisualEffectMaterial::Sidebar,
                        None,
                        None,
                    ) {
                        tracing::warn!("Sidebar vibrancy not applied: {err}");
                    }
                } else {
                    tracing::warn!("Sidebar vibrancy skipped: main window not found");
                }

                // Theme-following channel: the frontend (ui-shell.ts, gated on
                // isMacOS()) pushes the RESOLVED theme — 'dark' | 'light',
                // never 'system' — once at startup and on every change. The
                // effect view's NSAppearance follows it (see
                // `set_vibrancy_theme_appearance` for why the view, not the
                // window, is re-tinted).
                let vibrancy_app = app.handle().clone();
                app.listen("update-vibrancy-theme", move |event| {
                    let Ok(payload) = serde_json::from_str::<serde_json::Value>(event.payload())
                    else {
                        tracing::warn!("update-vibrancy-theme: malformed payload");
                        return;
                    };
                    let dark = match payload.get("theme").and_then(serde_json::Value::as_str) {
                        Some("dark") => true,
                        Some("light") => false,
                        other => {
                            tracing::warn!("update-vibrancy-theme: unexpected theme {other:?}");
                            return;
                        }
                    };
                    // AppKit work must run on the main thread, and the listener
                    // is not contractually on it — queue through the event loop.
                    let app_for_task = vibrancy_app.clone();
                    let _ = vibrancy_app.run_on_main_thread(move || {
                        set_vibrancy_theme_appearance(&app_for_task, dark);
                    });
                });
            }

            // Build the tray menu
            use tauri::menu::{MenuBuilder, MenuItemBuilder};
            use tauri::tray::TrayIconBuilder;

            let show_hide =
                MenuItemBuilder::with_id("show_hide", "Show/Hide GitCraft").build(app)?;
            let quit = MenuItemBuilder::with_id("quit", "Quit").build(app)?;

            let menu = MenuBuilder::new(app)
                .item(&show_hide)
                .separator()
                .item(&quit)
                .build()?;

            let mut tray_builder = TrayIconBuilder::new();
            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }
            let _tray = tray_builder
                .menu(&menu)
                .tooltip("GitCraft")
                .on_menu_event(
                    move |app: &tauri::AppHandle, event: tauri::menu::MenuEvent| match event
                        .id()
                        .as_ref()
                    {
                        "show_hide" => {
                            if let Some(window) = app.get_webview_window("main") {
                                if window.is_visible().unwrap_or(false) {
                                    let _ = window.hide();
                                } else {
                                    let _ = window.show();
                                    let _ = window.set_focus();
                                }
                            }
                        }
                        "quit" => {
                            app.exit(0);
                        }
                        _ => {}
                    },
                )
                .on_tray_icon_event(
                    |tray: &tauri::tray::TrayIcon, event: tauri::tray::TrayIconEvent| {
                        if let tauri::tray::TrayIconEvent::Click { .. } = event {
                            if let Some(window) = tray.app_handle().get_webview_window("main") {
                                if window.is_visible().unwrap_or(false) {
                                    let _ = window.hide();
                                } else {
                                    let _ = window.show();
                                    let _ = window.set_focus();
                                }
                            }
                        }
                    },
                )
                .build(app)?;

            // Handle window close event - minimize to tray if enabled
            if let Some(window) = app.get_webview_window("main") {
                let minimize_flag = minimize_to_tray_clone;
                let win_clone = window.clone();
                window.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        if minimize_flag.load(Ordering::Relaxed) {
                            api.prevent_close();
                            let _ = win_clone.hide();
                            tracing::info!("Minimizing to tray instead of closing");
                        }
                    }
                });
            }

            // Start auto-update checking (every 24 hours).
            //
            // Started unconditionally: each tick runs the offline-mode /
            // allowlist gate itself and simply skips while a policy forbids it
            // (see services/update_service.rs), so the schedule survives the
            // setting being turned on and off without a restart.
            let update_state = app.state::<services::UpdateState>().inner().clone();
            let app_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let mut service = update_state.write().await;
                service.start_periodic_check(24, app_handle);
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::repository::open_repository,
            commands::repo_scan::classify_repository_path,
            commands::repo_scan::scan_for_repositories,
            commands::repo_scan::cancel_repository_scan,
            commands::repository::clone_repository,
            commands::repository::cancel_clone,
            commands::repository::init_repository,
            commands::repository::get_clone_filter_info,
            commands::repository::list_tracked_files,
            commands::branch::get_branches,
            commands::branch::create_branch,
            commands::branch::delete_branch,
            commands::branch::delete_remote_branch,
            commands::branch::rename_branch,
            commands::branch::checkout,
            commands::branch::checkout_with_autostash,
            commands::branch::set_upstream_branch,
            commands::branch::unset_upstream_branch,
            commands::branch::get_branch_tracking_info,
            commands::branch::create_orphan_branch,
            // Branch cleanup
            commands::branch_cleanup::get_cleanup_candidates,
            // Branch protection rules
            commands::branch_rules::get_branch_rules,
            commands::branch_rules::set_branch_rule,
            commands::branch_rules::delete_branch_rule,
            commands::commit::get_commit_history,
            commands::commit::get_commit_total,
            commands::commit::get_commit,
            commands::commit::create_commit,
            commands::commit::amend_commit,
            commands::commit::get_commit_message,
            commands::commit::is_head_published,
            commands::commit::edit_commit_date,
            commands::commit::reword_commit,
            commands::commit::search_commits,
            commands::commit::get_file_history,
            commands::staging::get_status,
            commands::staging::stage_files,
            commands::staging::unstage_files,
            commands::staging::discard_changes,
            commands::staging::stage_hunk,
            commands::staging::unstage_hunk,
            commands::staging::write_file_content,
            commands::staging::read_file_content,
            commands::staging::get_file_hunks,
            commands::staging::stage_hunk_by_index,
            commands::staging::discard_hunk_by_index,
            commands::staging::unstage_hunk_by_index,
            commands::staging::stage_lines,
            commands::staging::get_sorted_file_status,
            commands::remote::get_remotes,
            commands::remote::get_fetch_remote,
            commands::remote::get_pull_remote,
            commands::remote::get_push_remote,
            commands::remote::add_remote,
            commands::remote::remove_remote,
            commands::remote::rename_remote,
            commands::remote::set_remote_url,
            commands::remote::fetch,
            commands::remote::fetch_all_remotes,
            commands::remote::get_fetch_status,
            commands::remote::pull,
            commands::remote::push,
            commands::remote::push_to_multiple_remotes,
            commands::remote::cancel_operation,
            commands::remote::deepen_repository,
            commands::remote::unshallow_repository,
            commands::merge::merge,
            commands::merge::preview_merge,
            commands::merge::abort_merge,
            commands::merge::commit_merge,
            commands::merge::rebase,
            commands::merge::continue_rebase,
            commands::merge::abort_rebase,
            commands::merge::get_rebase_commits,
            commands::merge::is_ancestor_of_head,
            commands::merge::execute_interactive_rebase,
            commands::merge::get_conflicts,
            commands::merge::get_blob_content,
            commands::merge::resolve_conflict,
            commands::merge::resolve_conflict_take_side,
            commands::merge::detect_conflict_markers,
            commands::merge::get_conflict_details,
            commands::stash::get_stashes,
            commands::stash::create_stash,
            commands::stash::apply_stash,
            commands::stash::drop_stash,
            commands::stash::pop_stash,
            commands::stash::stash_show,
            commands::tags::get_tags,
            commands::tags::get_tag_details,
            commands::tags::create_tag,
            commands::tags::delete_tag,
            commands::tags::push_tag,
            commands::tags::delete_remote_tag,
            commands::tags::edit_tag_message,
            commands::diff::get_diff,
            commands::diff::get_diff_with_options,
            commands::diff::get_file_diff,
            commands::diff::get_commit_files,
            commands::diff::get_commit_file_diff,
            commands::diff::get_commits_stats,
            commands::diff::get_file_blame,
            commands::diff::get_image_versions,
            commands::refs::get_refs_by_commit,
            commands::describe::describe,
            commands::shortlog::shortlog,
            commands::watcher::start_watching,
            commands::watcher::stop_watching,
            commands::rewrite::cherry_pick,
            commands::rewrite::continue_cherry_pick,
            commands::rewrite::abort_cherry_pick,
            commands::rewrite::skip_cherry_pick,
            commands::rewrite::revert,
            commands::rewrite::continue_revert,
            commands::rewrite::abort_revert,
            commands::rewrite::skip_revert,
            commands::rewrite::reset,
            commands::rewrite::get_rebase_state,
            commands::rewrite::get_rebase_todo,
            commands::rewrite::update_rebase_todo,
            commands::rewrite::skip_rebase_commit,
            commands::rewrite::drop_commit,
            commands::rewrite::reorder_commits,
            commands::rewrite::cherry_pick_from_branch,
            commands::rewrite::cherry_pick_range,
            commands::squash::squash_commits,
            commands::squash::fixup_commit,
            commands::reflog::get_reflog,
            commands::reflog::reset_to_reflog,
            // Undo/redo history
            commands::undo::get_undo_history,
            commands::undo::undo_last_action,
            commands::undo::redo_last_action,
            commands::undo::record_action,
            commands::clean::get_cleanable_files,
            commands::clean::clean_files,
            commands::clean::clean_all,
            commands::bisect::get_bisect_status,
            commands::bisect::bisect_start,
            commands::bisect::bisect_bad,
            commands::bisect::bisect_good,
            commands::bisect::bisect_skip,
            commands::bisect::bisect_reset,
            commands::submodule::get_submodules,
            commands::submodule::add_submodule,
            commands::submodule::init_submodules,
            commands::submodule::update_submodules,
            commands::submodule::sync_submodules,
            commands::submodule::deinit_submodule,
            commands::submodule::remove_submodule,
            commands::worktree::get_worktrees,
            commands::worktree::add_worktree,
            commands::worktree::remove_worktree,
            commands::worktree::prune_worktrees,
            commands::worktree::lock_worktree,
            commands::worktree::unlock_worktree,
            commands::lfs::get_lfs_status,
            commands::lfs::init_lfs,
            commands::lfs::lfs_track,
            commands::lfs::lfs_untrack,
            commands::lfs::get_lfs_files,
            commands::lfs::lfs_pull,
            commands::lfs::lfs_fetch,
            commands::lfs::get_lfs_endpoint,
            commands::lfs::lfs_prune,
            // Repository maintenance
            commands::maintenance::prune_remote_tracking_branches,
            commands::maintenance::run_gc,
            commands::maintenance::run_fsck,
            commands::maintenance::run_prune,
            commands::maintenance::get_repository_stats,
            commands::maintenance::get_pack_info,
            commands::gpg::get_gpg_config,
            commands::gpg::get_gpg_keys,
            commands::gpg::set_signing_key,
            commands::gpg::set_commit_signing,
            commands::gpg::set_tag_signing,
            commands::gpg::get_commits_signatures,
            commands::gpg::get_signing_status,
            commands::ssh::get_ssh_config,
            commands::ssh::get_ssh_keys,
            commands::ssh::generate_ssh_key,
            commands::ssh::test_ssh_connection,
            commands::ssh::add_key_to_agent,
            commands::ssh::list_agent_keys,
            commands::ssh::get_public_key_content,
            commands::ssh::delete_ssh_key,
            commands::config::get_config_value,
            commands::config::set_config_value,
            commands::config::unset_config_value,
            commands::config::get_config_list,
            commands::config::get_user_identity,
            commands::config::set_user_identity,
            commands::config::get_aliases,
            commands::config::set_alias,
            commands::config::delete_alias,
            commands::config::get_common_settings,
            // Line ending and encoding config
            commands::config::get_line_ending_config,
            commands::config::set_line_ending_config,
            commands::config::get_git_config,
            commands::config::set_git_config,
            commands::config::get_all_git_config,
            commands::config::unset_git_config,
            // Unified profiles (git identity + global accounts)
            commands::unified_profiles::get_unified_profiles_config,
            commands::unified_profiles::get_unified_profiles,
            commands::unified_profiles::get_unified_profile,
            commands::unified_profiles::save_unified_profile,
            commands::unified_profiles::delete_unified_profile,
            commands::unified_profiles::set_default_unified_profile,
            // Global account commands (v3)
            commands::unified_profiles::get_global_accounts,
            commands::unified_profiles::get_global_accounts_by_type,
            commands::unified_profiles::get_global_account,
            commands::unified_profiles::save_global_account,
            commands::unified_profiles::delete_global_account,
            commands::unified_profiles::set_default_global_account,
            commands::unified_profiles::set_profile_default_account,
            commands::unified_profiles::remove_profile_default_account,
            commands::unified_profiles::update_global_account_cached_user,
            commands::unified_profiles::get_profile_preferred_account,
            commands::unified_profiles::get_repository_preferred_account,
            commands::unified_profiles::detect_unified_profile_for_repository,
            commands::unified_profiles::get_assigned_unified_profile,
            commands::unified_profiles::assign_unified_profile_to_repository,
            commands::unified_profiles::unassign_unified_profile_from_repository,
            commands::unified_profiles::apply_unified_profile,
            commands::unified_profiles::get_current_git_identity,
            commands::unified_profiles::needs_unified_profiles_migration,
            commands::unified_profiles::preview_unified_profiles_migration,
            commands::unified_profiles::execute_unified_profiles_migration,
            commands::unified_profiles::get_migration_backup_info,
            commands::unified_profiles::restore_migration_backup,
            commands::unified_profiles::delete_migration_backup,
            commands::unified_profiles::get_repository_account,
            commands::credentials::get_credential_helpers,
            commands::credentials::set_credential_helper,
            commands::credentials::unset_credential_helper,
            commands::credentials::get_available_helpers,
            commands::credentials::test_credentials,
            commands::credentials::erase_credentials,
            commands::credentials::store_git_credentials,
            commands::credentials::delete_git_credentials,
            commands::credentials::store_keyring_token,
            commands::credentials::get_keyring_token,
            commands::credentials::delete_keyring_token,
            commands::credentials::detect_credential_manager,
            // GitHub integration
            commands::github::check_github_connection,
            commands::github::detect_github_repo,
            commands::github::detect_github_repo_visibility,
            commands::github::list_pull_requests,
            commands::github::get_pull_request,
            commands::github::create_pull_request,
            commands::github::update_pull_request,
            commands::github::get_pull_request_reviews,
            commands::github::get_github_pr_comments,
            commands::github::add_github_pr_comment,
            commands::github::get_workflow_runs,
            commands::github::get_check_runs,
            commands::github::get_commit_status,
            commands::github::list_github_repositories,
            // Fork sync
            commands::github::list_github_forks,
            commands::github::get_fork_sync_status,
            commands::github::sync_fork_branch,
            commands::github::check_github_user_exists,
            // GitHub Issues
            commands::github::list_issues,
            commands::github::get_issue,
            commands::github::create_issue,
            commands::github::update_issue_state,
            commands::github::get_issue_comments,
            commands::github::add_issue_comment,
            commands::github::get_repo_labels,
            // GitHub Releases
            commands::github::list_releases,
            commands::github::get_release_by_tag,
            commands::github::get_latest_release,
            commands::github::create_release,
            commands::github::delete_release,
            commands::github::configure_github_app,
            commands::github::get_github_app_config,
            commands::github::remove_github_app_config,
            commands::github::list_github_app_installations,
            // Azure DevOps integration
            commands::azure_devops::check_ado_connection,
            commands::azure_devops::detect_ado_repo,
            commands::azure_devops::list_ado_pull_requests,
            commands::azure_devops::get_ado_pull_request,
            commands::azure_devops::create_ado_pull_request,
            commands::azure_devops::update_ado_pull_request,
            commands::azure_devops::get_ado_pr_comments,
            commands::azure_devops::add_ado_pr_comment,
            commands::azure_devops::get_ado_work_items,
            commands::azure_devops::query_ado_work_items,
            commands::azure_devops::create_azure_devops_work_item,
            commands::azure_devops::list_ado_pipeline_runs,
            commands::azure_devops::list_ado_organizations,
            commands::azure_devops::list_ado_repositories,
            commands::azure_devops::check_ado_user_exists,
            // GitLab integration
            commands::gitlab::check_gitlab_connection,
            commands::gitlab::detect_gitlab_repo,
            commands::gitlab::list_gitlab_merge_requests,
            commands::gitlab::get_gitlab_merge_request,
            commands::gitlab::create_gitlab_merge_request,
            commands::gitlab::update_gitlab_merge_request,
            commands::gitlab::get_gitlab_mr_comments,
            commands::gitlab::add_gitlab_mr_comment,
            commands::gitlab::list_gitlab_issues,
            commands::gitlab::create_gitlab_issue,
            commands::gitlab::list_gitlab_pipelines,
            commands::gitlab::get_gitlab_labels,
            commands::gitlab::list_gitlab_projects,
            commands::gitlab::check_gitlab_user_exists,
            // Bitbucket integration
            commands::bitbucket::check_bitbucket_connection,
            commands::bitbucket::check_bitbucket_connection_with_token,
            commands::bitbucket::detect_bitbucket_repo,
            commands::bitbucket::list_bitbucket_pull_requests,
            commands::bitbucket::get_bitbucket_pull_request,
            commands::bitbucket::create_bitbucket_pull_request,
            commands::bitbucket::update_bitbucket_pull_request,
            commands::bitbucket::get_bitbucket_pr_comments,
            commands::bitbucket::add_bitbucket_pr_comment,
            commands::bitbucket::list_bitbucket_issues,
            commands::bitbucket::create_bitbucket_issue,
            commands::bitbucket::list_bitbucket_pipelines,
            commands::bitbucket::list_bitbucket_repositories,
            commands::bitbucket::check_bitbucket_user_exists,
            // Commit templates
            commands::templates::get_commit_template,
            commands::templates::list_templates,
            commands::templates::save_template,
            commands::templates::delete_template,
            commands::templates::get_conventional_types,
            // PR/MR templates
            commands::pr_templates::get_pr_templates,
            commands::pr_templates::get_pr_template_content,
            // Issue templates
            commands::issue_templates::get_issue_templates,
            commands::issue_templates::get_issue_template_content,
            // Auto-fetch
            commands::autofetch::start_auto_fetch,
            commands::autofetch::trigger_auto_fetch,
            commands::autofetch::stop_auto_fetch,
            commands::autofetch::is_auto_fetch_running,
            commands::autofetch::get_remote_status,
            // Auto-update
            commands::update::check_for_update,
            commands::update::download_and_install_update,
            commands::update::start_auto_update_check,
            commands::update::stop_auto_update_check,
            commands::update::is_auto_update_running,
            commands::update::get_app_version,
            // AI provider system
            commands::ai::get_ai_providers,
            commands::ai::get_active_ai_provider,
            commands::ai::set_ai_provider,
            commands::ai::set_ai_api_key,
            commands::ai::set_ai_model,
            commands::ai::test_ai_provider,
            commands::ai::auto_detect_ai_providers,
            commands::ai::get_ai_task_routes,
            commands::ai::set_ai_task_route,
            commands::ai::get_ai_ledger,
            commands::ai::clear_ai_ledger,
            commands::ai::get_ai_privacy_summary,
            commands::ai::generate_commit_message,
            commands::ai::generate_commit_message_stream,
            commands::ai::is_ai_available,
            commands::ai::ai_unavailable_reason,
            commands::ai::suggest_conflict_resolution,
            commands::ai::generate_changelog,
            commands::ai::analyze_staged_changes,
            commands::guardrail::scan_outgoing_changes,
            commands::ai::generate_pr_description,
            commands::ai::suggest_commit_splits,
            commands::ai::suggest_recompose,
            commands::ai_explain::explain_git_target,
            commands::ai_explain::explain_git_target_stream,
            commands::ai_explain::suggest_branch_name,
            commands::ai_explain::suggest_stash_message,
            commands::ai_staging::suggest_hunk_splits,
            commands::ai_staging::stage_hunk_group,
            commands::ai_staging::suggest_fixup_targets,
            commands::ai_review::review_branch_diff,
            commands::ai_review::suggest_comment_resolution_patch,
            commands::ai_review::apply_comment_resolution_patch,
            commands::ai_review::explain_ci_failure,
            commands::recompose::get_recompose_source,
            commands::recompose::apply_recompose,
            commands::recompose::get_last_recompose,
            commands::recompose::undo_recompose,
            commands::ai::explain_conflict,
            commands::ai::find_reflog_entry,
            commands::merge::preview_rebase,
            // MCP server
            commands::mcp_client::list_external_mcp_servers,
            commands::mcp_client::save_external_mcp_server,
            commands::mcp_client::remove_external_mcp_server,
            commands::mcp_client::list_external_mcp_tools,
            commands::mcp_client::preview_external_mcp_context,
            commands::mcp::start_mcp_server,
            commands::mcp::stop_mcp_server,
            commands::mcp::get_mcp_status,
            commands::mcp::get_mcp_config,
            commands::mcp::set_mcp_config,
            commands::mcp::regenerate_mcp_token,
            commands::mcp::get_mcp_write_settings,
            commands::mcp::set_mcp_write_settings,
            commands::mcp::get_pending_mcp_consents,
            commands::mcp::respond_mcp_consent,
            commands::mcp::list_mcp_clients,
            commands::mcp::create_mcp_client,
            commands::mcp::revoke_mcp_client,
            commands::mcp::get_mcp_stdio_command,
            // OAuth authentication
            commands::oauth::oauth_get_authorize_url,
            commands::oauth::oauth_exchange_code,
            commands::oauth::oauth_refresh_token,
            commands::oauth::oauth_wait_for_callback,
            commands::oauth::oauth_cancel_flow,
            commands::oauth::discover_oidc_provider,
            commands::oauth::decode_oidc_id_token,
            // Git Flow
            commands::gitflow::get_gitflow_config,
            commands::gitflow::init_gitflow,
            commands::gitflow::gitflow_start_feature,
            commands::gitflow::gitflow_finish_feature,
            commands::gitflow::gitflow_record_squash_finish,
            commands::gitflow::gitflow_start_release,
            commands::gitflow::gitflow_finish_release,
            commands::gitflow::gitflow_start_hotfix,
            commands::gitflow::gitflow_finish_hotfix,
            // Patch operations
            commands::patch::create_patch,
            commands::patch::apply_patch,
            commands::patch::apply_patch_to_index,
            // Archive
            commands::archive::create_archive,
            commands::archive::get_archive_files,
            // Bundle
            commands::bundle::bundle_create,
            commands::bundle::bundle_verify,
            commands::bundle::bundle_list_heads,
            commands::bundle::bundle_unbundle,
            // Git Notes
            commands::notes::get_note,
            commands::notes::get_notes,
            commands::notes::set_note,
            commands::notes::remove_note,
            commands::notes::get_notes_refs,
            // Gitignore management
            commands::gitignore::get_gitignore,
            commands::gitignore::add_to_gitignore,
            commands::gitignore::remove_from_gitignore,
            commands::gitignore::is_ignored,
            commands::gitignore::check_ignore,
            commands::gitignore::check_ignore_verbose,
            commands::gitignore::get_gitignore_templates,
            // Gitattributes management
            commands::gitattributes::get_gitattributes,
            commands::gitattributes::add_gitattribute,
            commands::gitattributes::remove_gitattribute,
            commands::gitattributes::update_gitattribute,
            commands::gitattributes::get_common_attributes,
            // Git Hooks
            commands::hooks::get_hooks,
            commands::hooks::get_hook,
            commands::hooks::save_hook,
            commands::hooks::delete_hook,
            commands::hooks::toggle_hook,
            commands::hooks::get_hook_execution_logs,
            commands::hooks::clear_hook_execution_logs,
            // Terminal integration
            commands::terminal::open_terminal,
            commands::pty::pty_spawn,
            commands::pty::pty_write,
            commands::pty::pty_resize,
            commands::pty::pty_kill,
            commands::agent_sessions::list_agent_sessions,
            commands::agent_hooks::get_agent_hooks_status,
            commands::agent_hooks::install_agent_hooks,
            commands::agent_hooks::uninstall_agent_hooks,
            commands::agent_hooks::get_agent_attribution,
            commands::checkpoint::create_checkpoint,
            commands::checkpoint::list_checkpoints,
            commands::checkpoint::get_checkpoint_files,
            commands::checkpoint::restore_checkpoint,
            commands::checkpoint::delete_checkpoint,
            commands::stack::set_branch_parent,
            commands::stack::clear_branch_parent,
            commands::stack::get_stacks,
            commands::restack::preview_restack,
            commands::restack::restack,
            commands::terminal::open_file_manager,
            commands::terminal::open_in_editor,
            // Repository statistics
            commands::stats::get_repo_stats,
            commands::stats::get_contributor_stats,
            commands::stats::get_repo_statistics,
            // Search / grep
            commands::search::search_in_files,
            commands::search::search_in_diff,
            commands::search::search_in_commits,
            commands::search::search_in_commit_messages,
            commands::search::search_commits_by_content,
            commands::search::search_commits_by_file,
            // Search index (background indexing)
            commands::search_index::build_search_index,
            commands::search_index::search_index,
            commands::search_index::refresh_search_index,
            commands::search_index::drop_search_index,
            // Sparse checkout
            commands::sparse_checkout::get_sparse_checkout_config,
            commands::sparse_checkout::enable_sparse_checkout,
            commands::sparse_checkout::disable_sparse_checkout,
            commands::sparse_checkout::set_sparse_checkout_patterns,
            commands::sparse_checkout::add_sparse_checkout_patterns,
            // Avatar / Gravatar
            commands::avatar::get_avatar_url,
            commands::avatar::get_avatar_urls,
            // Commit signature verification
            commands::signature::verify_commit_signature,
            commands::signature::get_commits_signature_info,
            commands::signature::get_signing_config,
            // Branch comparison
            commands::compare::compare_branches,
            // External diff tool
            commands::difftool::get_diff_tool,
            commands::difftool::set_diff_tool,
            commands::difftool::list_diff_tools,
            commands::difftool::launch_diff_tool,
            // External merge tool
            commands::merge_tool::get_merge_tool_config,
            commands::merge_tool::set_merge_tool_config,
            commands::merge_tool::launch_merge_tool,
            commands::merge_tool::get_available_merge_tools,
            commands::merge_tool::auto_detect_merge_tool,
            // File operations (reveal, open in app/editor)
            commands::file::reveal_in_file_manager,
            commands::file::open_in_default_app,
            commands::file::open_in_configured_editor,
            commands::file::get_editor_config,
            commands::file::set_editor_config,
            // File encoding detection and conversion
            commands::encoding::detect_file_encoding,
            commands::encoding::convert_file_encoding,
            // Checkout file from commit/branch
            commands::checkout_file::checkout_file_from_commit,
            commands::checkout_file::checkout_file_from_branch,
            commands::checkout_file::get_file_at_commit,
            // Clipboard operations
            commands::clipboard::get_commit_info_for_copy,
            commands::clipboard::get_file_path_for_copy,
            // Commit message validation
            commands::validation::validate_commit_message,
            commands::validation::get_commit_message_rules,
            commands::validation::set_commit_message_rules,
            // Workspaces
            commands::workspace::get_workspaces,
            commands::workspace::get_workspace,
            commands::workspace::save_workspace,
            commands::workspace::delete_workspace,
            commands::workspace::add_repository_to_workspace,
            commands::workspace::remove_repository_from_workspace,
            commands::workspace::update_workspace_last_opened,
            commands::workspace::validate_workspace_repositories,
            commands::workspace::search_workspace,
            commands::workspace::export_workspace,
            commands::workspace::import_workspace,
            // Bookmarks & recent repos
            commands::bookmarks::get_bookmarks,
            commands::bookmarks::add_bookmark,
            commands::bookmarks::remove_bookmark,
            commands::bookmarks::update_bookmark,
            commands::bookmarks::get_recent_repos,
            commands::bookmarks::record_repo_opened,
            // Custom actions
            commands::custom_actions::get_custom_actions,
            commands::custom_actions::save_custom_action,
            commands::custom_actions::delete_custom_action,
            commands::custom_actions::run_custom_action,
            // Advanced search
            commands::advanced_search::filter_commits,
            commands::advanced_search::get_branch_diff_commits,
            commands::advanced_search::get_file_log,
            // JIRA integration
            commands::jira::get_jira_config,
            commands::jira::save_jira_config,
            commands::jira::delete_jira_config,
            commands::jira::test_jira_connection,
            commands::jira::get_jira_issues,
            commands::jira::get_jira_issue,
            commands::jira::get_jira_transitions,
            commands::jira::transition_jira_issue,
            commands::jira::create_branch_from_jira,
            // Native macOS menu bar (always-compiled wrapper; body is cfg-branched)
            sync_native_menu,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = event {
            if let Some(window) = app_handle.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (&app_handle, &event);
        }
    });
}
