use serde_json::Value;
use tauri::{
    plugin::{Builder, PluginHandle, TauriPlugin},
    AppHandle, Manager, Runtime,
};

tauri::ios_plugin_binding!(init_plugin_photos_mobile);
pub struct PhotosMobile<R: Runtime>(PluginHandle<R>);

#[tauri::command]
async fn request<R: Runtime>(app: AppHandle<R>, payload: Value) -> Result<Value, String> {
    let action = payload
        .get("action")
        .and_then(Value::as_str)
        .ok_or("Invalid native action")?;
    if !matches!(
        action,
        "vision_text"
            | "vision_preview"
            | "vision_load"
            | "vision_save"
            | "pick_location"
            | "image_metadata"
            | "original_digest"
            | "wifi_connected"
            | "hidden_status"
            | "hidden_configure"
            | "hidden_authenticate"
            | "camera_backup"
            | "video_trim"
            | "copy_text"
            | "image_inspect"
            | "image_decode"
            | "image_encode"
            | "share_original"
            | "http_start"
            | "http_body_begin"
            | "http_body_write"
            | "http_read"
            | "http_cancel"
            | "http_cancel_all"
            | "session_read"
            | "session_status"
            | "session_profiles"
            | "session_select"
            | "session_label"
            | "session_configure"
            | "session_lock"
            | "session_write"
            | "session_clear"
            | "open_sign_in"
            | "close_sign_in"
            | "set_private"
            | "clear_cover"
            | "opening_stage"
            | "bootstrap_read"
            | "record_bind"
            | "record_read"
            | "record_write"
    ) {
        return Err("Unsupported native action".into());
    }
    let handle = app.state::<PhotosMobile<R>>().0.clone();
    handle
        .run_mobile_plugin_async("request", payload)
        .await
        .map_err(|_| "Native operation failed".to_string())
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("photos-mobile")
        .invoke_handler(tauri::generate_handler![request])
        .setup(|app, api| {
            let handle = api.register_ios_plugin(init_plugin_photos_mobile)?;
            app.manage(PhotosMobile(handle));
            Ok(())
        })
        .build()
}
