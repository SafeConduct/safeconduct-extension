// Which sites the extension works on: skipSites and onlySites.

/** The lower-case host of a URL, or "" when it has none (about:blank, file, nonsense). */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * A pattern is a host name: it matches that host and all its subdomains. A leading
 * "*." is accepted and means the same; a whole URL or a host with a port also works.
 */
export function hostMatches(host: string, pattern: string): boolean {
  let p = pattern.trim().toLowerCase();
  if (p.includes("://")) p = hostOf(p);
  p = p.replace(/^\*\./, "").replace(/[/:].*$/, "");
  if (!p || p.includes("*")) return false;
  const h = host.toLowerCase();
  return h === p || h.endsWith("." + p);
}

/**
 * May captchas be solved here? `urls` are the tab's page and the frame showing the
 * captcha. A skipSites match on either refuses; a non-empty onlySites must match one.
 */
export function siteAllowed(urls: string[], skipSites: string[], onlySites: string[]): boolean {
  const hosts = urls.map(hostOf).filter(Boolean);
  if (!hosts.length) return false;
  const any = (patterns: string[]) => hosts.some((h) => patterns.some((p) => hostMatches(h, p)));
  if (any(skipSites)) return false;
  return onlySites.length === 0 || any(onlySites);
}
