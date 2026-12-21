import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { processFileArguments } from "../../src/cli/file-processor.ts";

const dirs: string[] = [];

async function tempDir(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "aer-files-"));
	dirs.push(dir);
	return dir;
}

afterEach(async () => {
	await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("processFileArguments", () => {
	it("wraps text files and skips empty files", async () => {
		const dir = await tempDir();
		const textPath = join(dir, "note.txt");
		const emptyPath = join(dir, "empty.txt");
		await writeFile(textPath, "hello");
		await writeFile(emptyPath, "");

		const result = await processFileArguments([textPath, emptyPath]);

		expect(result.text).toContain(`<file name="${textPath}">`);
		expect(result.text).toContain("hello");
		expect(result.images).toEqual([]);
	});

	it("rejects missing files", async () => {
		const dir = await tempDir();
		await expect(processFileArguments([join(dir, "missing.txt")])).rejects.toThrow("File not found");
	});

	it("turns supported images into attachments", async () => {
		const dir = await tempDir();
		const imagePath = join(dir, "pixel.png");
		await writeFile(
			imagePath,
			Buffer.from(
				"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
				"base64",
			),
		);

		const result = await processFileArguments([imagePath]);

		expect(result.images).toHaveLength(1);
		expect(result.images[0]?.type).toBe("image");
		expect(result.text).toContain(`<file name="${imagePath}">`);
	});
});
