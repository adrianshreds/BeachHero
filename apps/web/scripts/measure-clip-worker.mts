import { probeClip } from "../src/lib/media/clip-duration-probe.ts";

const result = await probeClip(process.argv[2] ?? "", process.argv[3] === "legacy");
process.stdout.write(JSON.stringify(result));
