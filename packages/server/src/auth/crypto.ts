import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";

export function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

export function timingSafeCompare(a: string | null | undefined, b: string | null | undefined): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const digestA = sha256(a);
  const digestB = sha256(b);
  return timingSafeEqual(digestA, digestB);
}

export function randomHex(bytes = 32): string {
  return randomBytes(bytes).toString("hex");
}

export function encryptAesGcm(plaintext: string, key: Buffer): { encrypted: string; iv: string } {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const payload = Buffer.concat([ciphertext, authTag]).toString("base64");
  return {
    encrypted: payload,
    iv: iv.toString("base64"),
  };
}

export function decryptAesGcm(encrypted: string, ivBase64: string, key: Buffer): string {
  const iv = Buffer.from(ivBase64, "base64");
  const raw = Buffer.from(encrypted, "base64");
  if (raw.length < 16) {
    throw new Error("Invalid encrypted payload");
  }
  const ciphertext = raw.subarray(0, raw.length - 16);
  const authTag = raw.subarray(raw.length - 16);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plaintext.toString("utf8");
}
