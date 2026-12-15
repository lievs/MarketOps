import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export class CredentialVault {
  constructor(directory) {
    this.directory = directory;
    this.keyPath = path.join(directory, ".vault.key");
    this.dataPath = path.join(directory, "credentials.enc");
    this.key = null;
    this.items = {};
  }

  async init() {
    await mkdir(this.directory, { recursive: true });
    try {
      this.key = Buffer.from(await readFile(this.keyPath, "utf8"), "base64");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      this.key = randomBytes(32);
      await writeFile(this.keyPath, this.key.toString("base64"), { encoding: "utf8", mode: 0o600 });
      try { await chmod(this.keyPath, 0o600); } catch { /* Windows ACLs are managed by the OS. */ }
    }
    try {
      this.items = JSON.parse(await readFile(this.dataPath, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      this.items = {};
    }
  }

  async set(id, credentials) {
    this.items[id] = this.encrypt(credentials);
    await this.save();
  }

  get(id) {
    const payload = this.items[id];
    return payload ? this.decrypt(payload) : null;
  }

  async delete(id) {
    delete this.items[id];
    await this.save();
  }

  encrypt(value) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    return { iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: ciphertext.toString("base64") };
  }

  decrypt(payload) {
    const decipher = createDecipheriv("aes-256-gcm", this.key, Buffer.from(payload.iv, "base64"));
    decipher.setAuthTag(Buffer.from(payload.tag, "base64"));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(payload.data, "base64")), decipher.final()]).toString("utf8"));
  }

  async save() {
    const tempPath = `${this.dataPath}.tmp`;
    await writeFile(tempPath, JSON.stringify(this.items), { encoding: "utf8", mode: 0o600 });
    await rename(tempPath, this.dataPath);
  }
}
