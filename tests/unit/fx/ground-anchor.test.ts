import { describe, it, expect } from 'vitest';
import {
  COMBAT_WORLD_PX,
  GROUND_BASELINE_CANVAS,
  PLAYER_FOOT_OFFSET,
  groundAnchorOriginY,
} from '@/fx/combat-display-scale';
import { groundAnchorOf, groundYOf } from '@/fx/ground-anchor';

/**
 * NV-ENG-EXEC-37 修正 A 单测 —— **贴地元素的地面锚点**。
 *
 * 守的是主理人 2026-11-30 实测反馈：「后续加尔文的狂化圈位置错误放在了角色腰部，
 * 预想中应该在角色底部」。根因是狂化环传了 sprite 坐标（= 画布锚点中心）而非地面线，
 * 且画布越大错得越多（160 画布的 anchor 落在 96/160 = 腰部）。本文件锁三件事：
 *   ① 128 画布（薇奥莱）与 160 画布（加尔文）的脚底**落在同一条线**上；
 *   ② `groundAnchorOf` 给出的就是那条线（不是 sprite 中心）；
 *   ③ 修正前后差多少（= 旧 bug 的偏移量，防止有人"顺手"把 63.5 改小）。
 */

/**
 * 脚底（画布最后一行像素的中心）相对 `sprite.y` 的世界偏移。
 * 与 `combat-display-scale.PLAYER_FOOT_OFFSET` 同口径：`canvasH − 1 + 0.5` 再减锚点。
 */
function footWorldOffset(canvasH: number): number {
  const originY = groundAnchorOriginY(canvasH);
  return canvasH - 0.5 - originY * canvasH;
}

describe('ground-anchor · 128 / 160 画布落在同一条地线（修正 A 核心断言）', () => {
  it('薇奥莱 128 画布：脚底 = y + 63.5', () => {
    expect(GROUND_BASELINE_CANVAS).toBe(COMBAT_WORLD_PX);
    expect(groundAnchorOriginY(128)).toBe(0.5); // 基准画布不改锚点
    expect(footWorldOffset(128)).toBeCloseTo(PLAYER_FOOT_OFFSET, 6);
    expect(PLAYER_FOOT_OFFSET).toBe(63.5);
  });

  it('加尔文 160 画布：originY 抬到 0.6，脚底仍 = y + 63.5（同一条线）', () => {
    expect(groundAnchorOriginY(160)).toBeCloseTo(0.6, 6);
    expect(footWorldOffset(160)).toBeCloseTo(PLAYER_FOOT_OFFSET, 6);
    // 两者逐像素相等 —— 这就是「换画布纯视觉、地线不动」的不变量
    expect(footWorldOffset(160)).toBeCloseTo(footWorldOffset(128), 6);
  });

  it('192 画布（守誓者口径）同样落在该线，说明地线是全尺寸统一的而非 128/160 特例', () => {
    expect(footWorldOffset(192)).toBeCloseTo(PLAYER_FOOT_OFFSET, 6);
  });

  it('≤128 的画布一律返回 0.5（既有角色/敌人行为零变化）', () => {
    expect(groundAnchorOriginY(0)).toBe(0.5);
    expect(groundAnchorOriginY(96)).toBe(0.5);
    expect(groundAnchorOriginY(128)).toBe(0.5);
  });
});

describe('ground-anchor · groundAnchorOf / groundYOf', () => {
  it('128 画布英雄（薇奥莱）：地面锚点 = (x, y + 63.5)', () => {
    const viola = { x: 300, y: 1000, canvasH: 128 };
    expect(groundAnchorOf(viola)).toEqual({ x: 300, y: 1063.5 });
  });

  it('160 画布英雄（加尔文）：与薇奥莱同一条线（环位一致）', () => {
    const galvan = { x: 300, y: 1000, canvasH: 160 };
    expect(groundAnchorOf(galvan)).toEqual({ x: 300, y: 1063.5 });
    // 同一 world y 上的两个不同画布英雄，环心 y 完全相同 → 「两者环位一致」
    expect(groundAnchorOf(galvan).y).toBe(groundAnchorOf({ x: 900, y: 1000 }).y);
    // x 不参与换算（左右对称、不偏移）
    expect(groundAnchorOf({ x: -50, y: 0 }).x).toBe(-50);
  });

  it('修正幅度：环心从「腰部」下移到脚底，恰好 PLAYER_FOOT_OFFSET（旧 bug 的偏移量）', () => {
    const galvan = { x: 300, y: 1000 };
    // 旧实现传的是 sprite.y（= 画布锚点中心）；160 画布 originY 0.6 → 该点在 96/160 = 腰部
    const oldRingY = galvan.y;
    const newRingY = groundAnchorOf(galvan).y;
    expect(newRingY - oldRingY).toBe(63.5);
    // 160 画布：腰部（96）到底边（159.5）共 63.5px —— 差值正好等于「腰到脚」
    expect(160 - 0.5 - groundAnchorOriginY(160) * 160).toBeCloseTo(newRingY - oldRingY, 6);
  });

  it('groundYOf 与 groundAnchorOf().y 逐像素一致（标量版是热路径版，不是另一套算法）', () => {
    for (const y of [0, 137.25, 1000, 2999.5]) {
      expect(groundYOf({ x: 0, y })).toBe(groundAnchorOf({ x: 0, y }).y);
    }
  });

  it('地面线只加在 y 上：x 保持原值（左右不对称会被误读成"环歪了"）', () => {
    expect(groundYOf({ x: 42, y: 42 })).toBe(42 + PLAYER_FOOT_OFFSET);
  });
});
