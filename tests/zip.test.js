// The zip reader: an archive written by Python's zipfile, archives built
// here with stored and deflated entries, and every rejection path.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import {
  MAX_ENTRY_BYTES,
  ZipError,
  crc32,
  inflateRaw,
  listZip,
  readZipEntry,
} from "../src/core/zip.js";
import { MAX_ZIP_TEXT_BYTES, VirtualFs, addZip, packageName } from "../src/core/vfs.js";
import { loadModel } from "../src/core/model.js";

/**
 * Build a zip with a minimal writer (local headers + central directory).
 * @param {{ name: string, data: Uint8Array, method?: 0 | 8, flags?: number, crc?: number, size?: number }[]} files
 *   size: what the archive says the entry holds, when that is not the truth
 * @param {{ comment?: string, zip64?: boolean, disk?: number }} [opts]
 */
function makeZip(files, opts = {}) {
  /** @type {Buffer[]} */
  const parts = [];
  /** @type {Buffer[]} */
  const central = [];
  let offset = 0;
  for (const f of files) {
    const method = f.method ?? 8;
    const body = method === 8 ? deflateRawSync(f.data) : Buffer.from(f.data);
    const name = Buffer.from(f.name);
    const crc = f.crc ?? crc32(f.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(f.flags ?? 0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(f.size ?? f.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(f.flags ?? 0, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(f.size ?? f.data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, name);
    parts.push(local, name, body);
    offset += 30 + name.length + body.length;
  }
  const cdBuf = Buffer.concat(central);
  const comment = Buffer.from(opts.comment ?? "");
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(opts.disk ?? 0, 4);
  end.writeUInt16LE(opts.zip64 ? 0xffff : files.length, 8);
  end.writeUInt16LE(opts.zip64 ? 0xffff : files.length, 10);
  end.writeUInt32LE(cdBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(comment.length, 20);
  return new Uint8Array(Buffer.concat([...parts, cdBuf, end, comment]));
}

const enc = (/** @type {string} */ s) => new TextEncoder().encode(s);
const dec = (/** @type {Uint8Array} */ b) => new TextDecoder().decode(b);

test("CRC-32 matches the standard check value", () => {
  assert.equal(crc32(enc("123456789")), 0xcbf43926);
  assert.equal(crc32(new Uint8Array(0)), 0);
});

test("reads an archive written by Python's zipfile (stored, deflate, directory)", async () => {
  const buf = new Uint8Array(readFileSync(new URL("fixtures/description.zip", import.meta.url)));
  const entries = listZip(buf);
  assert.deepEqual(
    entries.map((e) => [e.name, e.method, e.directory]),
    [
      ["zip_demo/", 0, true],
      ["zip_demo/package.xml", 8, false],
      ["zip_demo/urdf/robot.urdf.xacro", 8, false],
      ["zip_demo/meshes/cube.stl", 0, false],
    ],
  );
  const pkg = dec(await readZipEntry(buf, entries[1]));
  assert.match(pkg, /<name>zip_demo<\/name>/);
  const stl = dec(await readZipEntry(buf, entries[3]));
  assert.match(stl, /^solid cube/);
});

test("a dropped zip becomes a file system: package found, xacro expanded, mesh resolved", async () => {
  const buf = new Uint8Array(readFileSync(new URL("fixtures/description.zip", import.meta.url)));
  const fs = new VirtualFs();
  assert.equal(await addZip(fs, buf), 3);
  assert.equal(fs.findPackage("zip_demo"), "/zip_demo");
  assert.deepEqual(fs.candidates(), ["/zip_demo/urdf/robot.urdf.xacro"]);
  const m = loadModel(fs, "/zip_demo/urdf/robot.urdf.xacro");
  assert.equal(m.error, null);
  assert.equal(m.meshes[0].resolved, "/zip_demo/meshes/cube.stl");
  const bytes = await fs.readBinary("/zip_demo/meshes/cube.stl");
  assert.match(dec(/** @type {Uint8Array} */ (bytes)), /endsolid/);
});

test("archives built here: comment, both methods, non-ASCII names", async () => {
  const data = enc("x".repeat(1000));
  const buf = makeZip(
    [
      { name: "a/stored.txt", data: enc("plain"), method: 0 },
      { name: "a/über.urdf", data },
    ],
    { comment: "made by a test" },
  );
  const [a, b] = listZip(buf);
  assert.equal(dec(await readZipEntry(buf, a)), "plain");
  assert.equal(b.name, "a/über.urdf");
  assert.ok(b.compressedSize < 100);
  assert.equal((await readZipEntry(buf, b)).length, 1000);
});

test("rejects what it cannot read, with a reason", async () => {
  assert.throws(() => listZip(enc("not a zip at all, just text")), /not a zip file/);
  assert.throws(() => listZip(makeZip([{ name: "a", data: enc("x") }], { zip64: true })), /ZIP64/);
  assert.throws(() => listZip(makeZip([{ name: "a", data: enc("x") }], { disk: 1 })), /multi-disk/);
  assert.throws(() => listZip(makeZip([{ name: "a", data: enc("x"), flags: 1 }])), /encrypted/);
  const badCrc = makeZip([{ name: "a", data: enc("x"), crc: 1 }]);
  await assert.rejects(readZipEntry(badCrc, listZip(badCrc)[0]), /CRC-32 mismatch/);
  const lzma = makeZip([{ name: "a", data: enc("x"), method: 0 }]);
  const e = { ...listZip(lzma)[0], method: 14 };
  await assert.rejects(readZipEntry(lzma, e), /method 14 is not supported/);
  await assert.rejects(readZipEntry(lzma, { ...listZip(lzma)[0], size: 5 }), /size 1 != 5/);
  await assert.rejects(readZipEntry(lzma, { ...listZip(lzma)[0], offset: 3 }), /bad local header/);
  await assert.rejects(
    readZipEntry(lzma, { ...listZip(lzma)[0], compressedSize: 9999 }),
    /truncated/,
  );
  const broken = makeZip([{ name: "a", data: enc("x") }]);
  const cdStart = broken.length - 22 - 47;
  broken[cdStart] = 0;
  assert.throws(() => listZip(broken), /bad central directory entry/);
  const outOfRange = makeZip([{ name: "a", data: enc("x") }]);
  new DataView(outOfRange.buffer).setUint32(outOfRange.length - 6, 999999, true);
  assert.throws(() => listZip(outOfRange), /out of range/);
  await assert.rejects(inflateRaw(new Uint8Array([0xff, 0xff, 0xff])), ZipError);
});

test("an entry is not inflated beyond the size the archive gives, or beyond the limit", async () => {
  // 64 MB of zeros in 62 kB of deflate, in an entry that says it holds 10 bytes.
  const zeros = new Uint8Array(64 * 1024 * 1024);
  const bomb = makeZip([{ name: "a/robot.urdf", data: zeros, size: 10 }]);
  assert.ok(bomb.length < 100000, `${bomb.length} bytes`);
  const [e] = listZip(bomb);
  assert.equal(e.size, 10);
  await assert.rejects(
    readZipEntry(bomb, e),
    (err) =>
      err instanceof ZipError &&
      /^a\/robot\.urdf: more data than the 10 bytes the archive gives for it$/.test(err.message),
  );
  // The same archive dropped on the page: refused, and nothing of it is kept.
  const fs = new VirtualFs();
  await assert.rejects(addZip(fs, bomb), /more data than the 10 bytes/);
  assert.deepEqual(fs.listFiles(), []);
  // An entry that says the truth about a size above the limit is refused before it is read.
  await assert.rejects(
    readZipEntry(bomb, { ...e, size: MAX_ENTRY_BYTES + 1 }),
    /a\/robot\.urdf: 536870913 bytes, more than the 536870912 that are read/,
  );
  await assert.rejects(readZipEntry(bomb, { ...e, size: 2000 }, 1999), /more than the 1999/);
  // Stored entries too.
  const stored = makeZip([{ name: "s.bin", data: enc("x".repeat(100)), method: 0 }]);
  await assert.rejects(readZipEntry(stored, listZip(stored)[0], 99), /100 bytes, more than the 99/);
  assert.equal((await readZipEntry(stored, listZip(stored)[0], 100)).length, 100);
  // inflateRaw itself: the limit is the last byte that may come out.
  const small = makeZip([{ name: "t.txt", data: enc("y".repeat(1000)) }]);
  const se = listZip(small)[0];
  const raw = small.subarray(30 + 5, 30 + 5 + se.compressedSize);
  assert.equal((await inflateRaw(raw, 1000)).length, 1000);
  assert.equal((await inflateRaw(raw)).length, 1000);
  await assert.rejects(inflateRaw(raw, 999), /more data than the 999 bytes/);
  // An entry whose header would lie beyond the file is a corrupt archive, not a crash.
  for (const offset of [small.length, small.length - 3, 0xffffffff])
    await assert.rejects(
      readZipEntry(small, { ...se, offset }),
      (err) => err instanceof ZipError && /bad local header/.test(err.message),
    );
});

test("an archive of more text than is read is refused before any of it is inflated", async () => {
  // Three files that say 100 MiB each: 300 MiB of text, above the 256 MiB that are read.
  const each = 100 * 1024 * 1024;
  const files = ["a.xacro", "b.urdf", "c.yaml"].map((name) => ({
    name: `pkg/${name}`,
    data: enc("<robot/>"),
    size: each,
  }));
  const big = makeZip(files);
  const fs = new VirtualFs();
  await assert.rejects(
    addZip(fs, big),
    (err) =>
      err instanceof ZipError &&
      err.message ===
        `the archive holds ${3 * each} bytes of text files (xacro, URDF, YAML, ...), more than the ${MAX_ZIP_TEXT_BYTES} that are read`,
  );
  assert.deepEqual(fs.listFiles(), []);
  // Meshes are not text: they are read one at a time, when they are shown.
  const meshes = makeZip([
    { name: "pkg/package.xml", data: enc("<package><name>pkg</name></package>") },
    { name: "pkg/meshes/a.stl", data: enc("solid"), size: each, method: 0 },
    { name: "pkg/meshes/b.stl", data: enc("solid"), size: each, method: 0 },
    { name: "pkg/meshes/c.stl", data: enc("solid"), size: each, method: 0 },
  ]);
  const fs2 = new VirtualFs();
  assert.equal(await addZip(fs2, meshes), 4);
  assert.equal(fs2.findPackage("pkg"), "/pkg");
  await assert.rejects(
    /** @type {Promise<unknown>} */ (fs2.readBinary("/pkg/meshes/a.stl")),
    /size 5 != 104857600/,
  );
});

test("package names and candidates on text made to be slow: one pass, whatever the text", () => {
  // 160 kB of each of these took 8.6 s and 3.8 s; 4 MB would have taken hours.
  const n = 4 * 1024 * 1024;
  let t0 = performance.now();
  assert.equal(packageName("<!--".repeat(n / 4)), null);
  assert.equal(packageName("<!--".repeat(n / 4) + "<name>late</name>"), "late");
  assert.equal(packageName("<!-- <name>no</name> -->".repeat(n / 24) + "<name>yes</name>"), "yes");
  assert.ok(performance.now() - t0 < 5000, `${performance.now() - t0} ms`);
  const fs = new VirtualFs();
  fs.addText("/p/urdf/slow.urdf", "<robot ".repeat(n / 7) + " name");
  fs.addText("/p/urdf/late.urdf", "<robot>".repeat(63) + '<robot name="r">');
  fs.addText("/p/urdf/too_late.urdf", "<robot>".repeat(64) + '<robot name="r">');
  fs.addText("/p/urdf/long_tag.urdf", `<robot ${" ".repeat(5000)}name="r">`);
  fs.addText(
    "/p/urdf/plain.urdf",
    '<?xml version="1.0"?>\n<!-- a <robot> -->\n<robot\n  name = "r">',
  );
  fs.addText("/p/urdf/robots.urdf", '<robots name="r">');
  fs.addText("/p/urdf/rename.urdf", '<robot rename="r">');
  t0 = performance.now();
  // Named robots first (in name order), then the others.
  assert.deepEqual(fs.candidates(), [
    "/p/urdf/late.urdf",
    "/p/urdf/plain.urdf",
    "/p/urdf/long_tag.urdf",
    "/p/urdf/rename.urdf",
    "/p/urdf/robots.urdf",
    "/p/urdf/slow.urdf",
    "/p/urdf/too_late.urdf",
  ]);
  assert.ok(performance.now() - t0 < 5000, `${performance.now() - t0} ms`);
  // What the comments of a package.xml hide stays hidden; one that does not end hides nothing.
  assert.equal(packageName("<package><!-- <name>old</name> --><name>new</name></package>"), "new");
  assert.equal(packageName("<package><!-- <name>kept</name></package>"), "kept");
  assert.equal(packageName("<package><!----><name>a</name><!-- --></package>"), "a");
  assert.equal(packageName("<package><!--->--><name>b</name></package>"), "b");
});
