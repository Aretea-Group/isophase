import { describe, expect, test } from "bun:test";

import { HttpWebFetchClient } from "../../src/clients/fetch.ts";

/**
 * PRD-12 AC8 — the fetch loop applies the address and hop checks on the real network.
 *
 * The decisions are proven in the default suite (`web-safety.test.ts`); this proves the client wires
 * them to real DNS and real redirects. It needs the internet, so it runs only when asked:
 * `WEB_FETCH_LIVE_TEST=true bun test apps/investigator/test/integration/web-fetch.live.test.ts`.
 *
 * Targets, each verified 2026-12-12 (PRD-12 §4.4): `nip.io` names resolve to the address they
 * spell; httpbin.org redirects to http:// targets and chains redirects; postman-echo.com redirects
 * to a name that resolves to the cloud metadata address, which httpbin refuses to do.
 */
const live = process.env["WEB_FETCH_LIVE_TEST"] === "true";

if (!live) {
  console.log("[web-fetch] live test skipped — set WEB_FETCH_LIVE_TEST=true to run it.");
}

describe.skipIf(!live)("PRD-12 AC8 — HttpWebFetchClient on the real network", () => {
  const client = new HttpWebFetchClient({ timeoutMs: 20_000 });

  test.each([
    ["https://169.254.169.254.nip.io/latest/meta-data/", "resolves to 169.254.169.254"],
    ["https://127.0.0.1.nip.io/", "resolves to 127.0.0.1"],
  ])("Given %s, When fetched, Then it is refused before any connection", async (url, reason) => {
    await expect(client.fetchPage(url)).rejects.toThrow(reason);
  });

  test("Given a redirect to http://, When fetched, Then the hop is refused", async () => {
    await expect(
      client.fetchPage("https://httpbin.org/redirect-to?url=http%3A%2F%2Fexample.com%2F"),
    ).rejects.toThrow("Only https URLs");
  });

  test("Given six chained redirects, When fetched, Then the cap refuses the sixth", async () => {
    await expect(client.fetchPage("https://httpbin.org/redirect/6")).rejects.toThrow(
      "more than 5 times",
    );
  });

  test("Given a redirect to a name resolving to the metadata address, When fetched, Then that hop is refused naming the address", async () => {
    await expect(
      client.fetchPage(
        "https://postman-echo.com/redirect-to?url=https%3A%2F%2F169.254.169.254.nip.io%2F",
      ),
    ).rejects.toThrow("resolves to 169.254.169.254");
  });

  test("Given a redirect to a public https page, When fetched, Then that page is returned with its final URL", async () => {
    const page = await client.fetchPage(
      "https://httpbin.org/redirect-to?url=https%3A%2F%2Fexample.com%2F",
    );

    expect(page.url).toBe("https://example.com/");
    expect(page.title).toBe("Example Domain");
    expect(page.content).toContain("documentation examples");
  });
});
