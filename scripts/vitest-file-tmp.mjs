import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

const baseTmp = process.env.VITEST_RUN_TMPDIR || tmpdir();
const originalTmpDir = process.env.TMPDIR;
const fileTmp = mkdtempSync(join(baseTmp, "file-"));
process.env.TMPDIR = fileTmp;

// Node 25 exposes a stub globalThis.localStorage without --localstorage-file
// whose methods (getItem/setItem/clear) are undefined. Provide a clean
// spec-compliant in-memory Storage shim in DOM environments when broken.
function installStorageFallbackIfNeeded() {
  if (typeof globalThis.window === "undefined") return;
  let current;
  try {
    current = globalThis.localStorage;
  } catch {
    current = undefined;
  }
  if (current && typeof current.clear === "function" && typeof current.getItem === "function") {
    return;
  }
  const store = new Map();
  const memoryStorage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key) {
      return store.has(String(key)) ? (store.get(String(key)) ?? null) : null;
    },
    key(index) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key) {
      store.delete(String(key));
    },
    setItem(key, value) {
      store.set(String(key), String(value));
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: memoryStorage,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis.window, "localStorage", {
    value: memoryStorage,
    configurable: true,
    writable: true,
  });
}

installStorageFallbackIfNeeded();

afterAll(() => {
  if (originalTmpDir === undefined) {
    delete process.env.TMPDIR;
  } else {
    process.env.TMPDIR = originalTmpDir;
  }
  try {
    rmSync(fileTmp, { recursive: true, force: true });
  } catch {
    // best-effort cleanup
  }
});
