const COMMANDS: &[&str] = &["request", "register_listener", "remove_listener"];

fn main() {
  println!("cargo:rerun-if-changed=native-core");
  tauri_plugin::Builder::new(COMMANDS)
    .ios_path("ios")
    .build();
}
