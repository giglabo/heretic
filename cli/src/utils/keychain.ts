/**
 * macOS login Keychain access for secrets, through /usr/bin/security.
 *
 * Every call passes the service name as an argument, never through a shell.
 */

import { execFileSync } from "node:child_process";

/** The account heretic files its Keychain items under. */
export const KEYCHAIN_ACCOUNT = "heretic";

/** The Keychain service for an agent's or tool's token: `heretic-<name>`. */
export function keychainService(name: string): string {
  return `heretic-${name}`;
}

export function isKeychainAvailable(): boolean {
  return process.platform === "darwin";
}

/**
 * Read a generic password (`security find-generic-password -s <service> -w`).
 * @throws Error naming the service when it is missing or unreadable
 */
export function readKeychainSecret(service: string): string {
  if (!isKeychainAvailable()) {
    throw new Error(
      `Keychain item "${service}": the Keychain is macOS only; use a script elsewhere`
    );
  }
  try {
    const output = execFileSync("security", ["find-generic-password", "-s", service, "-w"], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30000,
    });
    return output.replace(/\r?\n$/, "");
  } catch (error) {
    const err = error as { stderr?: Buffer | string };
    const reason = err.stderr?.toString().trim() || "it could not be read";
    throw new Error(`Keychain item "${service}": ${reason}`);
  }
}

/**
 * Store (or replace, `-U`) a generic password. The value is an argument of
 * `security` for the moment it runs: `security` reads a password from stdin
 * only interactively.
 *
 * @returns false when the Keychain is unavailable or refused the item
 */
export function storeKeychainSecret(service: string, value: string): boolean {
  if (!isKeychainAvailable()) return false;
  try {
    execFileSync(
      "security",
      ["add-generic-password", "-U", "-s", service, "-a", KEYCHAIN_ACCOUNT, "-w", value],
      { stdio: ["ignore", "ignore", "pipe"], timeout: 30000 }
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Remove a generic password heretic stored. Missing is fine.
 * @returns whether an item was removed
 */
export function deleteKeychainSecret(service: string): boolean {
  if (!isKeychainAvailable()) return false;
  try {
    execFileSync("security", ["delete-generic-password", "-s", service, "-a", KEYCHAIN_ACCOUNT], {
      stdio: ["ignore", "ignore", "ignore"],
      timeout: 30000,
    });
    return true;
  } catch {
    return false;
  }
}
