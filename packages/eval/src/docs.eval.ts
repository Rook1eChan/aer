import { resolve } from "node:path";
import { expect } from "vitest";
import { describeEval } from "vitest-evals";
import { createPiCodingAgentHarness } from "./pi-harness.ts";

const repositoryRoot = resolve(import.meta.dirname, "../../..");
const docsHarness = createPiCodingAgentHarness({
	name: "documentation-example",
	tools: ["read", "grep", "find", "ls"],
});

describeEval("Aer documentation examples", { harness: docsHarness }, (it) => {
	it("answers a question from the release documentation", { timeout: 180_000 }, async ({ run }) => {
		const result = await run(`Read ${resolve(repositoryRoot, "docs/lecture/24-build-release-evals.md")}.

Answer with the workflow file that is triggered by a version tag. Respond with only the file path.`);

		expect(result.errors).toEqual([]);
		expect(result.output).toContain("release.yml");
	});
});
