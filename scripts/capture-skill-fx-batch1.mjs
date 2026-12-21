/**
 * scripts/capture-skill-fx-batch1.mjs —— 技能特效 v3 第 1 批 · 时序截图采集
 *
 * 用途（交付单 §6.2 硬要求）：进真实游戏，触发技能后**按时间点截图**，用于
 *   ① 狂化：6s 窗口 0/25/50/75/95% 各一张，肉眼验证「内圈在缩」
 *   ② 提灯：0.06/0.26/0.50/0.75s 各一张，肉眼验证「波超出画框 + 屏边泛光」
 *
 * 为什么进真游戏而不是独立 canvas demo：
 *   要证明的是**派发点**（derivative-cast-bridge → fx-manager）与每帧驱动（updateRage）
 *   真的接上了，而不只是「某个纯函数画得对」。
 *   截图只取 <canvas> 元素 → DOM HUD 天然不入镜，等于自动满足 §9 盲测的「遮住 UI」。
 *
 * 时序精度做法（关键）：
 *   本机 Playwright 是软件 WebGL，实测 ~14fps，单次截图 ~2s —— 用 wall-clock `sleep`
 *   等时间点必然漂移（首版实测：目标 260ms 落到 2577ms）。
 *   故改为：**在页面内按 rAF 逐帧检查游戏时钟**，一到目标值立刻 `scene.pause()` 冻结，
 *   再截图（冻结帧不会被 2s 的截图耗时吃掉），完成后 resume。
 *   狂化窗口走场景时钟，pause 期间不流逝 → 6s 采集不会被截图耗时蚕食。
 *
 * 用法：node scripts/capture-skill-fx-batch1.mjs [baseURL] [outDir] [stamp]
 *   默认 http://localhost:5199 / production/official-v1/skill-fx-batch1-evidence / T14
 * 前置：另开 `npx vite --port 5199 --strictPort`（dev 模式才有 window.__BMV_GAME__）。
 */

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const BASE = process.argv[2] ?? 'http://localhost:5199';
const OUT = process.argv[3] ?? 'production/official-v1/skill-fx-batch1-evidence';
const STAMP = process.argv[4] ?? 'T14'; // 采集批次标记（文件名前缀，便于与报告对账）

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 触发一次衍生技（真实入口）：
 * applySelection（= 开局专武选择回调）→ setDerivativeController → tryCast → 结算 → applyResult。
 * 不直接调 FX 方法，避免「截图漂亮但其实没接上」。
 */
const cast = (exclusiveId) => {
  const game = window.__BMV_GAME__;
  const s = game.scene.getScene('Play');
  s.exclusiveRun.applySelection(exclusiveId);
  // 仅采集用：拉满血量，避免 6s 采集窗口内被小怪打死导致 run 结束（不动任何玩法数值）
  s.player.stats.maxHp = 1000000;
  s.player.stats.hp = 1000000;
  s.derivativeCast.tryCast();
  return performance.now();
};

/** 页面内逐帧等待目标状态 → 命中即 pause 冻结（返回命中时读到实际值） */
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
          remainMs: Math.round(s.rage.activeUntil * 1000 - s.time.now),
          rageActive: s.rage.active(s.time.now / 1000),
          waitMs: Math.round(performance.now() - t0),
        });
      };
      const tick = () => {
        if (kind === 'lanternT') {
          const t = s.fx.lanternT;
          if (t < 0) return done('already-ended');
          if (t >= target) return done('hit');
        } else if (kind === 'rageRemainMs') {
          if (s.rage.activeUntil * 1000 - s.time.now <= target) return done('hit');
        } else if (kind === 'rageEnded') {
          if (!s.rage.active(s.time.now / 1000)) return done('ended');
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

/** 读取「当前这一帧实际绘制所用」的状态（报告对账用，不是推测值） */
const lanternProbe = () => {
  const s = window.__BMV_GAME__.scene.getScene('Play');
  const fx = s.fx;
  return {
    lanternT: fx.lanternT < 0 ? -1 : Math.round(fx.lanternT),
    maxR: Math.round(fx.lanternMaxR),
    edges: fx.edgeFlashes.map((e) => ({ t: Math.round(e.t), ms: e.ms, peak: e.peak })),
    player: [Math.round(s.player.x), Math.round(s.player.y)],
    fps: Math.round(window.__BMV_GAME__.loop.actualFps),
  };
};

const rageProbe = () => {
  const s = window.__BMV_GAME__.scene.getScene('Play');
  const fx = s.fx;
  const remainMs = s.rage.activeUntil * 1000 - s.time.now;
  return {
    remainMs: Math.round(remainMs),
    drawnRemainPct: fx.rage ? Number(fx.rage.remainPct.toFixed(3)) : null,
    drawnAgeMs: fx.rage ? Math.round(fx.rage.ageMs) : null,
    rageActive: s.rage.active(s.time.now / 1000),
    player: [Math.round(s.player.x), Math.round(s.player.y)],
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

  // T14-capture-log.jsonl 的测量记录：只写 JSON 行，不带完结提示；路径用 / 便于跨环境对账。
  const push = (o) => {
    const rec = { ...o, file: path.relative('.', path.resolve(o.file)).split(path.sep).join('/') };
    records.push(rec);
    console.log(JSON.stringify(rec));
  };

  /** 冻结态下：读状态 → 全屏截图 + 玩家周围放大图 → 解冻 */
  async function shotFrozen(file, probe) {
    const state = await page.evaluate(probe);
    await page.locator('canvas').screenshot({ path: file });
    // 放大图：以玩家（相机跟随 → 画面中心）为中心的 560×400 裁切，
    // 让「内圈在缩」与「灯芯爆点」这种小尺度变化肉眼可验（全屏图里只有几十像素）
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

  await page.goto(`${BASE}/?smoke=1&qa=1`, { waitUntil: 'load' });
  await waitRunning(page);
  await page.evaluate(installFreeze);
  // 盲测口径（交付单 §9）要求「遮住 UI」：截图前把 DOM HUD 整层隐藏，
  // 否则 #ui-overlay 的 HP 条/技能图标会压在 canvas 上一起入镜。
  await page.addStyleTag({ content: '#ui-overlay{display:none !important}' });
  await sleep(500);

  /**
   * 每个采样点**重新施放一次**再冻结采样。
   * 为什么不是一次施放采多点：本机单张截图 ≈2s，而提灯全程只有 520ms、狂化 6s，
   * 「解冻 → 走到下一个采样点」的往返开销远超特效时长，一次性施放必然错过。
   * 重新施放不影响证据有效性：每个采样点仍是**真实派发点 + 真实每帧驱动**画出来的帧。
   * 施放前清 CD/输入锁（否则 20s CD / 100ms 防抖会把后续采样全部挡掉）。
   */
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

  // ───────── 提灯（艾德蒙 · 选左轮 → 破旧提灯技 dv_lantern_flash） ─────────
  for (const ms of [60, 260, 500, 750]) {
    const castAt = await recast('xw_revolver');
    const freeze = await page.evaluate((t) => window.__freeze('lanternT', t), ms);
    const file = path.join(OUT, `${STAMP}-lantern-${String(ms).padStart(3, '0')}ms.png`);
    const state = await shotFrozen(file, lanternProbe);
    push({ skill: 'lantern', targetMs: ms, castAt: Math.round(castAt), file, freeze, measured: state });
  }

  // ───────── 狂化（加尔文 · 选号角 → 血月狂化 dv_blood_rage） ─────────
  await page.evaluate(() => {
    window.__BMV_QA.setHero('hero_galvan');
    window.__BMV_GAME__.scene.getScene('Play').scene.restart();
  });
  await waitRunning(page);
  await page.evaluate(installFreeze); // restart 后重装（页面上下文未变，双保险）
  await sleep(700);
  for (const pct of [0, 25, 50, 75, 95]) {
    const targetRemainMs = (6000 * (100 - pct)) / 100;
    const castAt = await recast('xw_horn');
    const freeze = await page.evaluate((t) => window.__freeze('rageRemainMs', t), targetRemainMs);
    const file = path.join(OUT, `${STAMP}-rage-${String(pct).padStart(2, '0')}pct.png`);
    const state = await shotFrozen(file, rageProbe);
    push({ skill: 'rage', targetPct: pct, castAt: Math.round(castAt), file, freeze, measured: state });
  }
  // 结束后 0.5s 再抓一张：验证「rageUntil 归零 → 环移除，0.2s 淡出完不留残影」。
  // 先让它自然结束（不冻结），再等 0.4s（> outlineMs 200ms）让淡出走完，最后冻一帧取证。
  await page.evaluate(() => window.__freeze('rageEnded', 0)); // 命中即 pause
  await page.evaluate(resume);
  await sleep(400);
  const endFreeze = await page.evaluate(() => window.__freeze('pauseNow', 0));
  const endFile = path.join(OUT, `${STAMP}-rage-99-after-end.png`);
  const endState = await shotFrozen(endFile, rageProbe);
  push({ skill: 'rage', targetPct: 'after-end', file: endFile, freeze: endFreeze, measured: endState });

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
