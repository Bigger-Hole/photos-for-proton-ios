import { describe, expect, it } from "vitest";
import { resolvePlatform } from "./platform";
describe("host platform capabilities", () => {
  it("keeps iOS mobile even when an iPad reports a desktop Mac user agent", () => {
    expect(resolvePlatform("ios", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)")).toBe("ios");
  });
  it("preserves desktop detection for ordinary browser previews", () => {
    expect(resolvePlatform(undefined, "Windows NT 10.0")).toBe("windows");
    expect(resolvePlatform(undefined, "Macintosh")).toBe("macos");
    expect(resolvePlatform(undefined, "Linux x86_64")).toBe("linux");
  });
});
