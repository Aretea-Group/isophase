import { BlockList, isIP } from "node:net";

/**
 * Where `web_fetch` may connect (PRD-12 §4.1 D2, D3; ADR 015).
 *
 * Until PRD-12 the fetch client checked the first URL's scheme and followed redirects blindly,
 * because ADR 005 §3 held that the exposure was prompt injection, not network reach. Unattended
 * publication changed that: an agent steered by a hostile page can be made to fetch a URL that
 * carries tenant data, or one that reaches the host's own network. Every hop — the first URL and
 * each redirect — now passes the same checks before a request is sent.
 *
 * The decisions are pure functions so the default suite proves them; the loop in `fetch.ts` wires
 * them to DNS and the network, and the live test proves that wiring.
 */

/** At most this many redirects are followed; the next one is refused. */
export const MAX_REDIRECTS = 5;

/**
 * Loopback, private, link-local (cloud metadata), CGNAT, benchmarking, multicast, reserved, and the
 * IPv6 forms that embed an IPv4 address. IPv4-mapped IPv6 (`::ffff:a.b.c.d`) is matched against the
 * IPv4 rules by `BlockList` itself (Verified 2026-12-12, PRD-12 §4.4).
 */
const NON_PUBLIC = (() => {
  const list = new BlockList();
  const v4: [string, number][] = [
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["224.0.0.0", 4],
    ["240.0.0.0", 4],
  ];
  const v6: [string, number][] = [
    ["::", 96], // unspecified, loopback and IPv4-compatible
    ["::1", 128],
    ["64:ff9b::", 96], // NAT64
    ["2002::", 16], // 6to4
    ["fc00::", 7], // unique local
    ["fe80::", 10], // link-local
    ["ff00::", 8], // multicast
  ];
  for (const [network, prefix] of v4) list.addSubnet(network, prefix, "ipv4");
  for (const [network, prefix] of v6) list.addSubnet(network, prefix, "ipv6");
  return list;
})();

/** `[::1]` as `URL.hostname` gives it, without the brackets `net.isIP` does not accept. */
export function bareHost(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
}

/** Whether an IP literal is outside the public internet. Not an IP at all counts as non-public. */
export function isNonPublicAddress(address: string): boolean {
  const bare = bareHost(address);
  const family = isIP(bare);
  if (family === 4) return NON_PUBLIC.check(bare, "ipv4");
  if (family === 6) return NON_PUBLIC.check(bare, "ipv6");
  return true;
}

/**
 * Judge every address a host resolved to; one non-public answer rejects the host.
 *
 * Accepting a mixed answer would let a hostile domain list a public address beside
 * `169.254.169.254` and leave the choice to whichever one the connection happens to pick.
 */
export function assertPublicAnswer(host: string, addresses: readonly string[]): void {
  if (addresses.length === 0) throw new Error(`${host} did not resolve to any address.`);
  const blocked = addresses.find(isNonPublicAddress);
  if (blocked !== undefined) {
    throw new Error(
      `${host} resolves to ${blocked}, which is not a public internet address, so it is not fetched.`,
    );
  }
}

/**
 * Reject anything that is not a plain, credential-free https URL.
 *
 * Applied to every hop. https-only is also what bounds the DNS-rebinding residual ADR 015
 * records: a host that re-resolves between the check and the connection must still present a
 * valid certificate for its name.
 */
export function assertFetchableUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`"${raw}" is not a valid URL.`);
  }

  if (url.protocol !== "https:") {
    throw new Error(`Only https URLs can be fetched, got "${url.protocol}//".`);
  }
  if (url.username !== "" || url.password !== "") {
    throw new Error("URLs carrying credentials are not fetched.");
  }
  return url;
}

/**
 * The URL a redirect response points at, checked like the first one.
 *
 * `redirectsSoFar` counts the redirects already followed, so the sixth is refused. A relative
 * `Location` resolves against the URL that returned it.
 */
export function nextHop(
  current: URL,
  status: number,
  location: string | null,
  redirectsSoFar: number,
): URL {
  if (location === null || location.trim() === "") {
    throw new Error(`${current.href} returned ${status} without a Location to follow.`);
  }
  if (redirectsSoFar >= MAX_REDIRECTS) {
    throw new Error(`${current.href} redirected more than ${MAX_REDIRECTS} times; not followed.`);
  }
  let target: URL;
  try {
    target = new URL(location, current);
  } catch {
    throw new Error(`${current.href} redirected to an invalid URL "${location}".`);
  }
  return assertFetchableUrl(target.href);
}

export function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}
