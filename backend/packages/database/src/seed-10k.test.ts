import { describe, expect, it } from "vitest";
import { assertBenchmarkSeedTarget } from "./seed-10k.js";

describe("10k benchmark seed target guard", () => {
  it("requires explicit benchmark confirmation and an isolated benchmark database", () => {
    expect(() =>
      assertBenchmarkSeedTarget("postgres://postgres:pw@localhost:5432/streamflow", "1"),
    ).toThrow(/ends in _benchmark/);
    expect(() =>
      assertBenchmarkSeedTarget("postgres://postgres:pw@localhost:5432/streamflow_benchmark", ""),
    ).toThrow(/ALLOW_10K_BENCHMARK_SEED/);
    expect(() =>
      assertBenchmarkSeedTarget("postgres://postgres:pw@localhost:5432/streamflow_benchmark", "1"),
    ).not.toThrow();
  });
});
