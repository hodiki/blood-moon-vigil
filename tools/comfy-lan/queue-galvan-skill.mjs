/**
 * 加尔文技能姿势候选（Qwen-Image 2.1 编辑）——历史提示词留档。
 * 沿用出图时的原文，不改写、不自动执行。
 * 结果写入 characters/galvan/review/20261113-idle/skill/raw（不写 assets/frames）。
 *
 *   node tools/comfy-lan/queue-galvan-skill.mjs a1|a4|e1|e4 [seed]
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

const WHICH = (process.argv[2] || "a1").toLowerCase();
const SEED = Number(process.argv[3] || (WHICH === "a" ? 2026102301 : 2026102302));
const REF = path.join(root, "characters/galvan/review/20261113-idle/ref-galvan-alpha.png");
const OUT = path.join(root, "characters/galvan/review/20261113-idle/skill/raw");

const KEEP = [
  "Keep this exact character and costume: the same wolf head with tall upright pointed ears and a long muzzle,",
  "the same ash-grey fur and darker grey muzzle, the same small amber eyes, the same broad shoulders,",
  "the same olive-green wrapped short cape with its thin dark red trim, the same dark leather tunic and boots.",
  "He stays at the same three-quarter angle toward the viewer's right. Same flat cel-shaded rendering,",
  "hard edges, no outline stroke, plain near-black empty background, no floor, no scenery, no text. Nobody else in frame.",
].join(" ");

const POSES = {
  // A·M1 优化：扛肩 + 披风扬起 + 狼毛炸起
  a1: [
    "Change the pose and add the weapon; keep the character, costume and colours identical.",
    "THE WEAPON, and it must DOMINATE the frame: a two-handed burial great axe far larger than a hand axe.",
    "The haft is nearly as long as he is tall, wrapped in dark leather with iron bands; the head is enormous,",
    "its single blade as tall as his torso and as wide as his head, with a blunt square poll on the back",
    "and a short curved coffin hook under the blade. Cold grey steel with one thin dark red line on the cutting edge.",
    "The blade must NEVER point up at the sky: it faces OUTWARD or DOWN. Do not shrink the weapon.",
    "THE POSE: he roars with the axe shouldered. The haft runs diagonally from his left hip up across his chest",
    "to above his right shoulder, the huge axe head resting beyond that shoulder, blade facing outward and down.",
    "Both hands clamp the haft, the right hand high by his shoulder, the left low at his hip.",
    "His head is thrown back hard, muzzle lifted to the sky, jaws wide open showing fangs,",
    "his chest is thrust out and up, shoulders pulled back, the olive cape lifting and flaring outward behind him,",
    "the fur along his shoulders bristling, feet planted very wide, both knees bent, tail out for balance.",
    "A single flat dark blood-red ring lies on the ground under his feet with three short spikes rising from it.",
  ].join(" "),
  // A·M4 优化：低持横斧 + 披风扬起
  a4: [
    "Change the pose and add the weapon; keep the character, costume and colours identical.",
    "THE WEAPON, and it must DOMINATE the frame: a two-handed burial great axe far larger than a hand axe.",
    "The haft is nearly as long as he is tall, wrapped in dark leather with iron bands; the head is enormous,",
    "its single blade as tall as his torso and as wide as his head, with a blunt square poll on the back",
    "and a short curved coffin hook under the blade. Cold grey steel with one thin dark red line on the cutting edge.",
    "The blade must NEVER point up at the sky: it faces OUTWARD or DOWN. Do not shrink the weapon.",
    "THE POSE: he holds the axe low and across the front of his body, both hands on the haft, the weapon level at hip height,",
    "the huge axe head out to his right with its blade facing forward and down, arms extended down and slightly forward",
    "so the weight of the axe pulls his shoulders low and wide.",
    "His head is thrown back hard, muzzle lifted, jaws wide open showing fangs, chest thrust out,",
    "the olive cape lifting and flaring outward behind him, the fur along his shoulders bristling,",
    "feet planted very wide, both knees bent, tail out for balance.",
    "A single flat dark blood-red ring lies on the ground under his feet with three short spikes rising from it.",
  ].join(" "),
  // B 用：扛肩姿势但空手（待合成斧）
  e1: [
    "Change only the pose. He holds NO weapon: both hands are empty and closed as if they were gripping a long haft.",
    "The right hand is raised near his right shoulder, the left hand down at his left hip, as if a diagonal haft",
    "ran between them across his chest; his hands are shaped to that line but nothing is in them.",
    "His head is thrown back hard, muzzle lifted, jaws wide open showing fangs, chest thrust out,",
    "the olive cape lifting and flaring outward behind him, feet planted very wide, both knees bent.",
    "Do not draw any axe, haft, handle or weapon of any kind. No blood ring on the ground either.",
  ].join(" "),
  // B 用：低持姿势但空手
  e4: [
    "Change only the pose. He holds NO weapon: both hands are empty and closed as if gripping a horizontal haft",
    "at hip height in front of him, right hand further right, left hand further left, arms extended down and forward.",
    "His head is thrown back hard, muzzle lifted, jaws wide open showing fangs, chest thrust out,",
    "the olive cape lifting and flaring outward behind him, feet planted very wide, both knees bent.",
    "Do not draw any axe, haft, handle or weapon of any kind. No blood ring on the ground either.",
  ].join(" "),
};

const NEGATIVE = [
  "sword planted in the ground, sword resting upright, blade vertical in front of the feet,",
  "leaning on the sword, hands held at the chest, arms tucked in, standing upright,",
  "looking straight ahead, cropped feet, cropped head, extra person, floor, scenery, text, watermark,",
  "glowing trail, energy beam, light beam, bloom, lens flare, smoke, sparks, particles,",
  "motion blur, long exposure, double exposure, crucifix-like emblem on the visor",
].join(" ");

async function upload(filePath) {
  const fd = new FormData();
  fd.append("image", new Blob([fs.readFileSync(filePath)], { type: "image/png" }), path.basename(filePath));
  fd.append("overwrite", "true");
  const res = await fetch(`${base}/upload/image`, { method: "POST", body: fd });
  if (!res.ok) throw new Error(`upload ${res.status} ${await res.text()}`);
  return (await res.json()).name || path.basename(filePath);
}

function collectMedia(outputs) {
  const files = [];
  for (const id of Object.keys(outputs || {})) {
    for (const m of outputs[id]?.images || []) if (m.type !== "input") files.push(m);
  }
  return files;
}

async function waitHistory(promptId, timeoutSec) {
  const deadline = Date.now() + timeoutSec * 1000;
  while (Date.now() < deadline) {
    const res = await fetch(`${base}/history/${promptId}`);
    const body = await res.json();
    const item = body[promptId];
    if (item) {
      if (collectMedia(item.outputs).length) return item;
      const st = item.status || {};
      if (st.status_str === "error") throw new Error(JSON.stringify(st));
      if (st.completed) throw new Error("completed with no media");
    }
    await new Promise((ok) => setTimeout(ok, 4000));
  }
  throw new Error(`timeout ${promptId}`);
}

if (!POSES[WHICH]) throw new Error("expected one of: a1, a4, e1, e4");
fs.mkdirSync(OUT, { recursive: true });

const refName = await upload(REF);
await fetch(`${base}/free`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ unload_models: true, free_memory: true }),
}).catch(() => {});

const graph = {
  1: { class_type: "LoadImage", inputs: { image: refName } },
  2: { class_type: "UNETLoader", inputs: { unet_name: "qwen_image_2.1_int8_convrot.safetensors", weight_dtype: "default" } },
  3: { class_type: "CLIPLoader", inputs: { clip_name: "qwen3vl_8b_w4a8.safetensors", type: "qwen_image", device: "default" } },
  4: { class_type: "VAELoader", inputs: { vae_name: "qwen_image_2.1_vae_bf16.safetensors" } },
  5: { class_type: "QwenImage21Cache", inputs: { model: ["2", 0], device: "auto", dtype: "default" } },
  6: {
    class_type: "TextEncodeQwenImage21",
    inputs: {
      clip: ["3", 0], vae: ["4", 0], prompt: `${POSES[WHICH]} ${KEEP}`, negative_prompt: NEGATIVE,
      resolution: 0, "images.image_1": ["1", 0],
    },
  },
  7: {
    class_type: "KSampler",
    inputs: {
      model: ["5", 0], positive: ["6", 0], negative: ["6", 1], latent_image: ["6", 2],
      seed: SEED, steps: 40, cfg: 1, sampler_name: "euler", scheduler: "simple", denoise: 1,
    },
  },
  8: { class_type: "VAEDecode", inputs: { samples: ["7", 0], vae: ["4", 0] } },
  9: { class_type: "SaveImage", inputs: { images: ["8", 0], filename_prefix: `galvan_opt_${WHICH}_${SEED}` } },
};

const res = await fetch(`${base}/prompt`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ prompt: graph, client_id: "cass-held" }),
});
const queued = await res.json();
if (!res.ok || !queued.prompt_id) throw new Error(JSON.stringify(queued));
console.log("queued", WHICH, queued.prompt_id);

const history = await waitHistory(queued.prompt_id, 1800);
for (const m of collectMedia(history.outputs)) {
  const q = new URLSearchParams({ filename: m.filename, subfolder: m.subfolder || "", type: m.type || "output" });
  const r = await fetch(`${base}/view?${q}`);
  const dest = path.join(OUT, `${WHICH}-${SEED}.png`);
  fs.writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
  console.log("saved", dest);
}
