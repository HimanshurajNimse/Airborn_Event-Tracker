import { describe, expect, it } from 'vitest';
import { hmacSha256Hex, sha256Hex, verifyIngestHmac, verifyRs256JwtSignature } from '../src/lib/crypto';

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function strToBase64Url(str: string): string {
  return bytesToBase64Url(new TextEncoder().encode(str));
}

describe('PRD Phase 1 — 10 ms Worker CPU Budget Benchmark', () => {
  it('verifies RS256 OAuth ID tokens and HMAC-SHA256 ingest signatures well below 10 ms per invocation', async () => {
    // Generate realistic 2048-bit RSA keypair representing Google OIDC JWK
    const keyPair = await crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify'],
    );

    const publicJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
    const headerB64 = strToBase64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'google-key-1' }));
    const payloadB64 = strToBase64Url(
      JSON.stringify({
        iss: 'https://accounts.google.com',
        sub: '109876543210',
        email: 'admin@airborn.local',
        email_verified: true,
        exp: Math.floor(Date.now() / 1000) + 3600,
      }),
    );

    const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
    const sigBuffer = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keyPair.privateKey, signingInput);
    const sampleJwt = `${headerB64}.${payloadB64}.${bytesToBase64Url(new Uint8Array(sigBuffer))}`;

    // Warm-up JIT
    await verifyRs256JwtSignature(sampleJwt, publicJwk);

    const iterations = 40;
    const t0 = performance.now();
    for (let i = 0; i < iterations; i++) {
      const res = await verifyRs256JwtSignature(sampleJwt, publicJwk);
      expect(res.valid).toBe(true);
      await sha256Hex(`session_token_${i}`);
    }
    const avgOauthCpuMs = (performance.now() - t0) / iterations;

    // Benchmark HMAC-SHA256 ingest batch verification
    const secret = 'bench-secret-0123456789abcdef0123456789abcdef';
    const rawBatch = JSON.stringify({ idempotency_key: 'idem_bench_001', events: new Array(15).fill({ title: 'Run' }) });
    const nowSec = Math.floor(Date.now() / 1000);
    const digest = await hmacSha256Hex(secret, `${nowSec}.${rawBatch}`);

    const t1 = performance.now();
    for (let i = 0; i < iterations; i++) {
      const check = await verifyIngestHmac({
        secret,
        timestampHeader: String(nowSec),
        signatureHeader: `sha256=${digest}`,
        rawBody: rawBatch,
        nowEpochSec: nowSec,
      });
      expect(check.valid).toBe(true);
    }
    const avgHmacCpuMs = (performance.now() - t1) / iterations;

    // Must remain comfortably inside Cloudflare Workers Free 10 ms CPU cap
    expect(avgOauthCpuMs).toBeLessThan(8);
    expect(avgHmacCpuMs).toBeLessThan(4);
  });
});
