/**
 * keychain: secrets. Read-only against the real login Keychain: these tests
 * look up an item that does not exist and never store one.
 */

import { describe, test, expect } from "bun:test";
import { resolveSecrets } from "../src/utils/interpolation";
import { keychainService, readKeychainSecret } from "../src/utils/keychain";

const missing = `heretic-test-missing-${process.pid}-${Date.now()}`;

describe("keychain secrets", () => {
  test("service names are heretic-<name>", () => {
    expect(keychainService("claude")).toBe("heretic-claude");
  });

  test("a missing item fails naming the secret and the service", () => {
    expect(() => resolveSecrets({ CLAUDE_KEY: `keychain:${missing}` })).toThrow(
      new RegExp(`Secret "CLAUDE_KEY": Keychain item "${missing}"`)
    );
  });

  test.if(process.platform !== "darwin")("is macOS only", () => {
    expect(() => readKeychainSecret(missing)).toThrow(/macOS only/);
  });
});
