import { test } from "node:test";
import assert from "node:assert/strict";
import { hostMatches, hostOf, siteAllowed } from "../../src/shared/sites.ts";

test("a pattern matches its host and every subdomain", () => {
  assert.equal(hostMatches("example.com", "example.com"), true);
  assert.equal(hostMatches("shop.example.com", "example.com"), true);
  assert.equal(hostMatches("a.b.example.com", "example.com"), true);
  assert.equal(hostMatches("notexample.com", "example.com"), false);
  assert.equal(hostMatches("example.com.evil.test", "example.com"), false);
  assert.equal(hostMatches("example.org", "example.com"), false);
});

test("patterns are forgiving: case, *. prefix, a whole URL, a port, spaces", () => {
  assert.equal(hostMatches("Shop.Example.com", "EXAMPLE.com"), true);
  assert.equal(hostMatches("shop.example.com", "*.example.com"), true);
  assert.equal(hostMatches("example.com", "*.example.com"), true);
  assert.equal(hostMatches("example.com", "https://example.com/login?x=1"), true);
  assert.equal(hostMatches("example.com", " example.com:8443 "), true);
  assert.equal(hostMatches("127.0.0.1", "127.0.0.1"), true);
  assert.equal(hostMatches("example.com", ""), false);
  assert.equal(hostMatches("example.com", "*"), false);
});

test("hostOf reads the host of a URL, or nothing", () => {
  assert.equal(hostOf("https://Shop.Example.com:8443/a"), "shop.example.com");
  assert.equal(hostOf("about:blank"), "");
  assert.equal(hostOf("nonsense"), "");
});

test("skipSites wins when the page or the frame matches", () => {
  const top = "https://shop.example.com/cart";
  const frame = "https://pay.example.net/widget";
  assert.equal(siteAllowed([top, frame], [], []), true);
  assert.equal(siteAllowed([top, frame], ["example.com"], []), false);
  assert.equal(siteAllowed([top, frame], ["example.net"], []), false);
  assert.equal(siteAllowed([top, frame], ["other.test"], []), true);
});

test("onlySites, when not empty, allows only pages or frames that match", () => {
  const top = "https://shop.example.com/cart";
  const frame = "https://pay.example.net/widget";
  assert.equal(siteAllowed([top], ["x.test"], ["example.com"]), true);
  assert.equal(siteAllowed([top], [], ["other.test"]), false);
  assert.equal(siteAllowed([top, frame], [], ["example.net"]), true);
  assert.equal(siteAllowed([top], ["example.com"], ["example.com"]), false, "skip wins over only");
});

test("pages without a host (about:blank, file) are never solved", () => {
  assert.equal(siteAllowed(["about:blank"], [], []), false);
  assert.equal(siteAllowed([], [], []), false);
  assert.equal(siteAllowed(["about:blank", "https://example.com/"], [], []), true);
});
