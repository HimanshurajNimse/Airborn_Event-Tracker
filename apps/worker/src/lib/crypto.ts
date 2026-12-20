const encoder = new TextEncoder();

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

export function generateSecureToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export function generateId(prefix: string): string {
  return `${prefix}_${generateSecureToken(10)}`;
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(input));
  return bytesToHex(new Uint8Array(digest));
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return bytesToHex(new Uint8Array(signature));
}

/**
 * Constant-time string comparison to prevent timing side-channels.
 */
export function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) {
    mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return mismatch === 0;
}

export interface HmacVerificationResult {
  valid: boolean;
  reason?: string;
}

/**
 * Verifies POST /api/v1/ingest HMAC-SHA256 signature + replay window.
 * Canonical signing payload: `${timestamp}.${rawBody}`
 */
export async function verifyIngestHmac(params: {
  secret: string;
  timestampHeader: string | undefined | null;
  signatureHeader: string | undefined | null;
  rawBody: string;
  nowEpochSec?: number;
  maxSkewSec?: number;
}): Promise<HmacVerificationResult> {
  const {
    secret,
    timestampHeader,
    signatureHeader,
    rawBody,
    nowEpochSec = Math.floor(Date.now() / 1000),
    maxSkewSec = 300,
  } = params;

  if (!secret || secret.length < 16) {
    return { valid: false, reason: 'Server HMAC secret not configured' };
  }
  if (!timestampHeader || !signatureHeader) {
    return { valid: false, reason: 'Missing X-Airborn-Timestamp or X-Airborn-Signature header' };
  }
  const ts = Number(timestampHeader);
  if (!Number.isInteger(ts) || Math.abs(nowEpochSec - ts) > maxSkewSec) {
    return { valid: false, reason: 'Timestamp outside allowed 300s replay window' };
  }
  if (!signatureHeader.startsWith('sha256=')) {
    return { valid: false, reason: 'Unsupported signature format (expected sha256=<hex>)' };
  }
  const providedHex = signatureHeader.slice('sha256='.length).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(providedHex)) {
    return { valid: false, reason: 'Malformed signature hex digest' };
  }

  const expectedHex = await hmacSha256Hex(secret, `${ts}.${rawBody}`);
  if (!timingSafeEqualStr(providedHex, expectedHex)) {
    return { valid: false, reason: 'HMAC signature mismatch' };
  }

  return { valid: true };
}

/**
 * Verifies an RS256 OAuth ID token signature (e.g. Google OIDC JWK) via native Web Crypto.
 * Used both in production OIDC verification and in Phase 1 10ms CPU benchmarking.
 */
export async function verifyRs256JwtSignature(
  jwt: string,
  publicJwk: JsonWebKey,
): Promise<{ valid: boolean; payload: Record<string, unknown> | null }> {
  const parts = jwt.split('.');
  if (parts.length !== 3) return { valid: false, payload: null };
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string];

  const key = await crypto.subtle.importKey(
    'jwk',
    publicJwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify'],
  );

  const sigBytes = base64UrlToBytes(sigB64);
  const valid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    sigBytes,
    encoder.encode(`${headerB64}.${payloadB64}`),
  );
  if (!valid) return { valid: false, payload: null };

  const decodedPayload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(payloadB64))) as Record<
    string,
    unknown
  >;
  return { valid: true, payload: decodedPayload };
}

export function base64UrlToBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(b64url.length / 4) * 4, '=');
  const bin = atob(padded);
  const buffer = new ArrayBuffer(bin.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}
