import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: [
            "tests/unit/**/*.test.ts",
            "src/plugins/**/__tests__/unit/**/*.test.ts",
            "src/protocol/**/__tests__/unit/**/*.test.ts",
            "src/cli/**/__tests__/unit/**/*.test.ts"
          ]
        }
      },
      {
        test: {
          name: "integration",
          // vitest needs distinct group orders for projects with different maxWorkers; the groups run one after the other
          sequence: { groupOrder: 1 },
          // each fork starts its own workerd; nine of them oversubscribe ten cores
          maxWorkers: 4,
          // a test costs statements times the round trip to workerd, which grows under load; files with their own describe limit keep it
          testTimeout: 30_000,
          include: [
            "tests/integration/**/*.test.ts",
            "src/plugins/**/__tests__/integration/**/*.test.ts"
          ]
        }
      }
    ],
    coverage: {
      provider: "istanbul",
      include: ["src/**/*.ts"],
      exclude: ["src/**/types.ts", "src/**/types/**", "src/**/__tests__/**"],
      reporter: ["text", "lcov"],
      thresholds: { lines: 90, functions: 90, branches: 90, statements: 90 }
    }
  }
});
