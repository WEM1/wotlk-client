// Prints what an M2 holds, through the running gateway: sequences, bones (flags, parents), batches,
// colours, transparencies, texture transforms, particle emitters, attachments. For checking effect
// models against what the renderer makes of them.
//
//   node tools/m2-info.ts "Spells\DetectStealth_State_Head.m2" [--locale deDE]

import { parseM2, skinPath } from "../src/world3d/M2.ts";
import { parseAttachments, parseSkeleton } from "../src/world3d/M2Animation.ts";
import { parseM2Effects } from "../src/world3d/M2Effects.ts";

const args = process.argv.slice(2);
const path = args.find((arg) => !arg.startsWith("--"));
const localeAt = args.indexOf("--locale");
const locale = localeAt >= 0 ? args[localeAt + 1] : "deDE";
if (!path) {
  console.error("usage: node tools/m2-info.ts <model path> [--locale deDE]");
  process.exit(2);
}
const gateway = process.env["WOTLK_GATEWAY"] ?? "http://localhost:8092";
const read = async (file: string) => {
  const response = await fetch(`${gateway}/v1/${locale}/file?path=${encodeURIComponent(file)}`, { headers: { origin: process.env["WOTLK_ORIGIN"] ?? "http://localhost:5174" } });
  if (!response.ok) throw new Error(`${file}: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
};
const bytes = await read(path);
const model = parseM2(bytes, await read(skinPath(path)));
const skeleton = parseSkeleton(bytes);
const effects = parseM2Effects(bytes, skeleton.sequences);
const keys = (track: { times: (Uint32Array | undefined)[]; values: (Float32Array | undefined)[]; globalSequence: number }) =>
  ({ global: track.globalSequence, lists: track.times.map((times, i) => times ? `${times.length}k [${[...(track.values[i] ?? [])].slice(0, 6).map((v) => Math.round(v * 1000) / 1000).join(" ")}]` : "-") });
console.log(JSON.stringify({
  bounds: model.bounds,
  vertices: model.positions.length / 3,
  sequences: skeleton.sequences,
  globalSequences: skeleton.globalSequences,
  bones: skeleton.bones.map((bone, i) => ({ i, parent: bone.parent, flags: bone.flags.toString(16), pivot: bone.pivot.map((v) => Math.round(v * 1000) / 1000), translation: keys(bone.translation), scale: keys(bone.scale) })),
  batches: model.batches,
  colors: effects.colors.map((color) => ({ color: keys(color.color), alpha: keys(color.alpha) })),
  transparencies: effects.transparencies.map(keys),
  uvTransforms: effects.uvTransforms.map((uv) => ({ translation: keys(uv.translation), scale: keys(uv.scale) })),
  emitters: effects.emitters.map((emitter) => ({ ...emitter, flags: emitter.flags.toString(16), speed: keys(emitter.speed), rate: keys(emitter.rate), lifespan: keys(emitter.lifespan), gravity: keys(emitter.gravity), areaLength: keys(emitter.areaLength), areaWidth: keys(emitter.areaWidth), latitude: keys(emitter.latitude), longitude: keys(emitter.longitude), enabled: keys(emitter.enabled), speedVariation: undefined, zSource: undefined })),
  attachments: [...parseAttachments(bytes)],
}, null, 1));
