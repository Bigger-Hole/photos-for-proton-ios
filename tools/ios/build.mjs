#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { iosEnvironment } from "./environment.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const app = join(root, "app");
const mode = process.argv[2];
if (!["simulator", "device"].includes(mode) || process.argv.some((arg) => arg === "--help")) {
  console.log("Usage: node tools/ios/build.mjs simulator|device [--debug]\nDevice output is an unsigned IPA for signing with your sideload tool.");
  process.exitCode = mode === "--help" || process.argv.includes("--help") ? 0 : 1;
} else {
  const env = iosEnvironment();
  const home = homedir();
  const cargoHome = resolve(env.CARGO_HOME || join(home, ".cargo"));
  const remappedPaths = new Map();
  for (const [path, replacement] of [[home, "/build/home"], [root, "/build/photos-for-proton"], [cargoHome, "/build/cargo"]]) {
    remappedPaths.set(path, replacement);
    if (existsSync(path)) remappedPaths.set(realpathSync(path), replacement);
  }
  if (mode === "device") {
    // Preserve caller flags and keep absolute build paths out of Rust panic metadata.
    const separator = "\x1f";
    const flags = env.CARGO_ENCODED_RUSTFLAGS?.split(separator) ?? env.RUSTFLAGS?.trim().split(/\s+/) ?? [];
    env.CARGO_ENCODED_RUSTFLAGS = [
      ...flags.filter(Boolean),
      ...Array.from(remappedPaths, ([path, replacement]) => `--remap-path-prefix=${path}=${replacement}`),
    ].join(separator);
  }
  const run = (command, args, cwd = root) => {
    const result = spawnSync(command, args, { env, cwd, stdio: "inherit" });
    if (result.error) throw new Error(`Could not run ${command}`);
    if (result.status !== 0) throw new Error(`${command} failed (${result.status ?? "stopped"})`);
  };
  try {
    const { version } = JSON.parse(readFileSync(join(app, "src-tauri/tauri.ios.conf.json"), "utf8"));
    if (typeof version !== "string" || !/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(version)) {
      throw new Error("Set the iOS version to three numeric components in tauri.ios.conf.json");
    }
    run(process.execPath, [join(root, "tools/ios/check.mjs")]);
    const cli = join(app, "node_modules/@tauri-apps/cli/tauri.js");
    if (!existsSync(cli)) throw new Error("Run npm --prefix app ci first");
    if (!existsSync(join(app, "src-tauri/gen/apple/project.yml"))) run(process.execPath, [cli, "ios", "init", "--ci", "--skip-targets-install"], app);
    const apple = join(app, "src-tauri/gen/apple");
    // Tauri's generated catalogue may retain its default logo. Copy the dedicated
    // iOS artwork on every device/simulator build.
    const icons = join(app, "src-tauri/icons/ios");
    const iconSet = join(apple, "Assets.xcassets/AppIcon.appiconset");
    const catalogue = JSON.parse(readFileSync(join(iconSet, "Contents.json"), "utf8"));
    for (const image of catalogue.images) {
      if (typeof image.filename !== "string" || !/^AppIcon-[A-Za-z0-9.@-]+\.png$/.test(image.filename)) throw new Error("Invalid iOS icon catalogue");
      const source = join(icons, image.filename);
      if (!existsSync(source)) throw new Error(`Missing Photos for Proton icon: ${image.filename}`);
      copyFileSync(source, join(iconSet, image.filename));
    }
    // Generated static libraries must be linked, never copied as resources on rebuild.
    const project = join(apple, "project.yml");
    const source = readFileSync(project, "utf8");
    const patched = source.replace(/^(\s*)- path: Externals\s*$/m, '$1- path: Externals\n$1  excludes: ["**/*.a"]');
    if (!source.includes('excludes: ["**/*.a"]') && patched !== source) {
      writeFileSync(project, patched);
      run("xcodegen", ["generate"], apple);
    }
    // Xcode supplies the simulator's Keychain identity through simulated entitlements.
    // --no-sign removes that identity and causes errSecMissingEntitlement (-34018).
    const args = [cli, "ios", "build", "--target", mode === "device" ? "aarch64" : "aarch64-sim", "--ci"];
    if (mode === "simulator" || process.argv.includes("--debug")) args.push("--debug");
    if (mode === "device") args.push("--no-sign", "--archive-only");
    run(process.execPath, args, app);
    if (mode === "device") {
      const buildRoot = join(app, "src-tauri/gen/apple/build");
      const base = join(buildRoot, "arm64");
      const archives = [buildRoot, base].filter(existsSync).flatMap((folder) => readdirSync(folder, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name.endsWith(".xcarchive")).map((d) => join(folder, d.name))).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
      let bundle;
      for (const archive of archives) {
        const applications = join(archive, "Products/Applications");
        const name = existsSync(applications) && readdirSync(applications).find((name) => name.endsWith(".app"));
        if (name) { bundle = join(applications, name); break; }
      }
      // Some Tauri/Xcode versions place the unsigned bundle directly beside the archive.
      if (!bundle && existsSync(base)) { const name = readdirSync(base).find((name) => name.endsWith(".app")); if (name) bundle = join(base, name); }
      if (!bundle) throw new Error("No device app found in the completed archive");
      const inspect = (command, args) => {
        const result = spawnSync(command, args, { env, encoding: "utf8" });
        if (result.status !== 0) throw new Error(`Could not inspect device app with ${command}`);
        return result.stdout.trim();
      };
      const plist = join(bundle, "Info.plist");
      const property = (key) => inspect("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, plist]);
      if (property("CFBundleIdentifier") !== "eu.akoos.photos.ios" || property("CFBundleSupportedPlatforms:0") !== "iPhoneOS") throw new Error("Archive is not the expected iPhone device app");
      if (property("CFBundleShortVersionString") !== version) throw new Error(`Device app version does not match iOS version ${version}`);
      const executable = join(bundle, property("CFBundleExecutable"));
      if (inspect("lipo", ["-archs", executable]) !== "arm64") throw new Error("Device app must contain arm64 code");
      const binary = readFileSync(executable);
      if (Array.from(remappedPaths.keys()).some((path) => binary.includes(`${path}/`))) {
        throw new Error("Device executable contains a local build path. Rebuild with Rust path remapping before packaging.");
      }
      const output = join(root, ".artifacts/ios"); mkdirSync(output, { recursive: true });
      const staging = mkdtempSync(join(tmpdir(), "pfp-ipa-"));
      try {
        mkdirSync(join(staging, "Payload"));
        run("ditto", [bundle, join(staging, "Payload", "Photos for Proton.app")]);
        const filename = `Photos-for-Proton-iOS-${version}-unsigned.ipa`;
        const ipa = join(output, filename);
        run("ditto", ["-c", "-k", "--norsrc", "--noextattr", "--noqtn", "--keepParent", join(staging, "Payload"), ipa]);
        const sha256 = createHash("sha256").update(readFileSync(ipa)).digest("hex");
        writeFileSync(`${ipa}.sha256`, `${sha256}  ${filename}\n`);
        console.log(`\nUnsigned device IPA: ${ipa}\nSign it with your sideload tool before installing. This is not an App Store export.`);
      } finally { rmSync(staging, { recursive: true, force: true }); }
    }
  } catch (error) { console.error(error instanceof Error ? error.message : "iOS build failed"); process.exitCode = 1; }
}
