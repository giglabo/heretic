/**
 * Nested bind mountpoint tests
 */

import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
  existsSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { bindSource, ensureNestedMountpoints } from "../src/runners/mountpoints";

describe("bindSource", () => {
  test("strips the target and mode", () => {
    expect(bindSource("/a/b:/workspace")).toBe("/a/b");
    expect(bindSource("/a/b:/workspace:ro")).toBe("/a/b");
    expect(bindSource("C:\\Users\\me\\proj:/workspace:rw")).toBe("C:\\Users\\me\\proj");
  });
});

describe("ensureNestedMountpoints", () => {
  let root: string;
  let project: string;
  let mcpFile: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "heretic-mountpoints-"));
    project = join(root, "project");
    mkdirSync(project);
    mcpFile = join(root, "session", ".mcp.json");
    mkdirSync(join(root, "session"));
    writeFileSync(mcpFile, '{"mcpServers":{}}');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test("creates an empty placeholder for a file bind inside a directory bind", () => {
    const created = ensureNestedMountpoints([
      `${project}:/workspace`,
      `${mcpFile}:/workspace/.mcp.json`,
    ]);
    expect(created).toEqual([join(project, ".mcp.json")]);
    expect(readFileSync(join(project, ".mcp.json"), "utf-8")).toBe("");
  });

  test("leaves an existing file untouched", () => {
    writeFileSync(join(project, ".mcp.json"), "keep");
    const created = ensureNestedMountpoints([
      `${project}:/workspace`,
      `${mcpFile}:/workspace/.mcp.json`,
    ]);
    expect(created).toEqual([]);
    expect(readFileSync(join(project, ".mcp.json"), "utf-8")).toBe("keep");
  });

  test("uses the innermost parent and creates missing directories", () => {
    const inner = join(root, "inner");
    mkdirSync(inner);
    const created = ensureNestedMountpoints([
      `${project}:/workspace:ro`,
      `${inner}:/workspace/sub/`,
      `${mcpFile}:/workspace/sub/deep/x.json:ro`,
    ]);
    expect(created).toEqual([join(project, "sub"), join(inner, "deep", "x.json")]);
    expect(statSync(join(project, "sub")).isDirectory()).toBe(true);
  });

  test("creates an empty directory for a directory bind inside a directory bind", () => {
    const session = join(root, "session");
    const created = ensureNestedMountpoints([
      `${project}:/workspace`,
      `${session}:/workspace/session`,
    ]);
    expect(created).toEqual([join(project, "session")]);
    expect(statSync(join(project, "session")).isDirectory()).toBe(true);
  });

  test("creates a missing parent source, then the mountpoints nested in it", () => {
    // Profile volume `.heretic/temp/home:/home/agent` on its first run
    const home = join(root, "temp", "home");
    const session = join(root, "session");
    const created = ensureNestedMountpoints([
      `${home}:/home/agent`,
      `${session}:/home/agent/.claude`,
      `${mcpFile}:/home/agent/.claude.json`,
    ]);
    expect(created).toEqual([home, join(home, ".claude"), join(home, ".claude.json")]);
    expect(statSync(join(home, ".claude")).isDirectory()).toBe(true);
    expect(readFileSync(join(home, ".claude.json"), "utf-8")).toBe("");
  });

  test("ignores binds that are not nested, named volumes and missing sources", () => {
    const created = ensureNestedMountpoints([
      `${project}:/workspace`,
      `${mcpFile}:/home/agent/.mcp.json`,
      `heretic-cache:/workspace/cache`,
      `${join(root, "missing.json")}:/workspace/missing.json`,
      `${join(root, "lonely")}:/lonely`,
    ]);
    expect(created).toEqual([]);
    expect(existsSync(join(project, "missing.json"))).toBe(false);
    expect(existsSync(join(root, "lonely"))).toBe(false);
  });
});
