import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // Benchmarks live in `bench/` and run through `vitest bench`; keeping them
    // out of `include` means `npm run test` never picks them up.
    environment: "node",
    reporters: ["default"]
  },
  benchmark: {
    include: ["bench/**/*.bench.ts"],
    // Benchmarks are informational: they print numbers, they do not fail a run.
    // A benchmark that regresses badly is a conversation, not a red build.
    reporters: ["default"]
  }
});
