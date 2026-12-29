import * as crypto from 'crypto';

/**
 * ASP.NET Core Identity PasswordHasher v2/v3 compatible implementation.
 * Allows both secure hashing for new Comi Read accounts and seamless verification
 * of migrated Kavita SQLite AspNetUsers PasswordHash values.
 *
 * Format v3 (0x01):
 *   [0]      = 0x01
 *   [1..4]   = PRF uint32BE (0=HMACSHA1, 1=HMACSHA256, 2=HMACSHA512)
 *   [5..8]   = iterationCount uint32BE
 *   [9..12]  = saltLength uint32BE
 *   [13..]   = salt || subkey (32 bytes)
 *
 * Format v2 (0x00):
 *   [0]      = 0x00
 *   [1..16]  = 16-byte salt
 *   [17..48] = 32-byte subkey (HMAC-SHA1, 1000 iterations)
 */
const DEFAULT_V3_ITERATIONS = 100_000;
const SALT_SIZE = 16;
const SUBKEY_SIZE = 32;
const PRF_HMAC_SHA1 = 0;
const PRF_HMAC_SHA256 = 1;
const PRF_HMAC_SHA512 = 2;

function prfToDigest(prf: number): string | null {
  switch (prf) {
    case PRF_HMAC_SHA1:
      return 'sha1';
    case PRF_HMAC_SHA256:
      return 'sha256';
    case PRF_HMAC_SHA512:
      return 'sha512';
    default:
      return null;
  }
}

function pbkdf2Async(
  password: string,
  salt: Buffer,
  iterations: number,
  keylen: number,
  digest: string,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.pbkdf2(password, salt, iterations, keylen, digest, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(SALT_SIZE);
  const subkey = await pbkdf2Async(password, salt, DEFAULT_V3_ITERATIONS, SUBKEY_SIZE, 'sha512');

  const output = Buffer.alloc(13 + salt.length + subkey.length);
  output[0] = 0x01;
  output.writeUInt32BE(PRF_HMAC_SHA512, 1);
  output.writeUInt32BE(DEFAULT_V3_ITERATIONS, 5);
  output.writeUInt32BE(salt.length, 9);
  salt.copy(output, 13);
  subkey.copy(output, 13 + salt.length);
  return output.toString('base64');
}

export async function verifyPassword(
  storedHash: string | null | undefined,
  providedPassword: string,
): Promise<{ valid: boolean; needsRehash: boolean }> {
  if (!storedHash || !providedPassword) {
    return { valid: false, needsRehash: false };
  }

  let decoded: Buffer;
  try {
    decoded = Buffer.from(storedHash, 'base64');
  } catch {
    return { valid: false, needsRehash: false };
  }

  if (decoded.length < 13) {
    return { valid: false, needsRehash: false };
  }

  const marker = decoded[0];
  if (marker === 0x00) {
    // ASP.NET Identity v2 (SHA1, 1000 iterations, 16-byte salt, 32-byte subkey)
    if (decoded.length !== 49) return { valid: false, needsRehash: false };
    const salt = decoded.subarray(1, 17);
    const expected = decoded.subarray(17, 49);
    const actual = await pbkdf2Async(providedPassword, salt, 1000, 32, 'sha1');
    const valid = crypto.timingSafeEqual(expected, actual);
    return { valid, needsRehash: valid };
  }

  if (marker === 0x01) {
    const prf = decoded.readUInt32BE(1);
    const iterations = decoded.readUInt32BE(5);
    const saltLength = decoded.readUInt32BE(9);
    const digest = prfToDigest(prf);
    if (!digest || saltLength < 16 || iterations < 1 || iterations > 5_000_000) {
      return { valid: false, needsRehash: false };
    }
    if (decoded.length < 13 + saltLength + 16) {
      return { valid: false, needsRehash: false };
    }
    const salt = decoded.subarray(13, 13 + saltLength);
    const expected = decoded.subarray(13 + saltLength);
    const actual = await pbkdf2Async(providedPassword, salt, iterations, expected.length, digest);
    const valid =
      expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
    const needsRehash = valid && (prf !== PRF_HMAC_SHA512 || iterations < DEFAULT_V3_ITERATIONS);
    return { valid, needsRehash };
  }

  return { valid: false, needsRehash: false };
}

export function generateSecureToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('hex');
}

export function generateAuthKey(length = 32): string {
  return crypto.randomBytes(Math.ceil(length / 2)).toString('hex').slice(0, length);
}

export function isValidAuthKeyFormat(key: string | null | undefined): boolean {
  if (!key) return false;
  const trimmed = key.trim();
  return trimmed.length >= 8 && trimmed.length <= 128 && /^[A-Za-z0-9\-_=]+$/.test(trimmed);
}

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function md5Hex(input: string | Buffer): string {
  return crypto.createHash('md5').update(input).digest('hex');
}
