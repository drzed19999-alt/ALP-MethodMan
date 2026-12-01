'use strict';

const net = require('net');

/**
 * Normalize an IP address string (trims whitespace, strips ::ffff: IPv4 mapping,
 * drops bracket/port wrappers when present). Returns empty string if invalid.
 */
function normalizeIp(raw) {
  if (raw == null) return '';
  let s = String(raw).trim();
  if (!s) return '';

  // Handle "[::1]:1234" or "1.2.3.4:5678" safely
  if (s.startsWith('[')) {
    const end = s.indexOf(']');
    if (end > 0) s = s.slice(1, end);
  } else if (s.includes('.') && s.includes(':') && !s.includes('::') && (s.match(/:/g) || []).length === 1) {
    s = s.split(':')[0];
  }

  // Strip IPv4-mapped IPv6 prefix
  if (/^::ffff:/i.test(s)) {
    const mapped = s.slice(7);
    if (net.isIP(mapped) === 4) s = mapped;
  }

  const ver = net.isIP(s);
  if (!ver) return '';
  return ver === 6 ? s.toLowerCase() : s;
}

function ipv4ToBigInt(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0n;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const oct = Number(part);
    if (oct < 0 || oct > 255) return null;
    n = (n << 8n) | BigInt(oct);
  }
  return n;
}

function bigIntToIpv4(n) {
  return [
    Number((n >> 24n) & 255n),
    Number((n >> 16n) & 255n),
    Number((n >> 8n) & 255n),
    Number(n & 255n),
  ].join('.');
}

function ipv6ToBigInt(ip) {
  if (!ip) return null;
  let work = ip.toLowerCase();
  const zoneIdx = work.indexOf('%');
  if (zoneIdx >= 0) work = work.slice(0, zoneIdx);

  // Convert trailing embedded IPv4 (e.g. ::ffff:192.0.2.128) to two hextets
  const lastColon = work.lastIndexOf(':');
  if (lastColon >= 0 && work.slice(lastColon + 1).includes('.')) {
    const v4 = ipv4ToBigInt(work.slice(lastColon + 1));
    if (v4 === null) return null;
    const hi = Number((v4 >> 16n) & 0xffffn).toString(16);
    const lo = Number(v4 & 0xffffn).toString(16);
    work = work.slice(0, lastColon + 1) + `${hi}:${lo}`;
  }

  const sides = work.split('::');
  if (sides.length > 2) return null;

  const parseSide = (str) => {
    if (!str) return [];
    const segs = str.split(':');
    const out = [];
    for (const seg of segs) {
      if (!/^[0-9a-f]{1,4}$/i.test(seg)) return null;
      out.push(BigInt(parseInt(seg, 16)));
    }
    return out;
  };

  let hextets;
  if (sides.length === 2) {
    const left = parseSide(sides[0]);
    const right = parseSide(sides[1]);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    hextets = [...left, ...Array(missing).fill(0n), ...right];
  } else {
    const parsed = parseSide(work);
    if (!parsed || parsed.length !== 8) return null;
    hextets = parsed;
  }

  let acc = 0n;
  for (const h of hextets) {
    acc = (acc << 16n) | h;
  }
  return acc;
}

function bigIntToIpv6(n) {
  const hextets = [];
  for (let i = 7; i >= 0; i--) {
    hextets.push(Number((n >> BigInt(i * 16)) & 0xffffn).toString(16));
  }
  // Compress longest run of >= 2 zero hextets
  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;
  for (let i = 0; i < 8; i++) {
    if (hextets[i] === '0') {
      if (curStart === -1) curStart = i;
      curLen++;
      if (curLen > bestLen) {
        bestLen = curLen;
        bestStart = curStart;
      }
    } else {
      curStart = -1;
      curLen = 0;
    }
  }
  if (bestLen < 2) return hextets.join(':');
  const left = hextets.slice(0, bestStart).join(':');
  const right = hextets.slice(bestStart + bestLen).join(':');
  if (!left && !right) return '::';
  return `${left}::${right}`;
}

function maskForPrefix(version, prefix) {
  const width = version === 4 ? 32 : 128;
  const allOnes = (1n << BigInt(width)) - 1n;
  if (prefix === 0) return 0n;
  const hostBits = BigInt(width - prefix);
  return (allOnes << hostBits) & allOnes;
}

/**
 * Validate and canonicalize an IPv4/IPv6 address or CIDR range.
 * Enforces safe prefix bounds (/16../32 for IPv4, /32../128 for IPv6) and
 * rejects loopback/unspecified addresses.
 */
function validateIpOrCidr(input) {
  if (input == null) return { ok: false, error: 'IP address or CIDR range is required' };
  const raw = String(input).trim();
  if (!raw) return { ok: false, error: 'IP address or CIDR range is required' };

  const parts = raw.split('/');
  if (parts.length > 2) {
    return { ok: false, error: 'Malformed IP or CIDR notation' };
  }

  const isCidr = parts.length === 2;
  const ipStr = normalizeIp(parts[0]);
  if (!ipStr) {
    return { ok: false, error: 'Invalid IPv4 or IPv6 address format' };
  }

  const version = net.isIP(ipStr);
  const maxPrefix = version === 4 ? 32 : 128;
  const minPrefix = version === 4 ? 16 : 32;

  let prefix = maxPrefix;
  if (isCidr) {
    if (!/^\d{1,3}$/.test(parts[1].trim())) {
      return { ok: false, error: 'CIDR prefix must be a valid integer' };
    }
    prefix = Number(parts[1].trim());
    if (prefix < 0 || prefix > maxPrefix) {
      return { ok: false, error: `CIDR prefix for IPv${version} must be between 0 and ${maxPrefix}` };
    }
    if (prefix < minPrefix) {
      return {
        ok: false,
        error: version === 4
          ? `IPv4 CIDR prefix /${prefix} is too broad (minimum allowed is /16)`
          : `IPv6 CIDR prefix /${prefix} is too broad (minimum allowed is /32)`,
      };
    }
  }

  const addrVal = version === 4 ? ipv4ToBigInt(ipStr) : ipv6ToBigInt(ipStr);
  if (addrVal === null) {
    return { ok: false, error: 'Failed to parse IP address' };
  }

  const mask = maskForPrefix(version, prefix);
  const netVal = addrVal & mask;
  const hostBits = maxPrefix - prefix;
  const rangeEnd = netVal | ((1n << BigInt(hostBits)) - 1n);

  if (version === 4) {
    // Reject 0.0.0.0(/8) unspecified and 127.0.0.0/8 loopback
    const unspecStart = 0x00000000n;
    const unspecEnd = 0x00ffffffn;
    const loopStart = 0x7f000000n;
    const loopEnd = 0x7fffffffn;
    if (netVal <= unspecEnd && rangeEnd >= unspecStart) {
      return { ok: false, error: 'Unspecified or 0.0.0.0/8 addresses cannot be added to rules' };
    }
    if (netVal <= loopEnd && rangeEnd >= loopStart) {
      return { ok: false, error: 'Loopback addresses (127.0.0.0/8) cannot be added to rules' };
    }
  } else {
    // Reject :: unspecified and ::1 loopback
    if (netVal <= 1n && rangeEnd >= 0n) {
      return { ok: false, error: 'Loopback (::1) or unspecified (::) IPv6 addresses cannot be added to rules' };
    }
  }

  const canonicalIp = version === 4 ? bigIntToIpv4(netVal) : bigIntToIpv6(netVal);
  const isSingleHost = !isCidr || prefix === maxPrefix;
  const canonical = isSingleHost ? canonicalIp : `${canonicalIp}/${prefix}`;

  return {
    ok: true,
    canonical,
    ip: canonicalIp,
    isCidr: !isSingleHost,
    version,
    prefix,
    mask,
    network: netVal,
  };
}

/**
 * Parse a stored target string (IP or CIDR) into a fast matcher structure.
 * Returns null if invalid.
 */
function parseRuleTarget(target) {
  if (!target) return null;
  const raw = String(target).trim();
  const [rawIp, rawPrefix] = raw.split('/');
  const ip = normalizeIp(rawIp);
  if (!ip) return null;
  const version = net.isIP(ip);
  const maxPrefix = version === 4 ? 32 : 128;
  const prefix = rawPrefix !== undefined ? Number(rawPrefix) : maxPrefix;
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > maxPrefix) return null;
  const addrVal = version === 4 ? ipv4ToBigInt(ip) : ipv6ToBigInt(ip);
  if (addrVal === null) return null;
  const mask = maskForPrefix(version, prefix);
  return {
    version,
    prefix,
    mask,
    network: addrVal & mask,
    isCidr: prefix < maxPrefix,
  };
}

/**
 * Check whether an IP string matches a pre-parsed rule target.
 */
function ipMatchesTarget(ipStr, parsed) {
  if (!parsed) return false;
  const ip = normalizeIp(ipStr);
  if (!ip) return false;
  const version = net.isIP(ip);
  if (version !== parsed.version) return false;
  const addrVal = version === 4 ? ipv4ToBigInt(ip) : ipv6ToBigInt(ip);
  if (addrVal === null) return false;
  return (addrVal & parsed.mask) === parsed.network;
}

/**
 * Return the parent subnet grouping for an IP (/24 for IPv4, /48 for IPv6).
 */
function subnet24ForIp(rawIp) {
  const ip = normalizeIp(rawIp);
  if (!ip) return '';
  const ver = net.isIP(ip);
  if (ver === 4) {
    const val = ipv4ToBigInt(ip);
    if (val === null) return ip;
    const netVal = val & maskForPrefix(4, 24);
    return `${bigIntToIpv4(netVal)}/24`;
  }
  if (ver === 6) {
    const val = ipv6ToBigInt(ip);
    if (val === null) return ip;
    const netVal = val & maskForPrefix(6, 48);
    return `${bigIntToIpv6(netVal)}/48`;
  }
  return ip;
}

module.exports = {
  normalizeIp,
  validateIpOrCidr,
  parseRuleTarget,
  ipMatchesTarget,
  subnet24ForIp,
};
