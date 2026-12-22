// swift-tools-version: 5.9
import PackageDescription
let package = Package(
    name: "tauri-plugin-photos-mobile",
    platforms: [.iOS(.v16)],
    products: [.library(name: "tauri-plugin-photos-mobile", type: .static, targets: ["tauri-plugin-photos-mobile"])],
    dependencies: [.package(name: "Tauri", path: "../.tauri/tauri-api"), .package(path: "../native-core")],
    targets: [.target(name: "tauri-plugin-photos-mobile", dependencies: [.byName(name: "Tauri"), .product(name: "PhotosMobileCore", package: "native-core")], path: "Sources")]
)
