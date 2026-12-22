#!/usr/bin/env node
// Read-only iOS build diagnostics. Never installs tools or changes xcode-select.
import { iosEnvironment, probe } from "./environment.mjs";

let missing = 0;
function report(ok, name, detail) {
  console.log(`${ok ? "OK" : "MISSING"} ${name}: ${detail}`);
  if (!ok) missing++;
}
const env = iosEnvironment();
const run = (command, args = []) => probe(command, args, env);

console.log("Photos for Proton — iOS build prerequisites\n");
report(process.platform === "darwin", "macOS", process.platform === "darwin" ? "available" : "iOS builds require a Mac");
const xcode = run("xcodebuild", ["-version"]);
report(xcode.ok && !!env.DEVELOPER_DIR?.includes(".app/"), "full Xcode",
  xcode.ok ? xcode.text.replaceAll("\n", "; ") : "Install Xcode from the Mac App Store, open it and complete setup. Command Line Tools alone cannot build iOS.");
const deviceSdk = run("xcrun", ["--sdk", "iphoneos", "--show-sdk-path"]);
report(deviceSdk.ok, "iOS device SDK", deviceSdk.ok ? deviceSdk.text : "Add iOS platform support in Xcode Settings > Components.");
const simulatorSdk = run("xcrun", ["--sdk", "iphonesimulator", "--show-sdk-path"]);
report(simulatorSdk.ok, "iOS simulator SDK", simulatorSdk.ok ? simulatorSdk.text : "Add the iOS simulator in Xcode Settings > Components.");
const cargo = run("cargo", ["--version"]);
report(cargo.ok, "Rust toolchain", cargo.ok ? cargo.text : "Install Rust using https://rustup.rs, then open a new terminal.");
const targets = run("rustup", ["target", "list", "--installed"]);
const installed = new Set(targets.text.split(/\s+/));
for (const target of ["aarch64-apple-ios", process.arch === "arm64" ? "aarch64-apple-ios-sim" : "x86_64-apple-ios"]) {
  report(targets.ok && installed.has(target), target,
    installed.has(target) ? "installed" : `Run: rustup target add ${target}`);
}
const pods = run("pod", ["--version"]);
report(pods.ok, "CocoaPods", pods.ok ? pods.text : "Install CocoaPods (for example: brew install cocoapods).");
console.log(`\n${missing ? `${missing} prerequisite(s) need attention.` : "Build prerequisites are ready."}`);
console.log("This check does not verify signing, provisioning, a connected phone or application compatibility.");
process.exitCode = missing ? 1 : 0;
