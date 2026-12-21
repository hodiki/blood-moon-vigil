/**
 * fx/ground-anchor.ts —— **贴地元素**的唯一地面锚点（FX 侧统一出口）
 *
 * ⚠ 纪律：FX 里所有「贴在脚下/地面上」的元素（贴地环、减速池、地面炸环、治疗光环、
 * 首领落点圈、誓约三波……）**一律不许直接用 `sprite.x / sprite.y`**，必须经本模块换算。
 *
 * 为什么（NV-ENG-EXEC-37 主理人实测报出的 bug）：
 *   `sprite.y` 的语义是**画布锚点中心**（全仓定位/相机/拾取/索敌都用它），不是地面。
 *   默认 origin 0.5 时这个点落在**身体中部**；160 画布（加尔文）把 originY 抬到 0.6
 *   做地线修正后，这个点落在 **96/160 处 ≈ 腰部**。于是「狂化倒数环」画在腰上，
 *   而且**换一次画布就会再错一次** —— 同一个 bug 会在每个新画布上复发。
 *
 * 为什么地面线是 `y + PLAYER_FOOT_OFFSET`（63.5）对**所有角色都成立**：
 *   `combat-display-scale.groundAnchorOriginY(canvasH)` 已经把画布 > 128 的角色 originY
 *   抬到「最低不透明像素行（脚底）恰好落在 y + 63.5」，128 及以下画布保持 0.5 时脚底本来
 *   就在 y + 63.5。所以 63.5 是**全角色统一的地线**，与画布尺寸无关 —— 这正是本模块
 *   只做一次加法就够的原因（断言见 `tests/unit/fx/ground-anchor.test.ts`）。
 *
 * 已知取舍（狂化期）：狂化用 `combatDisplayScale × 1.1` 以**锚点为心**缩放，角色渲染出的
 * 脚底会临时下沉 ≈6.4px（63.5 × 0.1），而地线锚点保持不动。这里**故意不跟着缩放走**：
 * 倒数环是「还剩几秒」的计时器，宁可让它稳在地线上，也不要每帧跟着体型呼吸抖动。
 */

import { PLAYER_FOOT_OFFSET } from '@/fx/combat-display-scale';

/** 贴地元素需要的 sprite 最小形状（玩家/敌人/召唤物/首领均结构性满足） */
export interface GroundAnchorSprite {
  readonly x: number;
  readonly y: number;
}

/**
 * 地面锚点（贴着这个 sprite 脚底的那条地面线上的点）。
 *
 * 返回新对象 —— 适合**一次性**调用（技能起手、落地炸点）。
 * 每帧驱动（如狂化倒数环）请用 `groundYOf()`，避免热路径分配。
 */
export function groundAnchorOf(sprite: GroundAnchorSprite): { x: number; y: number } {
  return { x: sprite.x, y: sprite.y + PLAYER_FOOT_OFFSET };
}

/**
 * 地面 Y（同上语义，但返回裸数字）。
 *
 * 存在的理由：狂化倒数环由行为层**每帧**刷新（6s × 60fps ≈ 360 次），
 * 用 `groundAnchorOf()` 会每秒产生 60 个临时对象 —— core/fx 热路径零分配的纪律要求
 * 这里走标量版本。两者结果逐像素相同（单测互相锁定）。
 */
export function groundYOf(sprite: GroundAnchorSprite): number {
  return sprite.y + PLAYER_FOOT_OFFSET;
}
