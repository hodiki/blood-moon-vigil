/**
 * fx/skill-fx-math.ts —— 技能特效几何/时间插值（纯函数，可单测）
 *
 * 来源：`design/art-bible/dev-handoff-skill-fx-v1.md`（技能特效 v3）
 *   §2 破旧提灯技：灯芯爆点 / 通屏波 / 屏边泛光 / 弹巢补满
 *   §5 血月狂化：贴地倒数环 / 开场爆发 / 身体描边 / 击杀吸回
 *
 * 与 gameplay 数学分离（同 `fx-math.ts` 纪律）：本模块只产出**视觉几何与时间曲线**，
 * 不触碰任何判定/伤害/GDD 数值。所有数值一律读 `FX.SKILL_FX_LANTERN` / `FX.SKILL_FX_RAGE`
 * 常量（交付单 §2 通用纪律 3：FX 代码零魔数）。
 *
 * 为什么单独抽纯函数：交付单 §9 的盲测硬指标是「看得出内圈在缩」，
 * 而收缩曲线一旦写进渲染循环就只能靠肉眼验；抽出来即可断言
 * 「0% → 72px / 50% → 36px / 95% → 3.6px」，回归时不靠截图猜。
 */

import { FX } from '@/config/balance';

const LANTERN = FX.SKILL_FX_LANTERN;
const RAGE = FX.SKILL_FX_RAGE;

/** 钳到 [0,1]（NaN 视为 0，避免上游时钟抖动把图形画到 NaN 坐标；±Infinity 走正常钳制） */
export function clamp01(v: number): number {
  if (Number.isNaN(v)) return 0;
  if (v < 0) return 0;
  return v > 1 ? 1 : v;
}

// ───────────────────────────── 提灯 · 通屏波 ─────────────────────────────

/**
 * 通屏波最大半径 = max(屏宽, 屏高) × 0.52（交付单 §2）。
 * **不再取 `EXCLUSIVE_WEAPONS.xw_lantern.params.radius`**——那是提灯武器自身的常驻光环，
 * 借来画技能会让玩家以为站在 90px 外安全（audit §2.1 P0）。
 */
export function lanternWaveMaxRadius(screenW: number, screenH: number): number {
  return Math.max(screenW, screenH) * LANTERN.waveRadiusFactor;
}

/**
 * 通屏波半径插值：0 → maxR，`waveMs` 内走完。
 * 交付单只给终点与时长、未指定缓动 → 取**线性**（匀速波前，读作「光把整屏推开」；
 * easeOut 会让波前先快后慢，反而像收缩而不是扩散）。
 */
export function lanternWaveRadius(elapsedMs: number, maxR: number): number {
  const t = clamp01(elapsedMs / LANTERN.waveMs);
  return maxR * t;
}

/** 通屏波线宽插值 8 → 1（交付单 §2：波越远线越细，读作一次「洗过」） */
export function lanternWaveWidth(elapsedMs: number): number {
  const t = clamp01(elapsedMs / LANTERN.waveMs);
  return LANTERN.waveFrom + (LANTERN.waveTo - LANTERN.waveFrom) * t;
}

/**
 * 通屏波描边透明度：1 → 0，与半径同步线性淡出。
 * 交付单 §2 只给半径/时长/线宽，未给透明度 —— 取线性到 0 的理由：
 * 波前抵达屏外（998px）时还留着一圈亮边的话，会在画框外形成常驻亮线弧，
 * 而「洗过一次」的语义要求它走完即散。
 */
export function lanternWaveAlpha(elapsedMs: number): number {
  return 1 - clamp01(elapsedMs / LANTERN.waveMs);
}

/** 灯芯爆点透明度：0 → 满 → 0（`coreMs` 内三角形，交付单 §2：0.12s） */
export function lanternCoreAlpha(elapsedMs: number): number {
  const t = clamp01(elapsedMs / LANTERN.coreMs);
  return 1 - Math.abs(2 * t - 1);
}

/**
 * 屏边闪光通用包络：0 → peak → 0（三角形）。
 * 冷青泛光与纸白过曝共用同一条包络，只是 peak/时长不同 —— 抽出来避免两处各写一遍
 * 「升满再回落」的三角式（写错一处就是屏幕长期带边光）。
 */
export function edgeFlashAlpha(elapsedMs: number, ms: number, peak: number): number {
  if (ms <= 0) return 0;
  return peak * (1 - Math.abs(2 * clamp01(elapsedMs / ms) - 1));
}

/**
 * 屏边泛光透明度：0 → `vignetteAlpha` → 0（`vignetteMs` 内三角形，交付单 §2：560ms）。
 * 用三角形而非「升满再淡出」：泛光只是波前掠过屏幕边时的**过曝**，
 * 若停在峰值会让屏幕长期带青边，与暗角渐晕打架。
 */
export function lanternVignetteAlpha(elapsedMs: number): number {
  return edgeFlashAlpha(elapsedMs, LANTERN.vignetteMs, LANTERN.vignetteAlpha);
}

/** 弹巢补满金环半径：30 → 14 收拢（交付单 §2：腰部金环 0.3s 收拢） */
export function lanternAmmoRingRadius(elapsedMs: number): number {
  const t = clamp01(elapsedMs / LANTERN.ammoRingMs);
  return LANTERN.ammoRingFrom + (LANTERN.ammoRingTo - LANTERN.ammoRingFrom) * t;
}

// ───────────────────────────── 提灯 · 星眩（每敌头顶冷青小星）─────────────────────────────

/**
 * 星眩透明度包络：0 → 满（`dazeRampMs` 渐入）→ 保持 → 0（末尾 `dazeFadeMs` 渐出）。
 *
 * 为什么不是三角形（像灯芯那样 0→满→消）：星眩要「持续 0.5s 看得出敌人被定住」，
 * 三角形会在 250ms 就半透明、350ms 基本看不见，盲测窗口太短。
 * 为什么段内不用常数 1：两头硬切会读成一次闪白 + 一次跳帧消失。
 */
export function dazeAlpha(elapsedMs: number): number {
  const t = Math.max(0, elapsedMs);
  const fadeFrom = Math.max(LANTERN.dazeRampMs, LANTERN.dazeMs - LANTERN.dazeFadeMs);
  if (t >= LANTERN.dazeMs) return 0;
  if (t < LANTERN.dazeRampMs) return LANTERN.dazeRampMs > 0 ? clamp01(t / LANTERN.dazeRampMs) : 1;
  if (t <= fadeFrom) return 1;
  return clamp01(1 - (t - fadeFrom) / Math.max(1, LANTERN.dazeMs - fadeFrom));
}

/**
 * 星眩抽样步长：可见敌数 > cap 时按 `stride` 隔个取样（1 = 全画）。
 *
 * 为什么是「隔个取样」而不是「只画最近/最前 N 个」：
 * 星眩要表达「**这一片**都被定住了」，前 N 个会把星星堆在某一角落（池顺序 = 生成顺序），
 * 读者看到的是「那一堆被定住」；等距取样在超密时给出均匀分布的稀疏星点，
 * 仍读作「整片都在转星」，且 O(可见数) 零分配。
 */
export function dazeStride(visibleCount: number, cap: number): number {
  const n = Math.floor(visibleCount);
  if (n <= 0) return 1;
  if (!(cap > 0)) return n; // cap 非法（0/负/NaN）→ 视作「只画 1 个」，绝不无限画
  return Math.max(1, Math.ceil(n / cap));
}

/** 按 stride 抽样后实际绘制的敌数（= ceil(visible / stride)，恒 ≤ cap） */
export function dazeDrawnCount(visibleCount: number, cap: number): number {
  const n = Math.max(0, Math.floor(visibleCount));
  if (n === 0) return 0;
  return Math.ceil(n / dazeStride(n, cap));
}

/** 星环半径 = sprite 显示半宽 + pad（贴着剪影外缘，不压住剪影本身） */
export function dazeRingRadius(displayWidth: number): number {
  return Math.max(0, displayWidth) * 0.5 + LANTERN.dazeRingPad;
}

/**
 * 星环中心 Y = sprite 顶边再上移 `dazeHeadPad`（「头顶上方」而不是压在头上）。
 * sprite 一律默认居中锚点（敌人全仓如此），顶边 = y − displayHeight / 2。
 */
export function dazeRingCenterY(spriteY: number, displayHeight: number): number {
  return spriteY - Math.max(0, displayHeight) * 0.5 - LANTERN.dazeHeadPad;
}

/** 第 i 颗星的当前角度（rad）：均匀分布 + 随时间整体旋转（≈1Hz 一圈） */
export function dazeStarAngle(index: number, count: number, elapsedMs: number): number {
  const n = Math.max(1, Math.floor(count));
  return (index / n) * Math.PI * 2 + (elapsedMs / 1000) * LANTERN.dazeSpinRadPerSec;
}

// ───────────────────────────── 狂化 · 倒数环 ─────────────────────────────

/**
 * 狂化剩余比例 = 剩余毫秒 / 窗口毫秒，钳到 [0,1]。
 *
 * 为什么要钳上界 1：`up_d_rage` 失控边缘会在狂化期击杀时**延长** `rageUntil`
 * （+0.5s/次，上限 +3s），剩余毫秒会短暂超过 `durMs`；不钳就会出现
 * 「内圈比外圈还大」的破图。
 */
export function rageRemainPct(remainMs: number, durMs: number = RAGE.durMs): number {
  if (durMs <= 0) return 0;
  return clamp01(remainMs / durMs);
}

/**
 * 倒数环内圈半径：`ringR` → 0 **线性**走完整个窗口（交付单 §5）。
 * 线性是硬要求：玩家靠「内圈到圈心还剩多少」反推剩余时间，
 * 任何缓动都会让读出的秒数与实际偏差（这就是它作为计时器的全部价值）。
 */
export function rageInnerRadius(remainPct: number, ringR: number = RAGE.ringR): number {
  return ringR * clamp01(remainPct);
}

/** 贴地椭圆：横向取半径原值，纵向压扁（交付单 §5：纵压 0.45） */
export function rageEllipse(radius: number): { rx: number; ry: number } {
  const r = Math.max(0, radius);
  return { rx: r, ry: r * RAGE.squash };
}

/**
 * 开场爆发环半径：0 → `peak`(100) → `ringR`(72) 收束，`burstMs`(300ms) 内完成
 * （交付单 §5「0→100→72 收束，0.3s」）。前半段外扩、后半段回到外圈半径，
 * 落到外圈上时正好与固定外圈重合，衔接不跳变。
 */
export function rageBurstRadius(ageMs: number): number {
  const t = clamp01(ageMs / RAGE.burstMs);
  if (t <= 0.5) return RAGE.peak * (t / 0.5);
  const k = (t - 0.5) / 0.5;
  return RAGE.peak + (RAGE.ringR - RAGE.peak) * k;
}

/** 开场爆发环透明度：峰值处最亮，收束完成时归零（爆发是「一声」，不是常驻） */
export function rageBurstAlpha(ageMs: number): number {
  return 1 - clamp01(ageMs / RAGE.burstMs);
}

/** 身体描边结束淡出：1 → 0，`outlineMs`(200ms) 内（交付单 §5「结束 0.2s 淡出」） */
export function rageOutlineFadeAlpha(elapsedMs: number): number {
  return 1 - clamp01(elapsedMs / RAGE.outlineMs);
}

// ───────────────────────────── 狂化 · 击杀吸回 ─────────────────────────────

/**
 * 血珠飞行速度：从尸体匀速直线飞向玩家，`orbMs` 内正好到位（交付单 §5：4 颗 / 0.35s）。
 *
 * 为什么用「匀速 + 定点到达」而不是缓动：血珠是**吸回**语义，必须与「+1 HP」的
 * 节奏对齐（狂化期每击杀回 1 HP，见 kill-loot-consumer）。缓动会在到达前变慢，
 * 读作「飘」而不是「被吸走」。
 */
export function orbVelocityTo(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  ms: number = RAGE.orbMs,
): { vx: number; vy: number } {
  const seconds = Math.max(1, ms) / 1000;
  return { vx: (toX - fromX) / seconds, vy: (toY - fromY) / seconds };
}
