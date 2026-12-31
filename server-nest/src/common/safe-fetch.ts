import * as dns from 'dns/promises';
import * as http from 'http';
import * as https from 'https';
import * as net from 'net';
import { BadRequestException } from '@nestjs/common';

const BLOCKED_HOSTNAMES = new Set(['localhost', 'localhost.localdomain', 'metadata.google.internal']);
const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal'];
const ALLOWED_PORTS = new Set(['', '80', '443']);
const BLOCKED_CONTENT_TYPE_PREFIXES = [
  'text/',
  'application/json',
  'application/javascript',
  'application/xml',
  'application/xhtml',
  'image/svg',
];

function stripBrackets(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0) return true; // 0.0.0.0/8 ("this network")
  if (a === 10) return true; // 10.0.0.0/8 private
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false;
}

function expandIpv6(ip: string): number[] | null {
  const lower = ip.toLowerCase();
  if (lower.includes('%')) return null; // Reject zone IDs

  let working = lower;
  const lastColon = working.lastIndexOf(':');
  if (lastColon !== -1 && working.slice(lastColon + 1).includes('.')) {
    const v4 = working.slice(lastColon + 1);
    const octets = v4.split('.').map(Number);
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return null;
    }
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    working = `${working.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const sides = working.split('::');
  if (sides.length > 2) return null;
  const left = sides[0] ? sides[0].split(':') : [];
  const right = sides.length === 2 && sides[1] ? sides[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if ((sides.length === 2 && missing < 0) || (sides.length === 1 && missing !== 0)) {
    return null;
  }
  const full = sides.length === 2 ? [...left, ...Array(missing).fill('0'), ...right] : left;
  if (full.length !== 8) return null;
  const hextets = full.map((h) => parseInt(h, 16));
  if (hextets.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  return hextets;
}

function isBlockedIpv6(ip: string): boolean {
  const h = expandIpv6(ip);
  if (!h) return true;

  const isZeroPrefix6 = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0;
  // Unspecified (::), loopback (::1), and legacy IPv4-compatible (::/96)
  if (isZeroPrefix6) return true;
  // IPv4-mapped IPv6 (::ffff:a.b.c.d)
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff) {
    const v4 = `${(h[6] >> 8) & 0xff}.${h[6] & 0xff}.${(h[7] >> 8) & 0xff}.${h[7] & 0xff}`;
    return isBlockedIpv4(v4);
  }
  if ((h[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((h[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((h[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (h[0] === 0x2001 && h[1] === 0x0db8) return true; // 2001:db8::/32 documentation
  if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) return true; // NAT64
  if (h[0] === 0x2002) return true; // 6to4
  return false;
}

export function isBlockedIp(rawIp: string): boolean {
  const ip = stripBrackets(rawIp.trim());
  const family = net.isIP(ip);
  if (family === 4) return isBlockedIpv4(ip);
  if (family === 6) return isBlockedIpv6(ip);
  return true; // Fail closed on unparseable IP strings
}

export function parseAndValidateRemoteUrl(rawUrl: string): URL {
  if (!rawUrl || typeof rawUrl !== 'string') {
    throw new BadRequestException('Image URL is required');
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new BadRequestException('Invalid image URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new BadRequestException('Only http:// and https:// image URLs are allowed');
  }
  if (parsed.username || parsed.password) {
    throw new BadRequestException('URLs with embedded credentials are not allowed');
  }
  if (!ALLOWED_PORTS.has(parsed.port)) {
    throw new BadRequestException('Only standard ports (80/443) are allowed for remote image fetch');
  }
  const host = stripBrackets(parsed.hostname.toLowerCase());
  if (!host || BLOCKED_HOSTNAMES.has(host) || BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) {
    throw new BadRequestException('Remote URL host is restricted for SSRF safety');
  }
  if (net.isIP(host) && isBlockedIp(host)) {
    throw new BadRequestException('Remote URL IP address is restricted for SSRF safety');
  }
  return parsed;
}

interface ResolvedTarget {
  address: string;
  family: 4 | 6;
}

async function resolveSafeTarget(hostname: string): Promise<ResolvedTarget> {
  const cleanHost = stripBrackets(hostname);
  const literalFamily = net.isIP(cleanHost);
  if (literalFamily === 4 || literalFamily === 6) {
    if (isBlockedIp(cleanHost)) {
      throw new BadRequestException('Remote URL IP address is restricted for SSRF safety');
    }
    return { address: cleanHost, family: literalFamily };
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await dns.lookup(cleanHost, { all: true, verbatim: true });
  } catch {
    throw new BadRequestException('Could not resolve remote image host');
  }
  if (!records.length) {
    throw new BadRequestException('Could not resolve remote image host');
  }
  for (const r of records) {
    if (isBlockedIp(r.address)) {
      throw new BadRequestException('Remote URL resolved to a restricted IP address');
    }
  }
  const chosen = records[0];
  return { address: chosen.address, family: chosen.family === 6 ? 6 : 4 };
}

export interface SafeFetchOptions {
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
}

function requestSingleHop(
  url: URL,
  target: ResolvedTarget,
  maxBytes: number,
  timeoutMs: number,
): Promise<{ statusCode: number; location?: string; contentType: string; body?: Buffer }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err: Error | null, value?: { statusCode: number; location?: string; contentType: string; body?: Buffer }) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(value!);
    };

    const transport = url.protocol === 'https:' ? https : http;
    const cleanHost = stripBrackets(url.hostname);
    const req = transport.request(
      {
        protocol: url.protocol,
        hostname: cleanHost,
        port: url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        servername: net.isIP(cleanHost) ? undefined : cleanHost,
        agent: false,
        lookup: (_host, opts, cb) => {
          if (opts && typeof opts === 'object' && opts.all) {
            cb(null, [{ address: target.address, family: target.family }]);
          } else {
            cb(null, target.address, target.family);
          }
        },
        headers: {
          'User-Agent': 'ComiRead/1.0',
          Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif,image/*;q=0.8',
        },
      },
      (res) => {
        const statusCode = res.statusCode ?? 0;
        const contentType = String(res.headers['content-type'] ?? '').toLowerCase();
        const location = typeof res.headers.location === 'string' ? res.headers.location : undefined;

        if (statusCode >= 300 && statusCode < 400 && location) {
          res.resume();
          finish(null, { statusCode, location, contentType });
          return;
        }

        if (statusCode !== 200) {
          res.resume();
          finish(new BadRequestException(`Remote server returned HTTP ${statusCode}`));
          return;
        }

        if (contentType && BLOCKED_CONTENT_TYPE_PREFIXES.some((prefix) => contentType.startsWith(prefix))) {
          res.destroy();
          finish(new BadRequestException('Remote URL did not return a supported image content type'));
          return;
        }

        const contentLength = Number(res.headers['content-length']);
        if (Number.isFinite(contentLength) && contentLength > maxBytes) {
          res.destroy();
          finish(new BadRequestException('Remote image exceeds 10 MB limit'));
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxBytes) {
            res.destroy();
            req.destroy();
            finish(new BadRequestException('Remote image exceeds 10 MB limit'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => finish(null, { statusCode, contentType, body: Buffer.concat(chunks) }));
        res.on('error', () => finish(new BadRequestException('Failed while reading remote image')));
      },
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy();
      finish(new BadRequestException('Timed out while downloading remote image'));
    });
    req.on('error', () => finish(new BadRequestException('Failed to connect to remote image host')));
    req.end();
  });
}

export async function fetchRemoteImageSafe(rawUrl: string, options: SafeFetchOptions = {}): Promise<Buffer> {
  const maxBytes = options.maxBytes ?? 10 * 1024 * 1024;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const maxRedirects = options.maxRedirects ?? 3;

  let currentUrl = rawUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const parsed = parseAndValidateRemoteUrl(currentUrl);
    const target = await resolveSafeTarget(parsed.hostname);
    const res = await requestSingleHop(parsed, target, maxBytes, timeoutMs);

    if (res.statusCode >= 300 && res.statusCode < 400 && res.location) {
      if (hop === maxRedirects) {
        throw new BadRequestException('Too many redirects while fetching remote image');
      }
      try {
        currentUrl = new URL(res.location, parsed).toString();
      } catch {
        throw new BadRequestException('Invalid redirect location');
      }
      continue;
    }

    if (!res.body || res.body.length === 0) {
      throw new BadRequestException('Remote image response was empty');
    }
    return res.body;
  }

  throw new BadRequestException('Too many redirects while fetching remote image');
}
