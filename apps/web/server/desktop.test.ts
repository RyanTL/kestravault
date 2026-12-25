import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { autoMacInstaller, DESKTOP_DIR, macInstaller, removeMacInstaller, saveMacInstaller } from "./desktop.ts";

const streamOf = (buf: Buffer) => new Blob([new Uint8Array(buf)]).stream();

/** Enough of a .dmg for the check: some data, then the 512-byte "koly" trailer. */
function fakeDmg(): Buffer {
  const trailer = Buffer.alloc(512);
  trailer.write("koly", 0, "latin1");
  return Buffer.concat([Buffer.from("disk image data"), trailer]);
}

/** What deploy/kv leaves behind after fetching CI's build. */
function dropAuto(dmg: Buffer, meta: object | string) {
  mkdirSync(DESKTOP_DIR, { recursive: true });
  writeFileSync(join(DESKTOP_DIR, "auto.dmg"), dmg);
  writeFileSync(join(DESKTOP_DIR, "auto.json"), typeof meta === "string" ? meta : JSON.stringify(meta));
}

describe("desktop installer", () => {
  afterEach(() => {
    removeMacInstaller();
    rmSync(join(DESKTOP_DIR, "auto.dmg"), { force: true });
    rmSync(join(DESKTOP_DIR, "auto.json"), { force: true });
  });

  it("stores an uploaded .dmg and serves it back", async () => {
    const dmg = fakeDmg();
    const info = await saveMacInstaller(streamOf(dmg), "KestraVault-Pages-0.2.0-arm64.dmg");
    expect(info).toMatchObject({
      name: "KestraVault-Pages-0.2.0-arm64.dmg",
      size: dmg.length,
      version: "0.2.0",
      source: "upload",
    });
    const mac = macInstaller();
    expect(mac?.size).toBe(dmg.length);
    expect(readFileSync(mac!.path)).toEqual(dmg);
  });

  it("refuses a file that isn't a disk image and keeps the previous one", async () => {
    await saveMacInstaller(streamOf(fakeDmg()), "good.dmg");
    await expect(saveMacInstaller(streamOf(Buffer.alloc(2048, 1)), "bad.dmg")).rejects.toThrow(/isn't a macOS installer/);
    expect(macInstaller()?.name).toBe("good.dmg");
  });

  it("cleans up the download name", async () => {
    expect((await saveMacInstaller(streamOf(fakeDmg()), '../evil"name.exe')).name).toBe("KestraVault-Pages-arm64.dmg");
    expect((await saveMacInstaller(streamOf(fakeDmg()), "dir/Kestra (1).dmg")).name).toBe("Kestra (1).dmg");
  });

  it("removes it", async () => {
    await saveMacInstaller(streamOf(fakeDmg()), "x.dmg");
    removeMacInstaller();
    expect(macInstaller()).toBeNull();
  });

  it("picks up the build deploy/kv dropped in, with its version", () => {
    const dmg = fakeDmg();
    dropAuto(dmg, {
      name: "KestraVault-Pages-0.3.0-arm64.dmg",
      version: "0.3.0",
      installedAt: 1_760_000_000,
      digest: "sha256:abc",
    });
    const mac = macInstaller();
    expect(mac).toMatchObject({
      name: "KestraVault-Pages-0.3.0-arm64.dmg",
      version: "0.3.0",
      source: "auto",
      size: dmg.length,
      uploadedAt: 1_760_000_000_000,
    });
    expect(readFileSync(mac!.path)).toEqual(dmg);
  });

  it("reads the version from the name when the sidecar has none", () => {
    dropAuto(fakeDmg(), { name: "KestraVault-Pages-0.4.1-arm64.dmg" });
    expect(autoMacInstaller()).toMatchObject({ version: "0.4.1", source: "auto" });
  });

  it("ignores a dropped file that isn't a disk image, or has no readable sidecar", () => {
    dropAuto(Buffer.alloc(2048, 1), { name: "x.dmg" });
    expect(macInstaller()).toBeNull();
    dropAuto(fakeDmg(), "not json");
    expect(macInstaller()).toBeNull();
    rmSync(join(DESKTOP_DIR, "auto.json"));
    expect(macInstaller()).toBeNull();
  });

  it("lets an upload override the automatic build, and falls back when it's removed", async () => {
    dropAuto(fakeDmg(), { name: "KestraVault-Pages-0.3.0-arm64.dmg", version: "0.3.0", installedAt: 1 });
    await saveMacInstaller(streamOf(fakeDmg()), "custom-0.2.9.dmg");
    expect(macInstaller()).toMatchObject({ name: "custom-0.2.9.dmg", source: "upload", version: "0.2.9" });
    expect(autoMacInstaller()?.version).toBe("0.3.0");
    removeMacInstaller();
    expect(macInstaller()).toMatchObject({ source: "auto", version: "0.3.0" });
  });

  it("cleans up a sidecar's name", () => {
    dropAuto(fakeDmg(), { name: "../../etc/passwd", installedAt: 1 });
    expect(autoMacInstaller()?.name).toBe("KestraVault-Pages-arm64.dmg");
  });
});
