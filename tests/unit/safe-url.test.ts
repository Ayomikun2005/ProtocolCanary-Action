import { describe, expect, it } from "vitest";

import { isExactGithubApiUrl, parseSafeHttpsUrl } from "../../src/safe-url";

describe("parseSafeHttpsUrl whitespace and C1 controls", () => {
  it("rejects leading and trailing whitespace instead of silently trimming", () => {
    for (const raw of [
      " https://api.github.com/repos",
      "https://api.github.com/repos ",
      "\thttps://api.github.com/repos",
      "https://api.github.com/repos\n",
    ]) {
      const result = parseSafeHttpsUrl(raw);
      expect(result.url).toBeUndefined();
      expect(result.reason).toBeDefined();
    }
  });

  it("rejects C1 control characters U+0080 through U+009F", () => {
    for (const code of [0x80, 0x85, 0x9f]) {
      const raw = `https://api.github.com/repos${String.fromCharCode(code)}/path`;
      const result = parseSafeHttpsUrl(raw);
      expect(result.url).toBeUndefined();
      expect(result.reason).toBe("control characters are not allowed in URLs");
    }
  });

  it("keeps rejecting ASCII control characters", () => {
    for (const code of [0x00, 0x1f, 0x7f]) {
      const raw = `https://api.github.com/repos${String.fromCharCode(code)}/path`;
      expect(parseSafeHttpsUrl(raw).reason).toBe("control characters are not allowed in URLs");
    }
  });

  it("still accepts valid HTTPS URLs with no surrounding whitespace", () => {
    expect(parseSafeHttpsUrl("https://api.github.com/repos/test/repo").url?.hostname).toBe("api.github.com");
  });
});

describe("parseSafeHttpsUrl (#607)", () => {
  it("accepts valid standard HTTPS URLs", () => {
    const result = parseSafeHttpsUrl("https://api.github.com/repos/test/repo");
    expect(result.url).toBeDefined();
    expect(result.url?.hostname).toBe("api.github.com");
    expect(result.reason).toBeUndefined();
  });

  it("accepts valid IPv6 bracketed hosts", () => {
    const result1 = parseSafeHttpsUrl("https://[::1]/path");
    expect(result1.url).toBeDefined();
    expect(result1.url?.hostname).toBe("[::1]");
    expect(result1.reason).toBeUndefined();

    const result2 = parseSafeHttpsUrl("https://[2001:db8::1]/test/endpoint");
    expect(result2.url).toBeDefined();
    expect(result2.url?.hostname).toBe("[2001:db8::1]");
    expect(result2.reason).toBeUndefined();
  });

  it("rejects non-HTTPS schemes", () => {
    expect(parseSafeHttpsUrl("http://example.com/api").reason).toBe("URL must use HTTPS");
    expect(parseSafeHttpsUrl("ftp://example.com/file").reason).toBe("URL must use HTTPS");
    expect(parseSafeHttpsUrl("javascript:alert(1)").reason).toBe("an absolute HTTPS URL with an authority is required");
  });

  it("rejects percent-encoded authorities", () => {
    const res = parseSafeHttpsUrl("https://api%2Egithub.com/path");
    expect(res.reason).toBe("percent-encoded URL authorities are not allowed");
  });

  it("rejects embedded userinfo", () => {
    const res = parseSafeHttpsUrl("https://user:pass@api.github.com/path");
    expect(res.reason).toBe("URL userinfo is not allowed");
  });

  it("rejects explicit ports", () => {
    const res = parseSafeHttpsUrl("https://api.github.com:8443/path");
    expect(res.reason).toBe("non-default URL ports are not allowed");
  });

  it("rejects backslashes, control characters, and malformed URLs", () => {
    expect(parseSafeHttpsUrl("https://api.github.com\\path").reason).toBe("backslashes are not allowed in URLs");
    expect(parseSafeHttpsUrl("https://api.github.com/\x01path").reason).toBe("control characters are not allowed in URLs");
    expect(parseSafeHttpsUrl("not a url").reason).toBe("an absolute HTTPS URL with an authority is required");
    expect(parseSafeHttpsUrl("https://").reason).toBe("a non-empty URL authority is required");
  });
});

describe("isExactGithubApiUrl (#607)", () => {
  it("returns true only for exact api.github.com host", () => {
    expect(isExactGithubApiUrl("https://api.github.com/repos/owner/repo")).toBe(true);
    expect(isExactGithubApiUrl("https://API.GITHUB.COM/releases")).toBe(true);
  });

  it("returns false for other domains or subdomains", () => {
    expect(isExactGithubApiUrl("https://github.com/owner/repo")).toBe(false);
    expect(isExactGithubApiUrl("https://fake-api.github.com/repos")).toBe(false);
    expect(isExactGithubApiUrl("https://api.github.com.attacker.com/repos")).toBe(false);
    expect(isExactGithubApiUrl("http://api.github.com/repos")).toBe(false);
    expect(isExactGithubApiUrl("https://[::1]/repos")).toBe(false);
  });
});

describe("safe URL boundary cases (#900)", () => {
  const c1Controls = Array.from({ length: 32 }, (_, index) => String.fromCodePoint(0x80 + index));

  it.each(c1Controls)("rejects C1 control character U+%s", (character) => {
    const raw = `https://api.github.com/repos${character}test`;
    const result = parseSafeHttpsUrl(raw);
    expect(result.url).toBeUndefined();
    expect(result.reason).toBe("control characters are not allowed in URLs");
    expect(isExactGithubApiUrl(raw)).toBe(false);
  });

  it.each([
    ["leading space", " https://api.github.com/repos"],
    ["trailing space", "https://api.github.com/repos "],
    ["leading tab", "\thttps://api.github.com/repos"],
    ["trailing newline", "https://api.github.com/repos\n"],
  ])("rejects %s instead of trimming it", (_name, raw) => {
    const result = parseSafeHttpsUrl(raw);
    expect(result.url).toBeUndefined();
    expect(result.reason).toBe("leading or trailing whitespace is not allowed in URLs");
    expect(isExactGithubApiUrl(raw)).toBe(false);
  });

  it("normalizes an explicit default HTTPS port :443 to no port", () => {
    const result = parseSafeHttpsUrl("https://api.github.com:443/repos/owner/repo");
    expect(result.url).toBeDefined();
    expect(result.url?.port).toBe("");
    expect(result.url?.hostname).toBe("api.github.com");
    expect(result.reason).toBeUndefined();
    expect(isExactGithubApiUrl("https://api.github.com:443/repos/owner/repo")).toBe(true);
  });

  it("rejects non-default ports for safe URLs and GitHub API URLs", () => {
    expect(parseSafeHttpsUrl("https://api.github.com:8443/repos").reason).toBe("non-default URL ports are not allowed");
    expect(parseSafeHttpsUrl("https://api.github.com:80/repos").reason).toBe("non-default URL ports are not allowed");
    expect(isExactGithubApiUrl("https://api.github.com:8443/repos")).toBe(false);
  });

  it("rejects hostless empty-authority URLs", () => {
    for (const raw of ["https:///path", "https:///", "https://?"]) {
      const result = parseSafeHttpsUrl(raw);
      expect(result.url).toBeUndefined();
      expect(result.reason).toBe("a non-empty URL authority is required");
      expect(isExactGithubApiUrl(raw)).toBe(false);
    }
  });
});
