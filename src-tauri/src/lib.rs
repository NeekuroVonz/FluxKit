mod commands;
mod models;

use commands::{batch, image, launch, media, pdf, presets};
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let launch_args: Vec<String> = std::env::args().skip(1).collect();
    tauri::Builder::default()
        // Must be first: a second fluxkit.exe forwards its paths here and exits.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            launch::forward(app, argv)
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(batch::DuplicateState::default())
        .manage(launch::LaunchPaths(std::sync::Mutex::new(
            launch::paths_from_args(&launch_args),
        )))
        .setup(|app| {
            let store = presets::PresetStore::load(&app.path().app_data_dir()?)?;
            app.manage(store);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::save_text_file,
            launch::take_launch_paths,
            // Smart Drop + File Batch
            batch::classify_paths,
            batch::preview_rename,
            batch::apply_rename,
            batch::scan_duplicates,
            batch::delete_duplicates,
            // Image Studio + OCR
            image::process_images,
            image::ocr_images,
            image::ocr_languages,
            // PDF Master
            pdf::merge_pdfs,
            pdf::split_pdf,
            pdf::images_to_pdf,
            // Media Lite
            media::ffmpeg_status,
            media::run_media,
            // Presets
            presets::list_presets,
            presets::save_preset,
            presets::delete_preset,
            presets::set_preset_pinned,
            presets::export_presets,
            presets::import_presets,
        ])
        .run(tauri::generate_context!())
        .expect("error while running FluxKit");
}
