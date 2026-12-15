import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { CredentialVault } from "../src/vault.mjs";

test("шифрует ключи и восстанавливает их только через хранилище", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "marketops-vault-test-"));
  try {
    const vault = new CredentialVault(directory);
    await vault.init();
    await vault.set("account-1", { token: "secret-test-token" });
    const raw = await readFile(path.join(directory, "credentials.enc"), "utf8");
    assert.equal(raw.includes("secret-test-token"), false);
    assert.deepEqual(vault.get("account-1"), { token: "secret-test-token" });
    await vault.delete("account-1");
    assert.equal(vault.get("account-1"), null);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
