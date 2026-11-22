import { describe, expect, it } from "vitest";
import { detectPlatform } from "./recipes";

describe("detectPlatform", () => {
  it("recognises the three supported platforms", () => {
    expect(detectPlatform("https://www.instagram.com/reel/abc")).toBe("instagram");
    expect(detectPlatform("https://youtube.com/shorts/x")).toBe("youtube");
    expect(detectPlatform("https://youtu.be/x")).toBe("youtube");
    expect(detectPlatform("https://pin.it/abc")).toBe("pinterest");
  });
  it("rejects other sites", () => {
    expect(detectPlatform("https://tiktok.com/@a")).toBeNull();
  });
});
