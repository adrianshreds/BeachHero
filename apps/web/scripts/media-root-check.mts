// Checks the media directory before the service starts and after any restore. Exits non-zero with a
// reason for each problem. Reads nothing but metadata; prints no file names beyond the first few.
//
//   BEACHHERO_MEDIA_ROOT        media directory (default /var/lib/beachhero/media)
//   --min-free-gb N             refuse to start with less free space than N GB (default 5)
//   --min-free-percent N        also fail when less than N% of the filesystem is free (default 20, the
//                               share the upload guard reserves)
//   --space-only                only the free-space checks (cheap; for the 15-minute disk alert timer)
import { constants } from "node:fs";
import { access, lstat, readdir, statfs } from "node:fs/promises";
import { join } from "node:path";
import { assertPrivateRoot } from "../src/lib/storage/object-store.ts";

const rootName = "BEACHHERO_MEDIA_ROOT";
const root = process.env[rootName]?.trim() || "/var/lib/beachhero/media";
const flag = process.argv.indexOf("--min-free-gb");
const minFreeGb = flag === -1 ? 5 : Number(process.argv[flag + 1]);
const percentFlag = process.argv.indexOf("--min-free-percent");
const minFreePercent = percentFlag === -1 ? 20 : Number(process.argv[percentFlag + 1]);
const spaceOnly = process.argv.includes("--space-only");
if (!Number.isFinite(minFreeGb) || !Number.isFinite(minFreePercent)) throw new Error("--min-free-gb and --min-free-percent must be numbers");
const problems: string[] = [];

try {
  await assertPrivateRoot(root);
  await access(root, constants.R_OK | constants.W_OK | constants.X_OK);
} catch (error) {
  problems.push(error instanceof Error ? error.message : "The media root cannot be used");
}

if (problems.length === 0) {
  const free = await statfs(root);
  if (free.bavail * free.bsize < minFreeGb * 1e9) problems.push(`Less than ${minFreeGb} GB is free`);
  if (free.blocks > 0 && (free.bavail / free.blocks) * 100 < minFreePercent) {
    problems.push(`Less than ${minFreePercent}% of the media filesystem is free (${((free.bavail / free.blocks) * 100).toFixed(1)}%); new uploads are refused until space is freed`);
  }
}

if (problems.length === 0 && !spaceOnly) {
  const rootInfo = await lstat(root);
  let looseFiles = 0;
  const walk = async (dir: string, depth: number) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const info = await lstat(path);
      if (info.isSymbolicLink()) { problems.push(`A link is not allowed: ${path.slice(root.length)}`); continue; }
      if (info.dev !== rootInfo.dev) problems.push(`${path.slice(root.length)} is on another filesystem (renames would not be atomic)`);
      if (typeof process.getuid === "function" && info.uid !== process.getuid()) problems.push(`${path.slice(root.length)} belongs to another account`);
      if ((info.mode & (info.isDirectory() ? 0o077 : 0o077)) !== 0) {
        if (looseFiles++ < 5) problems.push(`${path.slice(root.length)} is accessible to other accounts`);
      }
      if (info.isDirectory() && depth < 4) await walk(path, depth + 1);
    }
  };
  await walk(root, 0);
  if (looseFiles > 5) problems.push(`and ${looseFiles - 5} more loose permissions`);
}

if (problems.length) {
  for (const problem of problems) console.error(`media root: ${problem}`);
  process.exitCode = 1;
} else {
  console.log(`media root ${root}: private, one filesystem, no links, enough space`);
}
