import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { placeFrame } from './box-knight.mjs';
import { readRgba, writeRgba } from './read-png.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scheme-c-box-knight-'));
try {
  const src = path.join(dir, 'input.png');
  const rgba = new Uint8Array(64 * 64 * 4);
  for (let y = 4; y < 52; y++) {
    for (let x = 10; x < 20; x++) {
      const i = (y * 64 + x) * 4;
      rgba[i] = 180;
      rgba[i + 1] = 120;
      rgba[i + 2] = 80;
      rgba[i + 3] = 255;
    }
  }
  await writeRgba(src, Buffer.from(rgba), 64, 64);

  const out = path.join(dir, 'output.png');
  const info = await placeFrame(src, out, 1, { box: 160, foot: 159 });
  const rs = await readRgba(out);
  assert.deepEqual([rs.width, rs.height], [160, 160]);
  assert.deepEqual([info.w, info.h, info.top, info.foot], [10, 48, 112, 159]);

  let mn = Infinity;
  let mx = -1;
  for (let y = 0; y < rs.height; y++) {
    for (let x = 0; x < rs.width; x++) {
      if (rs.rgba[(y * rs.width + x) * 4 + 3] < 8) continue;
      mn = Math.min(mn, x);
      mx = Math.max(mx, x);
    }
  }
  assert.ok(
    Math.abs((mn + mx) / 2 - 80) <= 0.5,
    `160 画布应以 x=80 对齐，实际内容横向中心为 ${(mn + mx) / 2}`,
  );
  console.log('ok: custom canvas centers horizontally and pins the foot');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
