import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

export function probe(command, args = [], env = process.env) {
  const result = spawnSync(command, args, { env, encoding: "utf8", timeout: 15000 });
  return { ok: result.status === 0, text: (result.stdout || "").trim() };
}
export function iosEnvironment() {
  const selected = probe("xcode-select", ["-p"]).text;
  const developer = [process.env.DEVELOPER_DIR, selected.includes(".app/") ? selected : undefined, "/Applications/Xcode.app/Contents/Developer"].find((p) => p && existsSync(join(p, "usr", "bin", "xcodebuild")));
  const rustup = probe("brew", ["--prefix", "rustup"]).text;
  const paths = [developer && join(developer, "usr", "bin"), join(homedir(), ".cargo", "bin"), rustup && join(rustup, "bin")].filter((p) => p && existsSync(p));
  return { ...process.env, ...(developer ? { DEVELOPER_DIR: developer } : {}), PATH: [...new Set([...paths, ...(process.env.PATH || "").split(delimiter)])].join(delimiter) };
}
