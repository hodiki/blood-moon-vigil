/**
 * 加尔文 idle 候选生成（Qwen-Image 2.1）——历史提示词留档。
 * 沿用出图时的原文（含从同类脚本带来的 NEGATIVE），不改写、不自动执行。
 * 结果写入 characters/galvan/review/20261113-idle/raw（不写 assets/frames）。
 *
 *   node tools/comfy-lan/queue-galvan-idle.mjs [seed ...]
 *
 * 前置：本地 tools/comfy-lan/incoming/handshake.json（不入库）；仅归档，不重跑 GPU。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const handshake = JSON.parse(fs.readFileSync(path.join(here, "incoming/handshake.json"), "utf8"));
const base = String(handshake.gpu.url).replace(/\/$/, "");

const OUT = path.join(root, "characters/galvan/review/20261113-idle/raw");
const W = 832;
const H = 1344;
const TIMEOUT_S = 2400;

const GALVAN = [
  "Full body character reference of one standing wolf-headed warrior: an upright bipedal wolf man, never a quadruped.",
  "He is a man's body with a wolf's head: two legs, two arms, broad shoulders, thick chest, heavy hands;",
  "the head is a wolf's head with a long muzzle and tall upright pointed ears, ash-grey fur, a darker grey muzzle,",
  "and small bright amber eyes. His head is turned a little toward the viewer's right and tilted slightly down,",
  "so the length of the muzzle reads clearly in near-profile while both ears stay upright and separated.",
  "He must look feral and lean-wild, never like a friendly domestic dog, never a cute mascot face.",
  "CLOTHING: an olive-green wrapped short cape that covers only his shoulders and back and stops above the knee,",
  "clasped at the throat so it wraps the body close; a single narrow band of deep dark red trim runs along its edge.",
  "Under the cape he wears a plain dark leather tunic and trousers, with a broad belt and heavy boots.",
  "The cape is a short wrapped cloak, NOT a long open tattered cloak, NOT a poncho, NOT a tent that hides his shape;",
  "his arms are free and his silhouette stays narrow at the hips and wide at the shoulders.",
  "COLOURS: olive green cloak, ash grey fur, dark grey muzzle, amber eyes, dark red ONLY as the thin trim line.",
  "No full-body red, no red clothing, no armour plates, no weapon in his hands.",
  "POSE: standing at ease, three-quarter toward the viewer's right, weight even on both feet, arms hanging.",
  "PROPORTION: tall and broad-shouldered, about eight heads, clearly heavier through the shoulders than a normal man.",
  "STYLE: flat cel-shaded illustration in fantasy game concept-art language, hard edges, no outline stroke,",
  "each surface carries one hard-edged shadow shape. Plain near-black empty background, no floor, no scenery,",
  "no text, no watermark, no other person.",
].join(" ");

const PROMPT = GALVAN;

const NEGATIVE = [
  "white skirt, black bodice, drop waist, seam at the waist, belt, cummerbund,",
  "hood, coif, wimple, nun habit, veil covering the face, black veil,",
  "cross, crucifix, rosary, halo, floor-length veil,",
  "black stockings, sheer stockings, bare legs, shorts, trousers, floor-length skirt,",
  "A-line skirt, apron, corset, lingerie, ombre, gradient at the waist, faded hem,",
  "big head, chibi, short legs, narrow hips, boyish figure, plastic skin, doll skin,",
  "smiling, glossy latex, leather shine, background scenery, floor, text, watermark, stray dot",
].join(" ");

const CLI_SEEDS = process.argv.slice(2).filter((a) => /^\d+$/.test(a)).map(Number);
const JOBS = (CLI_SEEDS.length ? CLI_SEEDS : [2026110516, 2026110517, 2026110518]).map((seed) => ({ seed }));

function assertNotFrames(dest) {
  if (dest.replace(/\\/g, "/").includes("/assets/frames/")) throw new Error("拒绝写入 assets/frames/");
}

async function getJson(url, timeoutMs) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    const text = await res.text();
    try {
      return { ok: res.ok, status: res.status, body: JSON.parse(text) };
    } catch {
      return { ok: res.ok, status: res.status, body: text };
    }
  } finally {
    clearTimeout(t);
  }
}

function collectMedia(outputs) {
  const files = [];
  for (const id of Object.keys(outputs || {})) {
    for (const img of outputs[id]?.images || []) if (img.type !== "input") files.push(img);
  }
  return files;
}

async function waitHistory(promptId, timeoutSec) {
  const deadline = Date.now() + timeoutSec * 1000;
  while (Date.now() < deadline) {
    const r = await getJson(`${base}/history/${promptId}`, 15000);
    const item = r.ok && r.body && r.body[promptId];
    if (item) {
      if (collectMedia(item.outputs).length) return item;
      const status = item.status || {};
      if (status.status_str === "error") throw new Error(`${promptId} error ${JSON.stringify(status)}`);
      if (status.completed) throw new Error(`${promptId} completed with no media`);
    }
    await new Promise((ok) => setTimeout(ok, 5000));
  }
  throw new Error(`timeout ${promptId}`);
}

function qwenGraph(seed) {
  return {
    2: { class_type: "UNETLoader", inputs: { unet_name: "qwen_image_2.1_int8_convrot.safetensors", weight_dtype: "default" } },
    3: { class_type: "CLIPLoader", inputs: { clip_name: "qwen3vl_8b_w4a8.safetensors", type: "qwen_image", device: "default" } },
    4: { class_type: "VAELoader", inputs: { vae_name: "qwen_image_2.1_vae_bf16.safetensors" } },
    5: { class_type: "QwenImage21Cache", inputs: { model: ["2", 0], device: "auto", dtype: "default" } },
    6: {
      class_type: "TextEncodeQwenImage21",
      inputs: { clip: ["3", 0], vae: ["4", 0], prompt: PROMPT, negative_prompt: NEGATIVE, resolution: 1024 },
    },
    7: { class_type: "EmptyLatentImage", inputs: { width: W, height: H, batch_size: 1 } },
    8: {
      class_type: "KSampler",
      inputs: {
        model: ["5", 0], positive: ["6", 0], negative: ["6", 1], latent_image: ["7", 0],
        seed, steps: 40, cfg: 1, sampler_name: "euler", scheduler: "simple", denoise: 1,
      },
    },
    9: { class_type: "VAEDecode", inputs: { samples: ["8", 0], vae: ["4", 0] } },
    10: { class_type: "SaveImage", inputs: { images: ["9", 0], filename_prefix: `galvan_idle_${seed}` } },
  };
}

assertNotFrames(OUT);
fs.mkdirSync(OUT, { recursive: true });

await fetch(`${base}/free`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ unload_models: true, free_memory: true }),
}).catch(() => {});

for (const job of JOBS) {
  const t0 = Date.now();
  const res = await fetch(`${base}/prompt`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: qwenGraph(job.seed), client_id: "nun-figure-v3" }),
  });
  if (!res.ok) throw new Error(`prompt ${res.status} ${await res.text()}`);
  const { prompt_id: promptId } = await res.json();
  console.log(`qwen-v3 seed ${job.seed} queued ${promptId}`);
  const history = await waitHistory(promptId, TIMEOUT_S);
  for (const img of collectMedia(history.outputs)) {
    const q = new URLSearchParams({ filename: img.filename, subfolder: img.subfolder || "", type: img.type || "output" });
    const r = await fetch(`${base}/view?${q}`);
    const dest = path.join(OUT, `qwen-v3-${job.seed}.png`);
    fs.writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
    console.log(`saved ${dest} (${Math.round((Date.now() - t0) / 1000)}s)`);
  }
}
console.log("ALL DONE");
