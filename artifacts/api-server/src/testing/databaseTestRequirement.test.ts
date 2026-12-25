import { afterEach, describe, expect, it, vi } from "vitest";
import setup, {
  databaseTestWaiver,
  decideDatabaseTests,
} from "./databaseTestRequirement.js";

const LEFT_OUT_SUITES = [
  "lib/moderationHistoryPaging.test.ts",
  "lib/moderatorStoreDriverError.test.ts",
  "lib/profileWrites.test.ts",
];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("decideDatabaseTests", () => {
  it("runs database-backed suites when DATABASE_URL is set and no waiver is requested", () => {
    const decision = decideDatabaseTests({
      DATABASE_URL: "postgres://private-value",
    });

    expect(decision.kind).toBe("run");
    expect(decision.headline).toContain("DATABASE_URL");
    expect(JSON.stringify(decision)).not.toContain("private-value");
  });

  it("honors a normalized skip waiver even when DATABASE_URL is set", () => {
    const decision = decideDatabaseTests({
      DATABASE_TESTS: "  SkIp \n",
      DATABASE_URL: "postgres://private-value",
    });

    expect(decision.kind).toBe("skip");
    for (const suite of LEFT_OUT_SUITES) {
      expect(decision.detail).toContain(suite);
    }
    expect(decision.detail).not.toContain("private-value");
    expect(decision.detail).not.toContain("DATABASE_URL is also not set");
  });

  it("names DATABASE_URL and the explicit skip option when neither is configured", () => {
    const decision = decideDatabaseTests({});

    expect(decision.kind).toBe("fail");
    expect(decision.headline).toContain("DATABASE_URL");
    expect(decision.detail).toContain("DATABASE_TESTS=skip");
  });

  it("reports when a waived run also has no DATABASE_URL", () => {
    const decision = decideDatabaseTests({ DATABASE_TESTS: "skip" });

    expect(decision.kind).toBe("skip");
    expect(decision.detail).toContain("DATABASE_URL is also not set");
    for (const suite of LEFT_OUT_SUITES) {
      expect(decision.detail).toContain(suite);
    }
  });

  it("fails closed for an unrecognized setting without echoing its value", () => {
    const decision = decideDatabaseTests({
      DATABASE_TESTS: "  private-config-value  ",
      DATABASE_URL: "postgres://private-url",
    });

    expect(decision.kind).toBe("fail");
    expect(decision.headline).toContain("DATABASE_TESTS");
    expect(JSON.stringify(decision)).not.toContain("private-config-value");
    expect(JSON.stringify(decision)).not.toContain("private-url");
  });

  it("waives only when the skip value is requested", () => {
    expect(databaseTestWaiver({ DATABASE_TESTS: " SKIP " }).waived).toBe(true);
    expect(databaseTestWaiver({ DATABASE_URL: "postgres://db" }).waived).toBe(
      false,
    );
    expect(databaseTestWaiver({}).waived).toBe(false);
  });
});

describe("Vitest global setup", () => {
  it("prints the waived decision", () => {
    vi.stubEnv("DATABASE_TESTS", "skip");
    vi.stubEnv("DATABASE_URL", "");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    setup();

    expect(String(log.mock.calls[0]?.[0])).toContain(
      "API database-backed suites: SKIPPED",
    );
    expect(String(log.mock.calls[0]?.[0])).toContain(
      "DATABASE_URL is also not set",
    );
  });

  it("prints and throws for an unconfigured database", () => {
    vi.stubEnv("DATABASE_TESTS", "");
    vi.stubEnv("DATABASE_URL", "");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(setup).toThrow("DATABASE_URL is not set");
    expect(String(error.mock.calls[0]?.[0])).toContain("DATABASE_TESTS=skip");
  });
});