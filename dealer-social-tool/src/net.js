// Guard for server-side fetches of customer-supplied URLs (inventory feeds, photo links, the dealer's website):
// only public hosts. The address is checked twice: before the request (also catches IP literals) and again on the
// address the connection actually uses, so a DNS answer that changes between the two (DNS rebinding) can't reach
// an internal service.
import dns from 'node:dns';
import net from 'node:net';
import { Agent } from 'undici';

function privateIpv4(ip) {
  const [a, b, c] = ip.split('.').map(Number);
  return (
    a === 0 || // "this" network
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) || // IETF protocol assignments, documentation
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224 // multicast, reserved, broadcast
  );
}

/** IPv6 address → 16 bytes (handles "::", embedded IPv4 and zone ids). */
function ipv6Bytes(ip) {
  let s = ip.split('%')[0];
  const v4 = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    const [a, b, c, d] = v4[1].split('.').map(Number);
    s = `${s.slice(0, -v4[1].length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = s.includes('::') ? s.split('::') : [s, null];
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = tail === null ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
  return groups.flatMap((g) => {
    const n = parseInt(g || '0', 16);
    return [n >> 8, n & 0xff];
  });
}

const v4From = (bytes, at) => bytes.slice(at, at + 4).join('.');

export function isPrivateIp(ip) {
  if (net.isIPv4(ip)) return privateIpv4(ip);
  if (!net.isIPv6(ip)) return true; // not an IP we understand: refuse
  const b = ipv6Bytes(ip);
  const zero = (from, to) => b.slice(from, to).every((x) => x === 0);
  if (zero(0, 10) && b[10] === 0xff && b[11] === 0xff) return privateIpv4(v4From(b, 12)); // ::ffff:a.b.c.d (IPv4-mapped)
  if (zero(0, 12)) return true; // ::, ::1 and the old IPv4-compatible ::a.b.c.d
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) return true; // 64:ff9b::/32 NAT64 (reaches IPv4)
  if (b[0] === 0x20 && b[1] === 0x02) return privateIpv4(v4From(b, 2)); // 2002::/16 6to4 carries an IPv4 address
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x00) return true; // 2001::/32 Teredo
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return true; // 2001:db8::/32 documentation
  if (b[0] === 0x01 && b[1] === 0x00 && zero(2, 8)) return true; // 100::/64 discard
  if ((b[0] & 0xfe) === 0xfc) return true; // fc00::/7 unique local
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return true; // fe80::/10 link-local
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0xc0) return true; // fec0::/10 site-local (deprecated)
  if (b[0] === 0xff) return true; // multicast
  return false;
}

export async function assertPublicUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Invalid URL');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only http(s) URLs are allowed');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = net.isIP(host) ? [{ address: host }] : await dns.promises.lookup(host, { all: true });
  if (!addresses.length || addresses.some((a) => isPrivateIp(a.address))) throw new Error('That URL points to a private network address');
  return url;
}

// Connection-time check: the address the socket really connects to must be public too.
function publicLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    if (!addresses.length || addresses.some((a) => isPrivateIp(a.address))) {
      return callback(Object.assign(new Error('That URL points to a private network address'), { code: 'EPRIVATE' }));
    }
    if (options?.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
}

let agent;
export const publicAgent = () => (agent ||= new Agent({ connect: { lookup: publicLookup } }));

/**
 * fetch() for addresses that came from a customer: public hosts only (checked before and at connect time),
 * redirects followed by hand and each hop re-checked. Returns { res, url } for the final response.
 */
export async function fetchPublicUrl(raw, { headers = {}, timeoutMs = 30_000, maxRedirects = 3, headersFor } = {}) {
  let current = new URL(raw);
  for (let hop = 0; hop <= maxRedirects; hop++) {
    await assertPublicUrl(current.href);
    const res = await fetch(current, {
      redirect: 'manual',
      headers: headersFor ? headersFor(current) : headers,
      signal: AbortSignal.timeout(timeoutMs),
      dispatcher: publicAgent(),
    });
    if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.get('location')) {
      current = new URL(res.headers.get('location'), current);
      continue;
    }
    return { res, url: current };
  }
  throw new Error('That address redirects too many times');
}

/** Read a response body, but never more than maxBytes (whatever the server claims about its size). */
export async function readLimited(res, maxBytes, message = 'The response is too large') {
  if (Number(res.headers.get('content-length') || 0) > maxBytes) throw Object.assign(new Error(message), { status: 413 });
  if (!res.body) return Buffer.alloc(0);
  const chunks = [];
  let size = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      throw Object.assign(new Error(message), { status: 413 });
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c)));
}
