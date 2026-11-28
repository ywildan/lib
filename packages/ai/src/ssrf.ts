import dns from 'node:dns/promises';
import net from 'node:net';

export class SsrfBlockedError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function parseIpv4Octets(ip: string): number[] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => Number.parseInt(p, 10));
  if (nums.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return null;
  return nums;
}

function parseIpv6Words(ip: string): number[] | null {
  if (!net.isIPv6(ip)) return null;
  let expanded = ip.toLowerCase();

  // Convert an embedded dotted IPv4 tail into its two hexadecimal words.
  if (expanded.includes('.')) {
    const colon = expanded.lastIndexOf(':');
    const octets = parseIpv4Octets(expanded.slice(colon + 1));
    if (!octets) return null;
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    expanded = `${expanded.slice(0, colon + 1)}${high}:${low}`;
  }

  const halves = expanded.split('::');
  if (halves.length > 2) return null;
  const parseHalf = (half: string) =>
    half
      ? half.split(':').map((word) => Number.parseInt(word || '0', 16))
      : [];
  const left = parseHalf(halves[0]);
  const right = halves.length === 2 ? parseHalf(halves[1]) : [];
  const zeros = 8 - left.length - right.length;
  if (zeros < (halves.length === 2 ? 1 : 0)) return null;
  const words = [...left, ...new Array(zeros).fill(0), ...right];
  return words.length === 8 && words.every((word) => word >= 0 && word <= 0xffff)
    ? words
    : null;
}

function ipv4FromLastWords(words: number[]): string {
  return [
    words[6] >>> 8,
    words[6] & 0xff,
    words[7] >>> 8,
    words[7] & 0xff,
  ].join('.');
}

export function classifyIpAddress(ip: string): {
  isCloudMetadata: boolean;
  isPrivateOrLoopback: boolean;
} {
  const normalized = ip.trim().toLowerCase();

  if (net.isIPv4(normalized)) {
    const o = parseIpv4Octets(normalized)!;
    const [a, b, c, d] = o;

    // Cloud metadata and link-local ranges are ALWAYS blocked, regardless of
    // ALLOW_PRIVATE_AI_URLS (FR-AI-06).
    if (
      (a === 169 && b === 254) ||
      (a === 100 && b === 100 && c === 100 && d === 200)
    ) {
      return { isCloudMetadata: true, isPrivateOrLoopback: true };
    }

    const isPrivate =
      a === 0 || // 0.0.0.0/8
      a === 127 || // 127.0.0.0/8 loopback
      a === 10 || // 10.0.0.0/8 RFC1918
      (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12 RFC1918
      (a === 192 && b === 168) || // 192.168.0.0/16 RFC1918
      (a === 100 && b >= 64 && b <= 127); // 100.64.0.0/10 CGNAT

    return { isCloudMetadata: false, isPrivateOrLoopback: isPrivate };
  }

  const words = parseIpv6Words(normalized);
  if (!words) return { isCloudMetadata: false, isPrivateOrLoopback: false };
  const allZero = words.every((word) => word === 0);
  const mappedIpv4 =
    words.slice(0, 5).every((word) => word === 0) && words[5] === 0xffff;
  if (mappedIpv4) return classifyIpAddress(ipv4FromLastWords(words));

  // IPv4-compatible IPv6 addresses are deprecated but some stacks still route them.
  const ipv4Compatible =
    words.slice(0, 6).every((word) => word === 0) &&
    !allZero &&
    !(words[6] === 0 && words[7] === 1);
  if (ipv4Compatible) {
    return classifyIpAddress(ipv4FromLastWords(words));
  }

  const awsMetadataIpv6 =
    words[0] === 0xfd00 &&
    words[1] === 0x0ec2 &&
    words.slice(2, 7).every((word) => word === 0) &&
    words[7] === 0x0254;
  if (awsMetadataIpv6) {
    return { isCloudMetadata: true, isPrivateOrLoopback: true };
  }

  const uniqueLocal = (words[0] & 0xfe00) === 0xfc00; // fc00::/7
  const linkLocal = (words[0] & 0xffc0) === 0xfe80; // fe80::/10
  const siteLocal = (words[0] & 0xffc0) === 0xfec0; // fec0::/10 (deprecated)
  const multicast = (words[0] & 0xff00) === 0xff00; // ff00::/8
  const nat64WellKnown =
    words[0] === 0x0064 &&
    words[1] === 0xff9b &&
    words.slice(2, 6).every((word) => word === 0);
  if (nat64WellKnown) return classifyIpAddress(ipv4FromLastWords(words));

  // Block local-use NAT64 and obsolete IPv4 transition ranges unconditionally.
  const nat64LocalUse = words[0] === 0x0064 && words[1] === 0xff9b && words[2] === 1;
  const sixToFour = words[0] === 0x2002;
  const teredo = words[0] === 0x2001 && words[1] === 0;
  if (linkLocal || siteLocal || multicast || nat64LocalUse || sixToFour || teredo) {
    return { isCloudMetadata: true, isPrivateOrLoopback: true };
  }
  if (allZero || (words[0] === 0 && words.slice(1, 7).every((word) => word === 0) && words[7] === 1) || uniqueLocal) {
    return { isCloudMetadata: false, isPrivateOrLoopback: true };
  }

  return { isCloudMetadata: false, isPrivateOrLoopback: false };
}

/**
 * Validates an AI provider URL against SSRF rules (FR-AI-06).
 * - Cloud metadata IPs (169.254.169.254, link-local) are ALWAYS blocked.
 * - Loopback & private IPs are blocked unless allowPrivateUrls === true.
 */
export async function assertSafeAiUrl(
  targetUrl: string,
  options: { allowPrivateUrls: boolean; lookupFn?: typeof dns.lookup }
): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    throw new SsrfBlockedError('INVALID_URL', 'Invalid AI provider URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SsrfBlockedError(
      'INVALID_PROTOCOL',
      'AI provider URL must use http:// or https://'
    );
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();

  // Direct IP literal check
  if (net.isIP(hostname)) {
    const cls = classifyIpAddress(hostname);
    if (cls.isCloudMetadata) {
      throw new SsrfBlockedError(
        'SSRF_METADATA_BLOCKED',
        'Cloud metadata and link-local addresses are strictly forbidden.'
      );
    }
    if (cls.isPrivateOrLoopback && !options.allowPrivateUrls) {
      throw new SsrfBlockedError(
        'SSRF_PRIVATE_BLOCKED',
        'Private and loopback AI URLs are blocked by server policy. Set ALLOW_PRIVATE_AI_URLS=true in server environment to enable trusted local AI endpoints.'
      );
    }
    return;
  }

  if (
    (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) &&
    !options.allowPrivateUrls
  ) {
    throw new SsrfBlockedError(
      'SSRF_PRIVATE_BLOCKED',
      'Localhost AI URLs are blocked by server policy. Set ALLOW_PRIVATE_AI_URLS=true on the server to connect to trusted local model endpoints.'
    );
  }

  const lookup = options.lookupFn ?? dns.lookup;
  let records: Array<{ address: string }>;
  try {
    records = await lookup(hostname, { all: true });
  } catch {
    throw new SsrfBlockedError(
      'DNS_RESOLUTION_FAILED',
      `Could not resolve hostname "${hostname}". Check the Base URL.`
    );
  }

  for (const rec of records) {
    const cls = classifyIpAddress(rec.address);
    if (cls.isCloudMetadata) {
      throw new SsrfBlockedError(
        'SSRF_METADATA_BLOCKED',
        'Resolved address points to a blocked cloud metadata / link-local range.'
      );
    }
    if (cls.isPrivateOrLoopback && !options.allowPrivateUrls) {
      throw new SsrfBlockedError(
        'SSRF_PRIVATE_BLOCKED',
        `Hostname "${hostname}" resolves to a private/loopback IP (${rec.address}). Set ALLOW_PRIVATE_AI_URLS=true on the server if this is a trusted local model server.`
      );
    }
  }
}
