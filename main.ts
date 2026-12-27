// Last-Line Deduper.
//
// Reads the single /input/<id>.in file (or $MAKEFUN_INPUT_DIR under
// grade-local) and writes /output/<id>.out holding one copy of each
// distinct line: the copy at its last occurrence, kept lines in the
// order of those last places. Lines end only at LF; comparison is
// byte-exact (no trimming, no case folding, no decoding, so a BOM
// or any other multi-byte sequence is just bytes).
//
// Method: walk the raw bytes from the end backwards, hashing each
// line as it is met. An open-addressing table remembers the lines
// already met (that is, lines whose last occurrence is further
// down); a line found there is a duplicate and is dropped, a line
// not found is kept. Kept lines are compacted in place against the
// end of the buffer: the write position never passes the read
// position, so unscanned input is never overwritten, and the table
// points at the compacted copy of each kept line, which later
// (earlier) lines are compared against byte for byte. A hash match
// alone never drops a line: the stored copy must match in every
// byte and be followed by LF, which also proves the lengths agree.
const fs = require("fs");
const path = require("path");

const inputDir = process.env.MAKEFUN_INPUT_DIR || "/input";
const outputDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";

const names = fs.readdirSync(inputDir).filter((n) => n.endsWith(".in"));
if (names.length !== 1) {
  throw new Error("expected exactly one .in file, found " + names.length);
}
const id = names[0].slice(0, -3);
let data = fs.readFileSync(path.join(inputDir, names[0]));
// The brief promises a final LF; if one is ever missing, append it
// so the last line is still a line and is written back with its LF.
if (data.length > 0 && data[data.length - 1] !== 10) {
  data = Buffer.concat([data, Buffer.from([10])]);
}
const n = data.length;

// Table capacity: a power of two near a tenth of the byte count,
// doubled (with a rehash from the stored hashes) whenever the load
// factor passes 0.7. Starting small keeps the table in cache on
// the common shapes -- a few megabytes holding a few hundred
// thousand distinct short lines -- while the growth rule keeps
// probing short however many distinct lines a file turns out to
// hold, and the table can never fill up.
let cap = 1024;
while (cap < n / 10) cap *= 2;
let mask = cap - 1;
let hashes = new Int32Array(cap);
let starts = new Int32Array(cap); // compacted start + 1; 0 = empty
let kept = 0;

let writeEnd = n; // kept lines occupy data[writeEnd..n)
let end = n; // current line is data[start..end), LF at end if present
let hash = 0x811c9dc5 | 0;

for (let i = n - 1; i >= -1; i--) {
  const b = i >= 0 ? data[i] : 10;
  if (b !== 10) {
    hash = Math.imul(hash ^ b, 0x01000193);
    continue;
  }
  // Line data[i + 1..end) is complete (the final LF of the file
  // closes an empty span, which is not a line).
  const start = i + 1;
  const len = end - start;
  if (len > 0 || end !== n) {
    const h = (hash ^ len) | 0;
    // Fold the high bits down for the slot: the low bits of a
    // short line's hash are its least mixed.
    let slot = (h ^ (h >>> 11)) & mask;
    for (;;) {
      const stored = starts[slot];
      if (stored === 0) {
        // First time met from the end: this is the last occurrence.
        // Compact the line (with its LF) against writeEnd and
        // remember where the copy landed. Short lines copy faster
        // byte by byte than through a copyWithin call; long ones
        // go the other way.
        const dest = writeEnd - len - 1;
        if (dest !== start) {
          if (len < 32) {
            for (let j = len; j >= 0; j--) data[dest + j] = data[start + j];
          } else {
            data.copyWithin(dest, start, end + 1);
          }
        }
        writeEnd = dest;
        starts[slot] = dest + 1;
        hashes[slot] = h;
        kept++;
        if (kept > cap * 0.7) {
          const oldHashes = hashes;
          const oldStarts = starts;
          const oldCap = cap;
          cap *= 2;
          mask = cap - 1;
          hashes = new Int32Array(cap);
          starts = new Int32Array(cap);
          for (let k = 0; k < oldCap; k++) {
            const s = oldStarts[k];
            if (s !== 0) {
              const oh = oldHashes[k];
              let ns = (oh ^ (oh >>> 11)) & mask;
              while (starts[ns] !== 0) ns = (ns + 1) & mask;
              starts[ns] = s;
              hashes[ns] = oh;
            }
          }
        }
        break;
      }
      if (hashes[slot] === h) {
        const s = stored - 1;
        let same = data[s + len] === 10;
        for (let j = 0; same && j < len; j++) {
          if (data[s + j] !== data[start + j]) same = false;
        }
        if (same) break; // duplicate of a later line: drop it
      }
      slot = (slot + 1) & mask;
    }
  }
  end = i;
  hash = 0x811c9dc5 | 0;
}

fs.mkdirSync(outputDir, { recursive: true });
fs.writeFileSync(path.join(outputDir, id + ".out"), data.subarray(writeEnd, n));
