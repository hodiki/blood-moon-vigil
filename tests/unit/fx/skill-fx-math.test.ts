import { describe, it, expect } from 'vitest';
import { FX } from '@/config/balance';
import {
  clamp01,
  dazeAlpha,
  dazeDrawnCount,
  dazeRingCenterY,
  dazeRingRadius,
  dazeStarAngle,
  dazeStride,
  lanternWaveMaxRadius,
  lanternWaveRadius,
  lanternWaveWidth,
  lanternCoreAlpha,
  lanternVignetteAlpha,
  lanternWaveAlpha,
  edgeFlashAlpha,
  lanternAmmoRingRadius,
  rageRemainPct,
  rageInnerRadius,
  rageEllipse,
  rageBurstRadius,
  rageBurstAlpha,
  rageOutlineFadeAlpha,
  orbVelocityTo,
} from '@/fx/skill-fx-math';

const L = FX.SKILL_FX_LANTERN;
const R = FX.SKILL_FX_RAGE;

/**
 * 技能特效 v3 第 1 批 · 纯函数几何/时间单测。
 * 每条断言后面注明它守的是交付单（dev-handoff-skill-fx-v1.md）哪一条硬指标 ——
 * 这些数字一旦被"顺手调好看"改掉，盲测结论（§9）就会失效，故必须锁住。
 */
describe('skill-fx-math · 提灯通屏波（交付单 §2）', () => {
  it('通屏波半径取 max(屏宽,屏高)×0.52 → 桌面 998.4 / 移动 665.6（§2「超出画框」）', () => {
    // 桌面 1920×1080：max = 1920 → 998.4（> 半屏高 540，横向必出画框）
    expect(lanternWaveMaxRadius(1920, 1080)).toBeCloseTo(998.4, 6);
    // 移动 720×1280：max = 1280（竖屏取高）→ 665.6
    expect(lanternWaveMaxRadius(720, 1280)).toBeCloseTo(665.6, 6);
    // 系数来自常量表，改表即改测试 —— 防"魔法数散落"
    expect(lanternWaveMaxRadius(100, 100)).toBeCloseTo(100 * L.waveRadiusFactor, 6);
  });

  it('通屏波半径 0→屏外 线性走完 520ms（§2：520ms 内推满）', () => {
    expect(lanternWaveRadius(0, 1000)).toBe(0);
    expect(lanternWaveRadius(260, 1000)).toBeCloseTo(500, 6); // 中点 = 半程（线性，非缓动）
    expect(lanternWaveRadius(L.waveMs, 1000)).toBeCloseTo(1000, 6);
    // 超时/负时安全：钳在两端，不出现负半径或倒退波前
    expect(lanternWaveRadius(9999, 1000)).toBeCloseTo(1000, 6);
    expect(lanternWaveRadius(-50, 1000)).toBe(0);
  });

  it('通屏波线宽 8→1 线性（§2 线宽 8→1：波越远线越细）', () => {
    expect(lanternWaveWidth(0)).toBe(8);
    expect(lanternWaveWidth(L.waveMs / 2)).toBeCloseTo(4.5, 6);
    expect(lanternWaveWidth(L.waveMs)).toBeCloseTo(1, 6);
    expect(lanternWaveWidth(9999)).toBeCloseTo(1, 6); // 钳到终值，不出现 0 线宽（Graphics 不画）
  });

  it('灯芯爆点 0→满→消 0.12s（§2：12px 冷青实心圆，0→满→消）', () => {
    expect(lanternCoreAlpha(0)).toBe(0);
    expect(lanternCoreAlpha(L.coreMs / 2)).toBeCloseTo(1, 6); // 中点满亮
    expect(lanternCoreAlpha(L.coreMs)).toBeCloseTo(0, 6); // 收尾归零 → 不留常驻亮斑
    expect(L.coreMs).toBe(120); // 交付单 §2 原文 0.12s
  });

  it('屏边泛光 0→0.35→0 560ms（§2：四边内侧 46px，冷青，0→0.35→0）', () => {
    expect(lanternVignetteAlpha(0)).toBe(0);
    expect(lanternVignetteAlpha(L.vignetteMs / 2)).toBeCloseTo(0.35, 6);
    expect(lanternVignetteAlpha(L.vignetteMs)).toBeCloseTo(0, 6);
    // 峰值 = 交付单原文 0.35；且 1/4 处只到一半（三角形，不是常亮）
    expect(lanternVignetteAlpha(L.vignetteMs / 4)).toBeCloseTo(0.175, 6);
    expect(L.vignetteInset).toBe(46);
  });

  it('通屏波描边淡出 1→0（交付单未给透明度；取线性到 0，波出画框后不留常驻亮弧）', () => {
    expect(lanternWaveAlpha(0)).toBe(1);
    expect(lanternWaveAlpha(L.waveMs / 2)).toBeCloseTo(0.5, 6);
    expect(lanternWaveAlpha(L.waveMs)).toBe(0);
  });

  it('弹巢补满金环 30→14 收拢 0.3s（§2：腰部金环 30→14 收拢）', () => {
    expect(lanternAmmoRingRadius(0)).toBe(30);
    expect(lanternAmmoRingRadius(L.ammoRingMs / 2)).toBeCloseTo(22, 6); // 线性收拢到中点
    expect(lanternAmmoRingRadius(L.ammoRingMs)).toBeCloseTo(14, 6);
    expect(L.ammoRingMs).toBe(300); // 交付单 §2 原文 0.3s
  });
});

describe('skill-fx-math · 狂化倒数环（交付单 §5）', () => {
  it('remainPct = 剩余/6000，且上界钳到 1（防击杀延长把内圈撑破外圈）', () => {
    expect(rageRemainPct(6000)).toBe(1);
    expect(rageRemainPct(3000)).toBeCloseTo(0.5, 6);
    expect(rageRemainPct(0)).toBe(0);
    // up_d_rage 失控边缘：击杀延长 +0.5s（上限 +3s）→ 剩余可 > 6000，必须钳到 1
    expect(rageRemainPct(9000)).toBe(1);
    // 过期为负 → 0（负半径会让 Graphics 抛错/画反）
    expect(rageRemainPct(-16)).toBe(0);
    expect(rageRemainPct(Number.NaN)).toBe(0);
    expect(R.durMs).toBe(6000); // 交付单 §5：正好走完 6s
  });

  it('内圈半径 72→0 线性：0%/25%/50%/75%/95% 剩余 = 72/54/36/18/3.6', () => {
    // 这就是盲测「看得出还剩几秒」的量化依据：每 25% 掉 18px，肉眼可辨
    expect(rageInnerRadius(1)).toBe(72);
    expect(rageInnerRadius(0.75)).toBeCloseTo(54, 6);
    expect(rageInnerRadius(0.5)).toBeCloseTo(36, 6);
    expect(rageInnerRadius(0.25)).toBeCloseTo(18, 6);
    expect(rageInnerRadius(0.05)).toBeCloseTo(3.6, 6);
    expect(rageInnerRadius(0)).toBe(0);
    // 非线性（任何缓动）会让"剩余 25%"画不出 18px → 读秒失真，故锁死线性
    expect(rageInnerRadius(0.5) - rageInnerRadius(0.25)).toBeCloseTo(18, 6);
    expect(rageInnerRadius(0.75) - rageInnerRadius(0.5)).toBeCloseTo(18, 6);
  });

  it('内圈半径越界输入钳制（>1 → 72；<0 → 0）', () => {
    expect(rageInnerRadius(1.8)).toBe(72);
    expect(rageInnerRadius(-0.2)).toBe(0);
    expect(R.ringR).toBe(72); // 交付单 §5：外圈固定半径 72
  });

  it('贴地椭圆纵压 0.45（§5：脚下椭圆纵向压 0.45）', () => {
    expect(rageEllipse(72)).toEqual({ rx: 72, ry: 72 * 0.45 });
    expect(rageEllipse(72).ry).toBeCloseTo(32.4, 6);
    expect(rageEllipse(0)).toEqual({ rx: 0, ry: 0 });
    expect(rageEllipse(-10)).toEqual({ rx: 0, ry: 0 }); // 负半径不进 Graphics
    expect(R.squash).toBe(0.45);
  });

  it('开场爆发 0→100→72 收束 0.3s（§5 原文）', () => {
    expect(rageBurstRadius(0)).toBe(0);
    expect(rageBurstRadius(R.burstMs / 2)).toBeCloseTo(100, 6); // 峰值 100
    expect(rageBurstRadius(R.burstMs)).toBeCloseTo(72, 6); // 收束到外圈半径 → 与外圈重合，不跳变
    expect(rageBurstRadius(9999)).toBeCloseTo(72, 6); // 结束后停在 ringR，不继续收缩
    // 单调上升段 + 单调下降段，无二次回弹
    expect(rageBurstRadius(75)).toBeGreaterThan(rageBurstRadius(37.5));
    expect(rageBurstRadius(225)).toBeLessThan(rageBurstRadius(150));
    expect(R.burstMs).toBe(300);
    expect(R.peak).toBe(100);
  });

  it('爆发环透明度随 300ms 淡出归零（爆发是一声，不是常驻）', () => {
    expect(rageBurstAlpha(0)).toBe(1);
    expect(rageBurstAlpha(150)).toBeCloseTo(0.5, 6);
    expect(rageBurstAlpha(R.burstMs)).toBe(0);
  });

  it('身体描边结束 0.2s 淡出（§5：结束 0.2s 淡出）', () => {
    expect(rageOutlineFadeAlpha(0)).toBe(1);
    expect(rageOutlineFadeAlpha(R.outlineMs / 2)).toBeCloseTo(0.5, 6);
    expect(rageOutlineFadeAlpha(R.outlineMs)).toBe(0);
    expect(R.outlineMs).toBe(200);
  });

  it('击杀吸回：血珠 0.35s 匀速到位（§5：4 颗从尸体飞向玩家）', () => {
    const v = orbVelocityTo(0, 0, 350, 0); // 正东 350px
    expect(v.vx).toBeCloseTo(1000, 6); // 350 / 0.35s
    expect(v.vy).toBeCloseTo(0, 6);
    // 到点校验：按该速度积分 orbMs 后正好落在玩家身上（不是"飞过头"或"中途停"）
    expect(0 + v.vx * (R.orbMs / 1000)).toBeCloseTo(350, 6);
    // 斜向同理
    const d = orbVelocityTo(100, 100, 10, 60);
    expect(100 + d.vx * (R.orbMs / 1000)).toBeCloseTo(10, 6);
    expect(100 + d.vy * (R.orbMs / 1000)).toBeCloseTo(60, 6);
    expect(R.orbs).toBe(4);
    expect(R.orbMs).toBe(350);
  });
});

describe('skill-fx-math · 提灯星眩（主理人 2026-11-30 批准补回，交付单 §2 参数表未列）', () => {
  it('时长 0.5s：到 0.5s 归零，中段保持满亮（不是三角形包络，否则盲测窗口只有一半）', () => {
    expect(L.dazeMs).toBe(500); // 主理人 2026-11-30：0.5s（spec v1 §3.1 原为 2.0s）
    expect(dazeAlpha(0)).toBe(0);
    expect(dazeAlpha(L.dazeRampMs)).toBeCloseTo(1, 6); // 渐入结束
    expect(dazeAlpha(250)).toBe(1); // 中点仍满亮
    expect(dazeAlpha(L.dazeMs)).toBe(0); // 到点归零
    expect(dazeAlpha(9999)).toBe(0);
  });

  it('包络：60ms 渐入 / 末尾 160ms 线性渐出（两头不硬切）', () => {
    expect(L.dazeRampMs).toBe(60);
    expect(L.dazeFadeMs).toBe(160);
    expect(dazeAlpha(30)).toBeCloseTo(0.5, 6); // 渐入中点
    const fadeFrom = L.dazeMs - L.dazeFadeMs; // 340ms
    expect(dazeAlpha(fadeFrom)).toBeCloseTo(1, 6);
    expect(dazeAlpha(fadeFrom + L.dazeFadeMs / 2)).toBeCloseTo(0.5, 6); // 渐出中点
    // 负时安全（时钟抖动不该画出负 alpha）
    expect(dazeAlpha(-10)).toBe(0);
  });

  it('可见 400 敌 + 桌面 cap 128：stride 抽样后绘制数 ≤ cap（RV-C1 预算兜底）', () => {
    expect(L.dazeCapDesktop).toBe(128);
    expect(dazeStride(400, L.dazeCapDesktop)).toBe(4);
    expect(dazeDrawnCount(400, L.dazeCapDesktop)).toBe(100);
    expect(dazeDrawnCount(400, L.dazeCapDesktop)).toBeLessThanOrEqual(L.dazeCapDesktop);
  });

  it('未超 cap 时全画（stride=1）：常见中低密度场景不吃抽样', () => {
    expect(dazeStride(0, 128)).toBe(1);
    expect(dazeStride(1, 128)).toBe(1);
    expect(dazeStride(128, 128)).toBe(1);
    expect(dazeDrawnCount(128, 128)).toBe(128);
    // 刚超一格 → stride 2，绘制数仍 ≤ cap
    expect(dazeStride(129, 128)).toBe(2);
    expect(dazeDrawnCount(129, 128)).toBe(65);
    expect(dazeDrawnCount(129, 128)).toBeLessThanOrEqual(128);
  });

  it('移动端 250 敌 + cap 64：绘制数 ≤64（= 桌面比率的同一档）', () => {
    expect(L.dazeCapMobile).toBe(64);
    expect(dazeStride(250, L.dazeCapMobile)).toBe(4);
    expect(dazeDrawnCount(250, L.dazeCapMobile)).toBe(63);
    expect(dazeDrawnCount(250, L.dazeCapMobile)).toBeLessThanOrEqual(64);
    // 星眩路径数（cap × stars）= 384 / 192，约为粒子池上限（200 / 100）的 2 倍
    // —— cap 的取值依据就锁在这条比率上，不是拍脑袋（改表即改测试）
    const desktopRatio = (L.dazeCapDesktop * L.dazeStars) / 200;
    const mobileRatio = (L.dazeCapMobile * L.dazeStars) / 100;
    expect(desktopRatio).toBeGreaterThan(1.7);
    expect(desktopRatio).toBeLessThan(2.1);
    expect(mobileRatio).toBeGreaterThan(1.7);
    expect(mobileRatio).toBeLessThan(2.1);
  });

  it('cap 非法（0 / 负）时不无限绘制（返回 n = 只画 1 个，绝不出现 stride 0 的死循环）', () => {
    expect(dazeStride(400, 0)).toBe(400);
    expect(dazeStride(400, -5)).toBe(400);
    expect(dazeDrawnCount(400, 0)).toBe(1);
    expect(dazeStride(0, 0)).toBe(1);
  });

  it('星环几何：中心在头顶上方（y − 半高 − pad），半径贴剪影外缘（半宽 + pad）', () => {
    // 32×32 敌（15 新敌剪影）在 y=1000：顶边 984，环心再上移 4 → 980
    expect(dazeRingCenterY(1000, 32)).toBe(1000 - 16 - L.dazeHeadPad);
    expect(dazeRingRadius(32)).toBe(16 + L.dazeRingPad);
    expect(L.dazeHeadPad).toBe(4);
    expect(L.dazeRingPad).toBe(3);
    // 28×28 旧三敌：环径随之缩小（不写死半径，换画布/缩放自适应）
    expect(dazeRingRadius(28)).toBeLessThan(dazeRingRadius(32));
    // 异常输入不产出负半径/NaN
    expect(dazeRingRadius(-8)).toBe(L.dazeRingPad);
    expect(dazeRingCenterY(100, -10)).toBe(100 - L.dazeHeadPad);
  });

  it('三颗星均匀 120° 且随时间整体旋转（≈1Hz 一圈 → 读得出"在转"）', () => {
    expect(L.dazeStars).toBe(3);
    expect(dazeStarAngle(0, 3, 0)).toBeCloseTo(0, 6);
    expect(dazeStarAngle(1, 3, 0)).toBeCloseTo((Math.PI * 2) / 3, 6);
    expect(dazeStarAngle(2, 3, 0)).toBeCloseTo((Math.PI * 4) / 3, 6);
    // 1s 后回到起点（≈2π）—— 一圈约 1s，肉眼不会读成静止也不会晃眼
    expect(Math.abs(dazeStarAngle(0, 3, 1000) - Math.PI * 2)).toBeLessThan(0.05);
    // 索引越界不产生 NaN（count 保护到 ≥1）
    expect(Number.isFinite(dazeStarAngle(0, 0, 100))).toBe(true);
  });
});

describe('skill-fx-math · clamp01', () => {
  it('钳制 + NaN 归零（上游时钟抖动兜底）', () => {
    expect(clamp01(-1)).toBe(0);
    expect(clamp01(0.42)).toBe(0.42);
    expect(clamp01(2)).toBe(1);
    expect(clamp01(Number.NaN)).toBe(0);
    expect(clamp01(Number.POSITIVE_INFINITY)).toBe(1);
  });
});

describe('skill-fx-math · 屏边闪光通用包络 edgeFlashAlpha', () => {
  it('0→peak→0 三角形；冷青泛光与纸白过曝共用同一包络（只是 peak/时长不同）', () => {
    expect(edgeFlashAlpha(0, 560, 0.35)).toBe(0);
    expect(edgeFlashAlpha(280, 560, 0.35)).toBeCloseTo(0.35, 6);
    expect(edgeFlashAlpha(560, 560, 0.35)).toBe(0);
    // 纸白过曝：180ms / peak 1（FX.SHOCKWAVE_EDGE_FLASH_LIFE 口径）
    expect(edgeFlashAlpha(90, 180, 1)).toBeCloseTo(1, 6);
    expect(edgeFlashAlpha(180, 180, 1)).toBe(0);
    // 非法时长不产生 NaN（ms=0 → 0，不让图形吃到 NaN 透明度）
    expect(edgeFlashAlpha(10, 0, 1)).toBe(0);
  });
});
