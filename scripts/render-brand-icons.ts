// Regenerate the root icons after changing site/brand/logo-mark.svg.
import { readFile, writeFile } from "node:fs/promises";
import sharp from "sharp";

const brand = new URL("../site/brand/", import.meta.url);
const mark = await readFile(new URL("logo-mark.svg", brand));

function png(size: number, apple = false): Promise<Buffer> {
  const image = sharp(mark, { density: 144 }).resize(size, size);
  return (apple ? image.flatten({ background: "#f4fafb" }) : image).png().toBuffer();
}

const sizes = [16, 32, 48];
const frames = await Promise.all(sizes.map(size => png(size)));
const directory = Buffer.alloc(6 + 16 * frames.length);
directory.writeUInt16LE(1, 2);
directory.writeUInt16LE(frames.length, 4);
let offset = directory.length;
for (const [i, frame] of frames.entries()) {
  const entry = 6 + 16 * i;
  directory[entry] = directory[entry + 1] = sizes[i]!;
  directory.writeUInt16LE(1, entry + 4);
  directory.writeUInt16LE(32, entry + 6);
  directory.writeUInt32LE(frame.length, entry + 8);
  directory.writeUInt32LE(offset, entry + 12);
  offset += frame.length;
}

await Promise.all([
  writeFile(new URL("favicon.ico", brand), Buffer.concat([directory, ...frames])),
  png(512).then(bytes => writeFile(new URL("icon.png", brand), bytes)),
  png(192).then(bytes => writeFile(new URL("icon-192.png", brand), bytes)),
  png(180, true).then(bytes => writeFile(new URL("apple-icon.png", brand), bytes)),
]);
