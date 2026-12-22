// swift-tools-version: 5.9
import PackageDescription
let package = Package(
    name: "PhotosMobileCore",
    platforms: [.macOS(.v13), .iOS(.v16)],
    products: [.library(name: "PhotosMobileCore", targets: ["PhotosMobileCore"])],
    targets: [
        .target(name: "PhotosMobileCore"),
        .testTarget(name: "PhotosMobileCoreTests", dependencies: ["PhotosMobileCore"], resources: [.copy("Fixtures")])
    ]
)
