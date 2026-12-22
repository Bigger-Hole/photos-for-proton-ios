#[tauri::command]
fn runtime_environment() -> serde_json::Value {
    serde_json::json!({ "platform": "ios", "version": env!("CARGO_PKG_VERSION") })
}

#[tauri::mobile_entry_point]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_photos_mobile::init())
        .setup(|app| {
            media::setup(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            runtime_environment,
            media::mobile_media
        ])
        .run(tauri::generate_context!())
        .expect("could not start Photos for Proton");
}
#[path = "mobile_media.rs"]
mod media;
