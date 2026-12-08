import { describe, expect, it, vi } from "vitest";
import { QuoterError } from "../src";
import { requestQuote, type QuoterRequest } from "../src/quoter";
import { jsonResponse, quoterBody, USER } from "./helpers";

const request: QuoterRequest = {
  originChainId: "1",
  destinationChainId: "964",
  inputTokenAddress: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
  outputTokenAddress: "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE",
  inputAmount: "100000000",
  userAddress: USER,
};
const opts = (fetchImpl: typeof fetch, retries = 0) => ({ url: "https://q.test", fetch: fetchImpl, timeoutMs: 1000, retries });

describe("requestQuote", () => {
  it("posts the request and returns the parsed quote", async () => {
    const f = vi.fn(async () => jsonResponse(quoterBody()));
    const res = await requestQuote(request, opts(f as never));
    expect(res.quote.preview.outputs[0]!.amount).toBe("320584403022379535");
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://q.test");
    expect(JSON.parse(init.body as string)).toEqual(request);
  });

  it("sends no Authorization header without auth", async () => {
    const f = vi.fn(async () => jsonResponse(quoterBody()));
    await requestQuote(request, opts(f as never));
    const [, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.headers).toEqual({ "Content-Type": "application/json" });
  });

  it("sends the auth token as a bearer, reading a function on every request", async () => {
    const f = vi.fn(async () => jsonResponse(quoterBody()));
    let n = 0;
    const auth = vi.fn(async () => `token-${++n}`);
    await requestQuote(request, { ...opts(f as never), auth });
    await requestQuote(request, { ...opts(f as never), auth });
    await requestQuote(request, { ...opts(f as never), auth: "static" });
    const headers = f.mock.calls.map((c) => (c as unknown as [string, RequestInit])[1].headers);
    expect(headers).toEqual([
      { "Content-Type": "application/json", Authorization: "Bearer token-1" },
      { "Content-Type": "application/json", Authorization: "Bearer token-2" },
      { "Content-Type": "application/json", Authorization: "Bearer static" },
    ]);
  });

  it("refuses an empty token instead of sending no Authorization", async () => {
    const f = vi.fn(async () => jsonResponse(quoterBody()));
    await expect(requestQuote(request, { ...opts(f as never), auth: async () => "" })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    expect(f).not.toHaveBeenCalled();
  });

  it("maps API errors to QuoterError with useful fields", async () => {
    const f = vi.fn(async () => jsonResponse({ error: "SETTLER_PAUSED" }, 503));
    const err = await requestQuote(request, opts(f as never)).catch((e) => e);
    expect(err).toBeInstanceOf(QuoterError);
    expect(err).toMatchObject({ status: 503, apiError: "SETTLER_PAUSED", paused: true, retryable: false, code: "QUOTER_ERROR" });
  });

  it("treats 502 ALL_SOLVERS_FAILED as non-retryable and keeps failures", async () => {
    const failures = [{ solverId: 1, kind: "http_error", httpStatus: 500 }];
    const f = vi.fn(async () => jsonResponse({ error: "ALL_SOLVERS_FAILED", polled: 1, failures }, 502));
    const err = await requestQuote(request, opts(f as never, 3)).catch((e) => e);
    expect(err.retryable).toBe(false);
    expect(err.failures).toEqual(failures);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("retries transient failures, then succeeds", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: "NO_SOLVERS_REGISTERED" }, 503))
      .mockResolvedValueOnce(jsonResponse(quoterBody()));
    const res = await requestQuote(request, opts(f as never, 1));
    expect(res.quote.validUntil).toBeGreaterThan(0);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("does not auto-retry rate limits", async () => {
    const f = vi.fn(async () => jsonResponse({ error: "RATE_LIMITED", message: "retry after 3s" }, 429));
    const err = await requestQuote(request, opts(f as never, 3)).catch((e) => e);
    expect(err).toMatchObject({ status: 429, retryable: true });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("reports network failures as retryable status 0", async () => {
    const f = vi.fn(async () => { throw new TypeError("fetch failed"); });
    const err = await requestQuote(request, opts(f as never)).catch((e) => e);
    expect(err).toMatchObject({ status: 0, retryable: true, code: "QUOTER_UNREACHABLE", blocked: true });
    expect(err.message).toContain("blocking");
  });

  it("keeps a network error's cause only when no token was sent", async () => {
    const f = vi.fn(async (_u: string, init: RequestInit) => { throw new TypeError(`fetch failed: ${JSON.stringify(init.headers)}`); });
    const anonymous = await requestQuote(request, opts(f as never)).catch((e) => e);
    expect(anonymous.cause).toBeInstanceOf(TypeError);
    const authorized = await requestQuote(request, { ...opts(f as never), auth: "secret-token" }).catch((e) => e);
    expect(authorized).toMatchObject({ status: 0, code: "QUOTER_UNREACHABLE" });
    expect(authorized.cause).toBeUndefined();
    expect(JSON.stringify(authorized)).not.toContain("secret-token");
    expect(authorized.message).not.toContain("secret-token");
  });

  it.each([400, 500, 502])("drops reply text that echoes the token on %i", async (status) => {
    const echo = "Bearer secret-token";
    const f = vi.fn(async () => jsonResponse({ error: `E ${echo}`, message: `bad ${echo}`, failures: [{ code: echo }] }, status));
    const err = await requestQuote(request, { ...opts(f as never), auth: "secret-token" }).catch((e) => e);
    expect(err).toBeInstanceOf(QuoterError);
    expect(JSON.stringify({ ...err, message: err.message })).not.toContain("secret-token");
  });

  it("keeps the reply's validation message when it doesn't echo the token", async () => {
    const f = vi.fn(async () => jsonResponse({ message: "inputAmount must be positive" }, 400));
    const err = await requestQuote(request, { ...opts(f as never), auth: "secret-token" }).catch((e) => e);
    expect(err.message).toBe("Invalid quote request: inputAmount must be positive");
  });

  it("uses a fixed message on 401, whatever the reply says", async () => {
    const f = vi.fn(async () => jsonResponse({ message: "bad token Bearer secret-token" }, 401));
    const err = await requestQuote(request, { ...opts(f as never), auth: "secret-token" }).catch((e) => e);
    expect(err).toMatchObject({ status: 401, retryable: false });
    expect(err.message).toBe("The quote service refused the token (401 Unauthorized): it's invalid, expired or revoked.");
  });

  it("reports timeouts separately from blocked origins", async () => {
    const f = vi.fn((_u: string, init: RequestInit) => new Promise<Response>((_, rej) => init.signal!.addEventListener("abort", () => rej(new Error("aborted")))));
    const err = await requestQuote(request, { ...opts(f as never), timeoutMs: 10 }).catch((e) => e);
    expect(err).toMatchObject({ status: 0, code: "QUOTER_ERROR", blocked: false, retryable: true });
    expect(err.message).toContain("timed out");
  });

  it("reports 403 as forbidden and does not retry it", async () => {
    const f = vi.fn(async () => new Response("<html>Forbidden</html>", { status: 403 }));
    const err = await requestQuote(request, opts(f as never, 3)).catch((e) => e);
    expect(err).toMatchObject({ status: 403, code: "QUOTER_FORBIDDEN", blocked: true, retryable: false });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed success bodies", async () => {
    const f = vi.fn(async () => jsonResponse({ quote: { validUntil: 1 } }));
    const err = await requestQuote(request, opts(f as never)).catch((e) => e);
    expect(err).toMatchObject({ apiError: "INVALID_RESPONSE" });
  });

  it("surfaces validation messages on 400", async () => {
    const f = vi.fn(async () => jsonResponse({ error: "Bad Request", message: ["SAME_CHAIN_NOT_ALLOWED"] }, 400));
    const err = await requestQuote(request, opts(f as never)).catch((e) => e);
    expect(err.message).toContain("SAME_CHAIN_NOT_ALLOWED");
  });
});
