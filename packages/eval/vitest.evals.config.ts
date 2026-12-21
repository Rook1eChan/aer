import { defineConfig, mergeConfig } from "vitest/config";
import baseConfig from "../../vitest.base.ts";

export default mergeConfig(
	baseConfig,
	defineConfig({
		test: {
			environment: "node",
			fileParallelism: false,
			include: ["src/**/*.eval.ts"],
			testTimeout: 120_000,
			hookTimeout: 30_000,
			reporters: ["vitest-evals/reporter", "json"],
			outputFile: {
				json: process.env.AER_EVAL_JSON_OUTPUT ?? ".eval/results.json",
			},
		},
	}),
);
