import { afterEach, describe, expect, it, vi } from "vitest";
import { applyCorsHeaders, getAllowedCorsOrigins, resolveCorsOrigin } from "./cors";

describe("cors helpers", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("allows http://localhost:5173 by default outside production", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("CORS_ALLOWED_ORIGINS", "");

    expect(resolveCorsOrigin("http://localhost:5173")).toBe(
      "http://localhost:5173",
    );
    expect(resolveCorsOrigin("http://127.0.0.1:5173")).toBe(
      "http://127.0.0.1:5173",
    );
    expect(resolveCorsOrigin("https://evil.example")).toBeNull();
  });

  it("does not allow localhost:5173 in production unless configured", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CORS_ALLOWED_ORIGINS", "");

    expect(getAllowedCorsOrigins().size).toBe(0);
    expect(resolveCorsOrigin("http://localhost:5173")).toBeNull();
  });

  it("parses comma-separated CORS_ALLOWED_ORIGINS and ignores trailing slashes", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv(
      "CORS_ALLOWED_ORIGINS",
      " http://localhost:5173/ , https://app.example.com ",
    );

    expect(resolveCorsOrigin("http://localhost:5173")).toBe(
      "http://localhost:5173",
    );
    expect(resolveCorsOrigin("https://app.example.com")).toBe(
      "https://app.example.com",
    );
    expect(resolveCorsOrigin("https://other.example.com")).toBeNull();
  });

  it("attaches CORS headers and merges Vary without overwriting existing Vary", () => {
    const res = new Response(null, {
      status: 204,
      headers: { Vary: "Accept-Encoding" },
    });

    applyCorsHeaders(res, "http://localhost:5173", "Authorization, X-Custom");

    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(
      "http://localhost:5173",
    );
    expect(res.headers.get("Access-Control-Allow-Credentials")).toBe("true");
    expect(res.headers.get("Access-Control-Allow-Methods")).toContain("OPTIONS");
    expect(res.headers.get("Access-Control-Allow-Headers")).toBe(
      "Authorization, X-Custom",
    );
    expect(res.headers.get("Vary")).toBe("Accept-Encoding, Origin");
  });

  it("no-ops when origin is null", () => {
    const res = new Response(null, { status: 200 });
    applyCorsHeaders(res, null);

    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });
});
