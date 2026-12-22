pub mod commands;
pub mod config;
pub mod context;
pub mod finder;
pub mod firewall;
pub mod gguf;
pub mod gpu;
pub mod download_jobs;
pub mod hardware;
pub mod llama_env;
pub mod metrics;
pub mod models;
pub mod onboarding;
pub mod paths;
pub mod process;
pub mod proxy;
pub mod recommend;
pub mod scanner;
pub mod state;
pub mod stats;
pub mod util;

use std::sync::Arc;

use tauri::{Emitter, Manager};

use crate::commands::SharedState;
use crate::paths::AppPaths;
use crate::state::AppState;

pub fn run() {
    let _ = env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info")).try_init();

    let paths = AppPaths::new();
    log::info!("数据目录: {}", paths.data_dir.display());
    let state: SharedState = Arc::new(AppState::load(paths));

    let state_for_exit = state.clone();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(state)
        .on_page_load(|webview, payload| {
            log::debug!("page load [{}]: {:?} {}", webview.label(), payload.event(), payload.url());
        })
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_title("LlamaValet");
            }
            // Start the OpenAI-compatible routing proxy on the configured proxy port.
            let shared = app.state::<SharedState>().inner().clone();
            proxy::spawn(app.handle().clone(), shared.clone());
            metrics::spawn(shared.clone());
            hardware::spawn(shared.clone());
            // M7: silently detect llama-server.exe / GGUF models in the background and push
            // the result to the UI when done (the onboarding modal listens for this event).
            // Only run on a fresh install: if llama-server and models are already configured,
            // skip the bounded disk scan entirely (manual re-detection is still available).
            let onboarding_handle = app.handle().clone();
            let onboarding_shared = shared.clone();
            tauri::async_runtime::spawn(async move {
                if !onboarding::should_run_startup_detection(&onboarding_shared) {
                    log::info!("onboarding: 已配置 llama-server 且模型库非空，跳过启动静默检测");
                    return;
                }
                let status = onboarding::detect(&onboarding_shared).await;
                let _ = onboarding_handle.emit("onboarding-result", &status);
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_config,
            commands::set_config,
            commands::get_data_dir,
            commands::get_vram_total_bytes,
            commands::get_proxy_status,
            commands::set_lan_access,
            commands::get_lan_access_status,
            commands::get_hardware_stats,
            commands::get_onboarding_status,
            commands::detect_onboarding,
            commands::get_recommendation_config_info,
            commands::update_model_recommendation,
            commands::list_models,
            commands::get_context_plan,
            commands::scan_models,
            commands::add_model_file,
            commands::update_model,
            commands::delete_model,
            commands::find_llama_server,
            commands::test_llama_server,
            commands::get_llama_variant_plan,
            commands::get_llama_server_backend,
            commands::download_llama_bundle,
            commands::download_gguf_model,
            commands::list_download_jobs,
            commands::set_download_paused,
            commands::stop_all_downloads,
            commands::exit_app,
            commands::check_llama_downloads,
            commands::extract_llama_archives,
            commands::start_model,
            commands::stop_active,
            commands::get_active_instance,
            commands::get_active_logs,
            commands::get_stats,
            commands::get_stats_global,
            commands::get_stats_model,
            commands::reset_stats,
            commands::open_logs_dir,
            commands::delete_logs,
            commands::get_storage_locations,
            commands::open_log_file,
            commands::reveal_path,
            commands::open_external_url,
            commands::open_llama_webui,
            commands::read_image_data_url,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    // Clean up on exit: release the elevated firewall helper, stop llama-server (job object
    // also guarantees cleanup if the app crashes), and flush pending stats. Idempotent so
    // running it on both ExitRequested and Exit is safe.
    let cleanup = move |state: &SharedState| {
        // Last-resort: kill any download curl children still running (keep `.part` files here;
        // the explicit "stop & delete partials" path removes them before `app.exit`).
        download_jobs::abort_all_sync(false);
        firewall::shutdown(state);
        process::shutdown(state);
        metrics::flush_stats_sync(state);
    };
    app.run(move |_handle, event| match event {
        tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit => cleanup(&state_for_exit),
        _ => {}
    });
}
