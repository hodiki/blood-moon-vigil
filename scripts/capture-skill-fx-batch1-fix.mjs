/**
 * scripts/capture-skill-fx-batch1-fix.mjs —— 技能特效 v3 第 1 批**修正批**时序截图采集
 *
 * 三组证据（NV-ENG-EXEC-37）：
 *   ① 狂化倒数环 · 5 个时间点（0/25/50/75/95%）—— 证明**环心落在脚底**、内圈仍在缩
 *   ② 狂化倒数环 · **加尔文(160 画布) vs 薇奥莱(128 画布)** 同款位对照 —— 证明两者环位一致
 *   ③ 提灯 · 260ms / 600ms —— 证明通屏波 + **敌头顶星眩**（260ms）/ 星眩与波均已消失（600ms）
 *
 * 采集口径与上一批（capture-skill-fx-batch1.mjs）完全一致：
 *   · 进**真游戏**（`?smoke=1&qa=1`）走真实派发链 applySelection → tryCast → applyResult；
 *   · 页面内按 rAF 逐帧看游戏时钟，命中目标值立刻 `scene.pause()` 冻结再截图
 *     （本机软件 WebGL 单张截图 ≈2s，wall-clock 等待必然漂移）；
 *   · 截图前隐藏 `#ui-overlay`（盲测「遮住 UI」口径）；
 *   · 每个采样点**重新施放**一次（解冻→下一个时间点的往返开销远大于特效时长）。
 *
 * 用法：node scripts/capture-skill-fx-batch1-fix.mjs [baseURL] [outDir] [stamp]
 * 前置：另开 `npx vite --port 5199 --strictPort`（dev 模式才有 window.__BMV_GAME__）。
 */

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const BASE = process.argv[2] ?? 'http://localhost:5199';
const OUT = process.argv[3] ?? 'production/official-v1/skill-fx-batch1-fix-evidence';
const STAMP = process.argv[4] ?? 'T37';

/** 与 src/fx/combat-display-scale.ts 的 PLAYER_FOOT_OFFSET 同值（脚本只用于对账断言，不参与绘制） */
const PLAYER_FOOT_OFFSET = 63.5;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 真实施放入口（与玩家按键同一条链；不做任何直接 FX 调用） */
const cast = (exclusiveId) => {
  const game = window.__BMV_GAME__;
  const s = game.scene.getScene('Play');
  s.exclusiveRun.applySelection(exclusiveId);
  s.player.stats.maxHp = 1000000; // 仅采集用：避免采样窗口内被打死（不动玩法数值）
  s.player.stats.hp = 1000000;
  s.derivativeCast.tryCast();
  return performance.now();
};

/** 页面内逐帧等待目标状态 → 命中即 pause 冻结 */
const installFreeze = () => {
  window.__freeze = (kind, target) =>
    new Promise((resolve) => {
      const game = window.__BMV_GAME__;
      const s = game.scene.getScene('Play');
      const t0 = performance.now();
      const done = (why) => {
        s.scene.pause();
        resolve({
          why,
          lanternT: s.fx.lanternT < 0 ? -1 : Math.round(s.fx.lanternT),
          rageRemainMs: Math.round(s.rage.activeUntil * 1000 - s.time.now),
          rageActive: s.rage.active(s.time.now / 1000),
          waitMs: Math.round(performance.now() - t0),
        });
      };
      const tick = () => {
        if (kind === 'lanternT') {
          const t = s.fx.lanternT;
          if (t < 0) return done('already-ended'); // 600ms 采样：时间轴已归零 = 目标态
          if (t >= target) return done('hit');
        } else if (kind === 'rageRemainMs') {
          if (s.rage.activeUntil * 1000 - s.time.now <= target) return done('hit');
        } else if (kind === 'pauseNow') {
          return done('pause');
        }
        if (performance.now() - t0 > 30000) return done('timeout');
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
};

const resume = () => window.__BMV_GAME__.scene.getScene('Play').scene.resume();

/**
 * 在玩家周围生成一撮**真敌**（走 spawner 正式口 `spawnRuntimeSummon`，不是手搓 sprite）：
 * 提灯星眩是「落在敌人身上」的反馈，没有敌就没有证据。环形撒点保证既在屏内、又不全叠在玩家身上。
 */
const spawnCrowd = (count) => {
  const s = window.__BMV_GAME__.scene.getScene('Play');
  const px = s.player.x;
  const py = s.player.y;
  let spawned = 0;
  for (let i = 0; i < count; i += 1) {
    const a = (i / count) * Math.PI * 2 + 0.37;
    const r = 90 + (i % 5) * 46; // 90~274px：全在波前（260ms 时半径≈500）之内
    const e = s.spawner.spawnRuntimeSummon('enemy_g1_1', px + Math.cos(a) * r, py + Math.sin(a) * r, null);
    if (e) spawned += 1;
  }
  return spawned;
};

/** 狂化对账探针：环心是否等于「地线」（y + 63.5），以及画布尺寸 */
const rageProbe = () => {
  const s = window.__BMV_GAME__.scene.getScene('Play');
  const fx = s.fx;
  const remainMs = s.rage.activeUntil * 1000 - s.time.now;
  return {
    remainMs: Math.round(remainMs),
    drawnRemainPct: fx.rage ? Number(fx.rage.remainPct.toFixed(3)) : null,
    drawnAgeMs: fx.rage ? Math.round(fx.rage.ageMs) : null,
    rageActive: s.rage.active(s.time.now / 1000),
    canvas: `${s.player.frame.width}x${s.player.frame.height}`,
    playerPos: [Math.round(s.player.x), Math.round(s.player.y)],
    ringPos: fx.rage ? [Math.round(fx.rage.x), Math.round(fx.rage.y)] : null,
    ringMinusPlayerY: fx.rage ? Number((fx.rage.y - s.player.y).toFixed(1)) : null,
    fps: Math.round(window.__BMV_GAME__.loop.actualFps),
  };
};

/** 提灯对账探针：波半径 / 星眩存活 / 眩晕敌数（真状态层口径） */
const lanternProbe = () => {
  const s = window.__BMV_GAME__.scene.getScene('Play');
  const fx = s.fx;
  const now = s.time.now / 1000;
  let stunned = 0;
  s.enemyPool.eachActive((e) => {
    const ccStun = e.cc && e.cc.stun && e.cc.stun.until > now;
    if (ccStun || e.stunnedUntil > now) stunned += 1;
  });
  return {
    lanternT: fx.lanternT < 0 ? -1 : Math.round(fx.lanternT),
    maxR: Math.round(fx.lanternMaxR),
    waveRNow: fx.lanternT < 0 ? null : Math.round((fx.lanternMaxR * Math.min(1, fx.lanternT / 520))),
    dazeSource: fx.lanternDaze ? 'present' : 'null',
    stunnedEnemies: stunned,
    edges: fx.edgeFlashes.map((e) => ({ t: Math.round(e.t), ms: e.ms })),
    fps: Math.round(window.__BMV_GAME__.loop.actualFps),
  };
};

async function waitRunning(page) {
  await page.waitForFunction(
    () => {
      const s = window.__BMV_GAME__?.scene?.getScene('Play');
      return Boolean(s && s.player?.active && s.state?.get?.() === 'RUNNING');
    },
    undefined,
    { timeout: 20_000 },
  );
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errs = [];
  const records = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errs.push(`[console.error] ${m.text()}`);
  });
  page.on('pageerror', (e) => errs.push(`[pageerror] ${String(e)}`));

  // T37-capture-log.jsonl 的测量记录，便于冻结帧、报告与实际图片逐条对账。
  // 说明记录（无图片文件）原样保留，不能当成路径解析。
  const push = (o) => {
    const file = typeof o.file === 'string' ? path.relative('.', path.resolve(o.file)).split(path.sep).join('/') : o.file;
    const rec = { ...o, file };
    records.push(rec);
    console.log(JSON.stringify(rec));
  };

  /** 冻结态下：读状态 → 全屏图 + 以玩家为中心的 1:1 放大图 → 解冻 */
  async function shotFrozen(file, probe) {
    const state = await page.evaluate(probe);
    await page.locator('canvas').screenshot({ path: file });
    const box = await page.locator('canvas').boundingBox();
    if (box) {
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;
      await page.screenshot({
        path: file.replace(/\.png$/, '-zoom.png'),
        clip: { x: Math.max(0, cx - 280), y: Math.max(0, cy - 200), width: 560, height: 400 },
      });
    }
    await page.evaluate(resume);
    return state;
  }

  const recast = async (exclusiveId) => {
    await page.evaluate((id) => {
      const s = window.__BMV_GAME__.scene.getScene('Play');
      s.derivativeController.cdRemaining = 0;
      s.derivativeController.lastCastAt = -Infinity;
      if (s.derivativeController.charge) s.derivativeController.cancelCharge();
      return id;
    }, exclusiveId);
    return page.evaluate(cast, exclusiveId);
  };

  const restartAs = async (heroId) => {
    await page.evaluate((id) => {
      window.__BMV_QA.setHero(id);
      window.__BMV_GAME__.scene.getScene('Play').scene.restart();
    }, heroId);
    await waitRunning(page);
    await page.evaluate(installFreeze); // restart 后重装（页面上下文未变，双保险）
    await sleep(700);
  };

  await page.goto(`${BASE}/?smoke=1&qa=1`, { waitUntil: 'load' });
  await waitRunning(page);
  await page.evaluate(installFreeze);
  await page.addStyleTag({ content: '#ui-overlay{display:none !important}' });
  await sleep(500);

  // ───────── ① 狂化 5 个时间点（加尔文 · 选号角 → dv_blood_rage）─────────
  await restartAs('hero_galvan');
  for (const pct of [0, 25, 50, 75, 95]) {
    const targetRemainMs = (6000 * (100 - pct)) / 100;
    await recast('xw_horn');
    const freeze = await page.evaluate((t) => window.__freeze('rageRemainMs', t), targetRemainMs);
    const file = path.join(OUT, `${STAMP}-rage-galvan-${String(pct).padStart(2, '0')}pct.png`);
    const state = await shotFrozen(file, rageProbe);
    push({ group: 'rage-timeline', hero: 'hero_galvan', targetPct: pct, file, freeze, measured: state });
  }

  // ───────── ② 加尔文(160) vs 薇奥莱(128) 同款位对照（同为 50% 剩余）─────────
  // 薇奥莱本命是圣铃/轮刃，选号角属跨角色路径 —— 只为「同款位对照」取证：
  // EXCLUSIVE_TO_DERIVATIVE 是角色无关映射（xw_horn → dv_blood_rage），衍生技照常装配。
  await restartAs('hero_violet');
  await recast('xw_horn');
  const violaFreeze = await page.evaluate(() => window.__freeze('rageRemainMs', 3000));
  const violaFile = path.join(OUT, `${STAMP}-rage-violet-128canvas-50pct.png`);
  const violaState = await shotFrozen(violaFile, rageProbe);
  push({ group: 'rage-canvas-compare', hero: 'hero_violet', targetPct: 50, file: violaFile, freeze: violaFreeze, measured: violaState });
  push({ note: '加尔文 50% 图见 rage-timeline 组 rage-galvan-50pct（同 50% 剩余）', footOffsetPx: PLAYER_FOOT_OFFSET });

  // ───────── ③ 提灯（艾德蒙 · 选左轮 → dv_lantern_flash；先撒一撮真敌）─────────
  await restartAs('hero_edmund');
  for (const ms of [260, 600]) {
    const spawned = await page.evaluate(spawnCrowd, 48);
    await sleep(300); // 让这撮敌各就各位（朝向玩家走两步）
    await recast('xw_revolver');
    const freeze = await page.evaluate((t) => window.__freeze('lanternT', t), ms);
    const file = path.join(OUT, `${STAMP}-lantern-crowd-${String(ms).padStart(3, '0')}ms.png`);
    const state = await shotFrozen(file, lanternProbe);
    push({ group: 'lantern-daze', targetMs: ms, spawned, file, freeze, measured: state });
  }

  if (records.length) {
    await writeFile(path.join(OUT, `${STAMP}-capture-log.jsonl`), records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  }
  if (errs.length) console.log('PAGE_ERRORS:', JSON.stringify(errs, null, 2));
  await browser.close();
  console.log(`\nDONE → ${OUT}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
