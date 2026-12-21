export function getAerUserAgent(version: string): string {
	const runtime = process.versions.bun ? `bun/${process.versions.bun}` : `node/${process.version}`;
	return `aer/${version} (${process.platform}; ${runtime}; ${process.arch})`;
}
