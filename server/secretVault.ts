import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface SecretCipher {
  mode: string;
  encrypt: (plaintext: string) => string;
  decrypt: (payload: string) => string;
}

let registeredCipher: SecretCipher | null = null;

/**
 * Registers an OS-native cipher (e.g. Electron safeStorage / Windows DPAPI).
 */
export function registerSecretCipher(cipher: SecretCipher): void {
  registeredCipher = cipher;
}

function deriveLocalFallbackKey(dataDir: string): Buffer {
  const keyFile = path.join(dataDir, '.jerry-vault.key');
  if (fs.existsSync(keyFile)) {
    try {
      const hex = fs.readFileSync(keyFile, 'utf-8').trim();
      if (hex.length === 64) return Buffer.from(hex, 'hex');
    } catch {
      // regenerate below
    }
  }
  const secret = crypto.randomBytes(32);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(keyFile, secret.toString('hex'), { encoding: 'utf-8', mode: 0o600 });
  return secret;
}

function encryptAesGcm(plaintext: string, key: Buffer): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64');
}

function decryptAesGcm(payload: string, key: Buffer): string {
  const buf = Buffer.from(payload, 'base64');
  if (buf.length < 28) return '';
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const enc = buf.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

export function encryptSecretPayload(
  plaintext: string,
  dataDir: string,
): { mode: string; payload: string } {
  if (registeredCipher) {
    return {
      mode: registeredCipher.mode,
      payload: registeredCipher.encrypt(plaintext),
    };
  }
  const key = deriveLocalFallbackKey(dataDir);
  return {
    mode: `aes-gcm:${os.hostname()}`,
    payload: encryptAesGcm(plaintext, key),
  };
}

export function decryptSecretPayload(
  mode: string,
  payload: string,
  dataDir: string,
): string {
  try {
    if (!payload) return '';
    if (registeredCipher && mode === registeredCipher.mode) {
      return registeredCipher.decrypt(payload);
    }
    if (mode.startsWith('aes-gcm')) {
      const key = deriveLocalFallbackKey(dataDir);
      return decryptAesGcm(payload, key);
    }
    // Cross-mode fallback attempt if cipher registered
    if (registeredCipher) {
      return registeredCipher.decrypt(payload);
    }
    return '';
  } catch {
    return '';
  }
}
