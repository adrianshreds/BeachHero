import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { makePublicRendition } from "../src/lib/media/public-rendition.ts";
import { measureClip } from "../src/lib/media/clip-duration.ts";
import { fixtureMediaTools } from "./lib/clip-duration-media.mts";

export const marker = "synthetic-private-location-marker";

test("public photo pixels are oriented and retain no embedded camera data", async () => {
  const original = await sharp({ create: { width: 60, height: 40, channels: 3, background: "blue" } })
    .withExif({ IFD0: { Orientation: "6", Artist: marker }, IFD3: {
      GPSLatitudeRef: "N", GPSLatitude: "9/1 30/1 0/1", GPSLongitudeRef: "W", GPSLongitude: "84/1 0/1 0/1",
    } }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  assert.ok(original.includes(marker));
  const metadata = await sharp(original).metadata();
  assert.equal(metadata.orientation, 6);
  assert.ok(metadata.exif?.includes(Buffer.from([0x25, 0x88])));
  const result = await makePublicRendition(original, "image/jpeg");
  assert.ok(result.ok);
  const out = await sharp(result.bytes).metadata();
  assert.deepEqual([out.width, out.height, out.format], [40, 60, "webp"]);
  assert.equal(out.orientation, undefined);
  assert.equal(out.exif, undefined);
  assert.equal(out.xmp, undefined);
  assert.equal(out.iptc, undefined);
  assert.equal(out.icc, undefined);
  assert.equal(result.bytes.includes(marker), false);
});

function mediaTool(bin: string, args: string[]) {
  const result = spawnSync(bin, args, { encoding: "utf8", timeout: 20_000, env: { PATH: process.env.PATH } });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test("public MP4 retains upright video and AAC at 20 seconds without private streams or tags",
  { skip: !fixtureMediaTools }, async (t) => {
    const work = await mkdtemp(join(tmpdir(), "beachhero-rendition-test-"));
    t.after(() => rm(work, { recursive: true, force: true }));
    const subtitles = join(work, "input.srt");
    const source = join(work, "source.mp4");
    const rotated = join(work, "rotated.mp4");
    const output = join(work, "public.mp4");
    await writeFile(subtitles, `1\n00:00:00,000 --> 00:00:03,000\n${marker}\n`);
    mediaTool("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=64x48:r=25:d=20", "-f", "lavfi",
      "-i", "sine=f=440:r=48000:d=20", "-f", "lavfi", "-i", "sine=f=880:r=48000:d=20", "-i", subtitles,
      "-map", "0:v", "-map", "1:a", "-map", "2:a", "-map", "3:s", "-c:v", "libx264", "-threads", "1", "-bf", "0",
      "-c:a", "aac", "-c:s", "mov_text", "-metadata", `comment=${marker}`, "-metadata:s:a:0", `handler_name=${marker}`,
      "-metadata", "location=+09.5000-084.0000/", "-movflags", "+use_metadata_tags", source]);
    mediaTool("ffmpeg", ["-v", "error", "-display_rotation", "90", "-i", source, "-c", "copy", "-map", "0",
      "-movflags", "+use_metadata_tags", rotated]);
    const original = await readFile(rotated);
    const originalProbe = JSON.parse(mediaTool("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", rotated]));
    assert.equal(originalProbe.streams.length, 4);
    assert.ok(JSON.stringify(originalProbe).includes(marker));
    assert.ok(JSON.stringify(originalProbe).includes("+09.5000-084.0000"));
    assert.equal(originalProbe.streams[0].side_data_list[0].rotation, 90);
    assert.deepEqual(await measureClip(original, "video/mp4"), { ok: true, nanoseconds: 20_000_000_000 });

    const result = await makePublicRendition(original, "video/mp4");
    assert.ok(result.ok, result.ok ? undefined : result.reason);
    assert.equal(result.durationNs, 20_000_000_000);
    await writeFile(output, result.bytes);
    const clean = JSON.parse(mediaTool("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", output]));
    assert.deepEqual(clean.streams.map((stream: { codec_name: string }) => stream.codec_name), ["h264", "aac"]);
    assert.deepEqual([clean.streams[0].width, clean.streams[0].height], [48, 64]);
    assert.equal(clean.streams[0].side_data_list?.some((item: { rotation?: number }) => item.rotation !== undefined), undefined);
    assert.equal(clean.format.duration, "20.000000");
    assert.equal(JSON.stringify(clean).includes(marker), false);
    assert.equal(JSON.stringify(clean).includes("+09.5000-084.0000"), false);
    assert.equal(result.bytes.includes(marker), false);
    mediaTool("ffmpeg", ["-v", "error", "-ss", "19", "-i", output, "-frames:v", "1", "-f", "null", "-"]);
  });
