export type DatabaseTestEnvironment = Readonly<{
  DATABASE_TESTS?: string;
  DATABASE_URL?: string;
}>;

export type DatabaseTestDecision = {
  readonly kind: "run" | "skip" | "fail";
  readonly headline: string;
  readonly detail?: string;
};

const DATABASE_TEST_SUITES = [
  "lib/moderationHistoryPaging.test.ts",
  "lib/moderatorStoreDriverError.test.ts",
  "lib/profileWrites.test.ts",
] as const;

const DATABASE_TESTS_SKIP = "skip";

function read(value: string | undefined): string {
  return value?.trim() ?? "";
}

function suiteList(): string {
  return DATABASE_TEST_SUITES.map((suite) => `  - ${suite}`).join("\n");
}

export function decideDatabaseTests(
  env: DatabaseTestEnvironment,
): DatabaseTestDecision {
  const requested = read(env.DATABASE_TESTS).toLowerCase();
  const hasDatabaseUrl = read(env.DATABASE_URL) !== "";

  if (requested !== "" && requested !== DATABASE_TESTS_SKIP) {
    return {
      kind: "fail",
      headline: "API database tests cannot run: DATABASE_TESTS is unrecognized.",
      detail:
        "Leave DATABASE_TESTS unset to run against DATABASE_URL, or set DATABASE_TESTS=skip to leave the database-backed suites out. Only setting names are printed here, never their values.",
    };
  }

  if (requested === DATABASE_TESTS_SKIP) {
    return {
      kind: "skip",
      headline: "API database-backed suites: SKIPPED (DATABASE_TESTS=skip).",
      detail: [
        "This run leaves out the following database-backed suites:",
        suiteList(),
        ...(hasDatabaseUrl
          ? []
          : [
              "",
              "DATABASE_URL is also not set; other suites that import @workspace/db need a configured test double to load.",
            ]),
      ].join("\n"),
    };
  }

  if (hasDatabaseUrl) {
    return {
      kind: "run",
      headline:
        "API database-backed suites: running against the configured DATABASE_URL.",
    };
  }

  return {
    kind: "fail",
    headline: "API tests cannot run: DATABASE_URL is not set.",
    detail:
      "Set DATABASE_URL to run the database-backed suites, or set DATABASE_TESTS=skip to leave them out deliberately. Only setting names are printed here, never their values.",
  };
}

export function databaseTestWaiver(
  env: DatabaseTestEnvironment = process.env,
): { readonly waived: boolean; readonly reason: string } {
  const waived = decideDatabaseTests(env).kind === "skip";
  return {
    waived,
    reason: waived
      ? "DATABASE_TESTS=skip left the database-backed suites out of this run."
      : "The database-backed suites were not waived for this run.",
  };
}

export default function setup(): void {
  const decision = decideDatabaseTests(process.env);
  const message = decision.detail
    ? `\n${decision.headline}\n\n${decision.detail}\n`
    : `\n${decision.headline}\n`;

  if (decision.kind === "fail") {
    console.error(message);
    throw new Error(decision.headline);
  }

  console.log(message);
}