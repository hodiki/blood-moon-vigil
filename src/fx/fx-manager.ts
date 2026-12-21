/**
 * fx/fx-manager.ts —— 特效管理器（TASK-28 美术表现力专项 · 粒子池 ≤200/100）
 *
 * 职责：
 * - 环境氛围常驻：血月天幕 + 暗角渐晕（scrollFactor 0 屏幕空间，静态精灵）
 * - 粒子池：容量 = cfg.maxParticles（桌面 200 / 移动 100），全部粒子共用 'fx-ambient'
 *   图集白底形状帧 + setTint 染色 → 1 组批次；池满 reject（soft-cap，绝不超预算）。
 * - 特效方法（全部带降级开关）：
 *   · 拖尾类（cfg.fxTrails）：飞弹拖尾 / 环绕球轨道残影 / 宝石磁吸拖尾 —— 移动端关闭
 *   · 氛围类（cfg.fxAmbient）：血月 / 渐晕 —— 双端保留（静态精灵，几乎零成本）
 *   · 爆发类（cfg.fxBursts）：击杀溅射 / 宝石拾取 / 升级 / Boss 出场 / 冲击波涟漪 —— 稀有触发
 * 性能口径（E4-S5）：粒子池每帧 O(maxParticles) 遍历 + 事件驱动爆发，均在线性预算内；
 * 粒子寿命用真实 dt（基准 20× 时缩放不加速特效寿命，视觉节奏不崩）。
 */

import Phaser from 'phaser';
import type { RuntimeConfig } from '@/config/runtime-config';
import { WEAPONS, FX, type EnemyKindId } from '@/config/balance';
import { hexToRgbInt } from '@/utils/math';
import { DEATH_BURST, FX_COLORS, pickFxAtlas, type ParticleFrameName } from '@/fx/fx-spec';
import { sceneHasFrame } from '@/fx/external-atlas';
import {
  clamp01,
  dazeAlpha,
  dazeRingCenterY,
  dazeRingRadius,
  dazeStarAngle,
  dazeStride,
  edgeFlashAlpha,
  lanternAmmoRingRadius,
  lanternCoreAlpha,
  lanternWaveAlpha,
  lanternWaveRadius,
  lanternWaveWidth,
  orbVelocityTo,
  rageBurstAlpha,
  rageBurstRadius,
  rageEllipse,
  rageInnerRadius,
} from '@/fx/skill-fx-math';

const LANTERN_FX = FX.SKILL_FX_LANTERN;
const RAGE_FX = FX.SKILL_FX_RAGE;

/** 最小池接口（ArcadePoolLike<Missile>/<Gem> 结构性满足） */
export interface FxPoolLike<T> {
  eachActive(fn: (item: T) => void): void;
}

/** 拖尾源/宝石/玩家最小形状 */
export interface FxPosLike {
  x: number;
  y: number;
}

/** 环绕球尾迹源（OrbitWeapon 结构性满足：遍历可见球体位置） */
export interface OrbitTrailSource {
  eachOrbPosition(fn: (x: number, y: number) => void): void;
}

/**
 * 星眩绘制目标（敌 sprite 结构性满足；只读，**绝不写**）。
 * 只用 x/y/显示尺寸，所以任何带这三项的 sprite 都能进星眩层。
 */
export interface LanternDazeTarget {
  readonly x: number;
  readonly y: number;
  readonly displayWidth: number;
  readonly displayHeight: number;
}

/**
 * 星眩数据源（**由调用方决定「谁被定住了」**，FX 层不碰状态语义）。
 *
 * 为什么是这个形状而不是「把 enemy 池交给 FxManager」：
 * 星眩是**状态反馈**，它必须与「真的眩晕了」一一对应（Boss 免疫 / 精英抗性削减后已醒的敌
 * 不该挂星）。谁能判定眩晕、眩晕抗性怎么算，是 `combat/status` 的知识；
 * 交在桥接层（derivative-cast-bridge）过滤，FX 只拿到「该画的那批」，
 * 于是 fx 模块对 status-engine 零依赖，星眩也**永不参与判定**。
 */
export interface LanternDazeSource {
  eachDazed(fn: (target: LanternDazeTarget) => void): void;
}

/** 粒子实体（Image + 运动字段；字段挂在对象上避免每帧 Map 查找） */
interface Particle extends Phaser.GameObjects.Image {
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  baseAlpha: number;
}

interface SkillRingImg extends Phaser.GameObjects.Image {
  ringLife: number;
  ringMaxLife: number;
  ringStart: number;
  ringTarget: number;
  ringAlpha: number;
}

function pickColor(colors: readonly string[]): string {
  return colors[Math.floor(Math.random() * colors.length)] ?? colors[0] ?? '#FFFFFF';
}

/**
 * 屏边泛光的「人造内缘」：Graphics 没有渐变填充，用 N 条自外向内递减透明度的带子
 * 近似软边（1 条会读成生硬的矩形描边）。3 条 = 最外 1/3 满亮，向内两档降亮。
 */
const EDGE_BANDS = 3;
const EDGE_BAND_ALPHA = [1, 0.55, 0.28] as const;

/** 击杀吸回血珠：起点抖动半径 px / 血珠尺寸 px（视觉参数，单次 4 颗在预算内） */
const ORB_SPREAD_PX = 10;
const ORB_SIZE_PX = 3;

/** 星眩视口裁剪：目标（含星环外扩 margin）是否落在相机世界视口内 */
function inDazeView(e: LanternDazeTarget, view: Phaser.Geom.Rectangle, margin: number): boolean {
  return (
    e.x >= view.x - margin && e.x <= view.right + margin && e.y >= view.y - margin && e.y <= view.bottom + margin
  );
}

/**
 * 画一颗四角星（8 顶点、1 条闭合路径、1 次 fill）。
 *
 * 为什么不用 `fillCircle`：Graphics 的圆要 ~32 段折线（`fillCircle` 内部按半径分段），
 * 128 敌 × 3 颗 = 384 个圆 ≈ 12k 顶点；四角星固定 8 顶点 → 3k，而且**更像「闪」**。
 * 为什么不用 `fillPoints(points[])`：那要每颗星分配 8 个 {x,y} 对象，
 * 热路径（0.5s × 60fps）会持续产生垃圾；`moveTo/lineTo + fillPath` 是零分配的。
 */
function fillStarPath(
  g: Phaser.GameObjects.Graphics,
  cx: number,
  cy: number,
  angle: number,
  outerR: number,
): void {
  const innerR = outerR * LANTERN_FX.dazeStarInner;
  g.beginPath();
  for (let k = 0; k < 8; k += 1) {
    const rad = k % 2 === 0 ? outerR : innerR;
    const a = angle + (k * Math.PI) / 4; // 每 45° 一个顶点，外/内交替 → 四角星
    const px = cx + Math.cos(a) * rad;
    const py = cy + Math.sin(a) * rad;
    if (k === 0) g.moveTo(px, py);
    else g.lineTo(px, py);
  }
  g.closePath();
  g.fillPath();
}

export class FxManager {
  private readonly scene: Phaser.Scene;
  private readonly cfg: RuntimeConfig;
  private readonly particles: Particle[] = [];
  private readonly skillRings: SkillRingImg[] = [];
  private readonly orbitRing: Phaser.GameObjects.Image;
  /** TASK-36 双层轨道环：内环（细暗反向慢旋，同 fx-ambient 批次 +0 draw call） */
  private readonly orbitRingSecondary: Phaser.GameObjects.Image;
  /** TASK-36 蓄力脉冲提示环（冲击波最后 2s 呼吸；随 fxTrails 开关） */
  private readonly chargePulse: Phaser.GameObjects.Image;
  /** NV-INTEG-FIX P0-5：提灯灯环（守夜人选中破旧提灯后常驻可见；⑦「领域不可见」补口） */
  private readonly lanternAura: Phaser.GameObjects.Image;
  private readonly moon: Phaser.GameObjects.Image;
  private readonly vignette: Phaser.GameObjects.Image;
  /** 飞弹拖尾节流累计（ms） */
  private trailAccum = 0;
  /** 宝石磁吸拖尾节流累计（ms） */
  private gemTrailAccum = 0;
  /** TASK-36 环绕球尾迹节流累计（ms） */
  private orbitTrailAccum = 0;
  /** TASK-36 环绕球命中火花全局节流截止（秒时间戳） */
  private orbitHitThrottleUntil = 0;
  /** TASK-36 蓄力脉冲呼吸相位（rad） */
  private chargePulsePhase = 0;

  // ── 技能特效 v3 第 1 批（dev-handoff-skill-fx-v1 §2 / §5）──────────────────
  /** 提灯：灯芯爆点 + 通屏波 + 弹巢金环（世界空间，一次绘制一张 Graphics = 1 draw call） */
  private readonly lanternGfx: Phaser.GameObjects.Graphics;
  /** 屏边泛光 / 白边过曝（**屏幕空间** scrollFactor 0；GRAPHICS 无渐变，用递减带叠出内缘） */
  private readonly screenEdgeGfx: Phaser.GameObjects.Graphics;
  /** 狂化：贴地倒数环（外圈固定 + 内圈收缩 + 开场爆发环） */
  private readonly rageGfx: Phaser.GameObjects.Graphics;
  /** 提灯时间轴 ms（<0 = 未在播） */
  private lanternT = -1;
  private lanternX = 0;
  private lanternY = 0;
  private lanternMaxR = 0;
  /** 星眩数据源（提灯施放时注入；0.5s 窗口结束或 clearAll 时置 null） */
  private lanternDaze: LanternDazeSource | null = null;
  /** 屏幕边缘闪光队列（冷青泛光 + 纸白过曝可叠加；≤2 条） */
  private readonly edgeFlashes: { t: number; peak: number; ms: number; color: string }[] = [];
  /** 狂化倒数环状态（由行为层每帧 rageAura 刷新；null = 无环） */
  private rage: { x: number; y: number; remainPct: number; ageMs: number } | null = null;
  /** 狂化结束淡出计时 ms（<0 = 未在淡出） */
  private rageFadeT = -1;

  constructor(scene: Phaser.Scene, cfg: RuntimeConfig) {
    this.scene = scene;
    this.cfg = cfg;

    for (let i = 0; i < 2; i += 1) {
      const img = scene.add.image(0, 0, 'fx-ambient', 'p-ring') as SkillRingImg;
      img.setActive(false).setVisible(false).setDepth(81);
      img.ringLife = 0;
      img.ringMaxLife = FX.SKILL_RING_LIFE;
      img.ringStart = 32;
      img.ringTarget = 64;
      img.ringAlpha = 0.72;
      this.skillRings.push(img);
    }

    // 粒子池（容量 = cfg.maxParticles；预创建全部实例，池满 reject）
    for (let i = 0; i < cfg.maxParticles; i += 1) {
      const p = scene.add.image(0, 0, 'fx-ambient', 'p-circle') as Particle;
      p.setActive(false).setVisible(false).setDepth(70);
      p.vx = 0;
      p.vy = 0;
      p.life = 0;
      p.maxLife = 1;
      p.baseAlpha = 1;
      this.particles.push(p);
    }

    // 环绕球轨道残影环（升级解锁后可见；p-ring 帧 48×48，环半径 22 → 缩放到轨道直径 160）
    this.orbitRing = scene.add
      .image(0, 0, 'fx-ambient', 'p-ring')
      .setDepth(89)
      .setAlpha(FX.ORBIT_RING_ALPHA)
      .setDisplaySize(WEAPONS.ORBIT.RADIUS * 2, WEAPONS.ORBIT.RADIUS * 2)
      .setTint(hexToRgbInt(FX_COLORS.trail))
      .setVisible(false);
    // TASK-36 双层轨道环内环：半径 RADIUS-12、alpha 0.12、反向 -12°/s（同批次 +0 draw call）
    this.orbitRingSecondary = scene.add
      .image(0, 0, 'fx-ambient', 'p-ring')
      .setDepth(88)
      .setAlpha(FX.ORBIT_RING_SECONDARY_ALPHA)
      .setDisplaySize(
        (WEAPONS.ORBIT.RADIUS - FX.ORBIT_RING_SECONDARY_OFFSET) * 2,
        (WEAPONS.ORBIT.RADIUS - FX.ORBIT_RING_SECONDARY_OFFSET) * 2,
      )
      .setTint(hexToRgbInt(FX_COLORS.trail))
      .setVisible(false);
    // TASK-36 蓄力脉冲提示环：冲击波最后 2s 呼吸（低透明，非持续闪烁源）
    this.chargePulse = scene.add
      .image(0, 0, 'fx-ambient', 'p-ring')
      .setDepth(88)
      .setAlpha(FX.SHOCKWAVE_CHARGE_PULSE_ALPHA)
      .setDisplaySize(FX.SHOCKWAVE_CHARGE_PULSE_RADIUS * 2, FX.SHOCKWAVE_CHARGE_PULSE_RADIUS * 2)
      .setTint(hexToRgbInt(FX_COLORS.shockwave))
      .setVisible(false);

    // NV-INTEG-FIX P0-5：提灯灯环（暗金 p-ring，半径随质变卡 auraRadius 联动；静态 Image 零粒子成本）
    this.lanternAura = scene.add
      .image(0, 0, 'fx-ambient', 'p-ring')
      .setDepth(87)
      .setAlpha(0.22)
      .setTint(hexToRgbInt(FX_COLORS.upgradeGold))
      .setVisible(false);

    // 技能特效 v3：贴地环/通屏波走 Graphics（几何 + 无新帧，交付单 §1 载体口径）。
    // depth 83/84：玩家是 100 → 环压在角色**下面**（脚下），不会盖住剪影。
    this.rageGfx = scene.add.graphics().setDepth(83).setVisible(false);
    this.lanternGfx = scene.add.graphics().setDepth(84).setVisible(false);
    // 屏边泛光必须**不随相机滚动**：scrollFactor 0 + 高 depth（暗角渐晕 800 之上），
    // 否则波推出去时「屏边」会跟着镜头跑。
    this.screenEdgeGfx = scene.add.graphics().setScrollFactor(0).setDepth(802).setVisible(false);

    // 血月天幕（屏幕空间常驻；桌面 230 / 移动 150）。
    // NV-PLAYER-UI W-B6 占位：玩家反馈「血月像个大红球、辨识度不足」——
    // 正式血月美术交付前，程序纹理细化（drawBloodMoon）+ 上浮放大（0.16 → 0.12）兜底。
    this.moon = scene.add
      .image(cfg.designWidth / 2, cfg.designHeight * 0.12, 'fx-ambient', 'moon')
      .setScrollFactor(0)
      .setDepth(-80)
      .setDisplaySize(cfg.isMobile ? 150 : 230, cfg.isMobile ? 150 : 230);

    // 暗角渐晕（屏幕空间常驻，压暗边缘；DOM HUD/选卡在 canvas 之上不受影响）
    this.vignette = scene.add
      .image(cfg.designWidth / 2, cfg.designHeight / 2, 'fx-ambient', 'vignette')
      .setScrollFactor(0)
      .setDepth(800)
      .setDisplaySize(cfg.designWidth, cfg.designHeight);

    if (!cfg.fxAmbient) {
      this.moon.setVisible(false);
      this.vignette.setVisible(false);
    }
  }

  /** 每帧：粒子运动 + 衰减 + 回收（真实 dt，基准 20× 时缩放不影响特效寿命） */
  update(dt: number): void {
    for (const p of this.particles) {
      if (!p.active) continue;
      p.life -= dt;
      if (p.life <= 0) {
        p.setActive(false).setVisible(false);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.setAlpha(p.maxLife > 0 ? Math.max(0, p.baseAlpha * (p.life / p.maxLife)) : p.baseAlpha);
    }
    for (const img of this.skillRings) {
      if (!img.active) continue;
      img.ringLife -= dt;
      if (img.ringLife <= 0) {
        img.setActive(false).setVisible(false);
        continue;
      }
      const t = 1 - img.ringLife / img.ringMaxLife;
      const size = img.ringStart + (img.ringTarget - img.ringStart) * t;
      img.setDisplaySize(size, size);
      img.setAlpha(img.ringAlpha * (1 - t));
    }
    this.stepLantern(dt);
    this.stepScreenEdge(dt);
    this.stepRageFade(dt);
  }

  /** 提灯时间轴推进（灯芯 0.12s / 通屏波 0.52s / 弹巢环 0.3s / 星眩 0.5s，全部走完即停） */
  private stepLantern(dt: number): void {
    if (this.lanternT < 0) return;
    this.lanternT += dt * 1000;
    const life = Math.max(LANTERN_FX.waveMs, LANTERN_FX.coreMs, LANTERN_FX.ammoRingMs, LANTERN_FX.dazeMs);
    if (this.lanternT > life) {
      this.lanternT = -1;
      this.lanternDaze = null; // 星眩随通屏波同批收口（否则残留数据源会一直被每帧遍历）
      this.lanternGfx.clear().setVisible(false);
      return;
    }
    this.drawLantern();
  }

  /** 屏幕边缘闪光推进（冷青泛光 560ms + 纸白过曝 180ms 可同时存在） */
  private stepScreenEdge(dt: number): void {
    if (this.edgeFlashes.length === 0) return;
    for (const e of this.edgeFlashes) e.t += dt * 1000;
    for (let i = this.edgeFlashes.length - 1; i >= 0; i -= 1) {
      const e = this.edgeFlashes[i]!;
      if (e.t >= e.ms) this.edgeFlashes.splice(i, 1);
    }
    this.drawScreenEdge();
  }

  /** 狂化结束淡出（0.2s；环与描边同步散，收完清图不留残影） */
  private stepRageFade(dt: number): void {
    if (this.rageFadeT < 0) return;
    this.rageFadeT += dt * 1000;
    const k = 1 - clamp01(this.rageFadeT / RAGE_FX.outlineMs);
    if (k <= 0) {
      this.rage = null;
      this.rageFadeT = -1;
      this.rageGfx.clear().setVisible(false);
      return;
    }
    this.drawRage(k);
  }

  /**
   * 飞弹拖尾：节流发射（每 TRAIL_INTERVAL_MS 对全部活跃飞弹各发 1 颗冷青彗尾）。
   * TASK-36：p-circle 点 → p-streak 彗尾（spawnParticle 已按速度方向 setAngle，沿飞行方向拉长）。
   * 移动端（fxTrails=false）关闭。
   */
  tickMissileTrails(pool: FxPoolLike<FxPosLike>, dt: number): void {
    if (!this.cfg.fxTrails) return;
    this.trailAccum += dt * 1000;
    if (this.trailAccum < FX.TRAIL_INTERVAL_MS) return;
    this.trailAccum = 0;
    pool.eachActive((m) => {
      this.emitBurst(FX.TRAIL_FRAME, m.x, m.y, [FX_COLORS.trail], FX.TRAIL_COUNT_PER_MISSILE, 26, 2.0, FX.TRAIL_LIFE);
    });
  }

  /** TASK-36 飞弹发射喷涌：玩家位置开火小 puff（冷青，短命）；随 fxBursts */
  missileLaunch(x: number, y: number): void {
    if (!this.cfg.fxBursts) return;
    this.emitBurst('p-circle', x, y, [FX_COLORS.trail], FX.MISSILE_LAUNCH_PUFF_COUNT, 40, 1.8, 0.25);
  }

  /** TASK-36 飞弹命中反馈：冷青小冲击环 + 火花（命中即消失，事件驱动） */
  missileImpact(x: number, y: number): void {
    if (!this.cfg.fxBursts) return;
    this.emitRing('p-ring', x, y, [FX_COLORS.trail], FX.MISSILE_IMPACT_RING_COUNT, FX.MISSILE_IMPACT_RING_RADIUS, 30, 2.5, 0.18);
    this.emitBurst('p-circle', x, y, [FX_COLORS.trail], FX.MISSILE_IMPACT_SPARK_COUNT, 120, 2, 0.3);
  }

  /** 环绕球轨道残影：残影环随玩家平移 + 缓慢旋转；解锁护体球后可见（移动端关闭） */
  tickOrbitRing(player: FxPosLike, visible: boolean, dt: number): void {
    if (!this.cfg.fxTrails) {
      this.orbitRing.setVisible(false);
      this.orbitRingSecondary.setVisible(false);
      return;
    }
    this.orbitRing.setPosition(player.x, player.y).setVisible(visible);
    if (visible) this.orbitRing.angle += FX.ORBIT_RING_SPIN_DEG * dt;
    // TASK-36 双层轨道环内环：细暗反向慢旋
    this.orbitRingSecondary.setPosition(player.x, player.y).setVisible(visible);
    if (visible) this.orbitRingSecondary.angle += FX.ORBIT_RING_SECONDARY_SPIN_DEG * dt;
  }

  /**
   * NV-INTEG-FIX P0-5：提灯灯环 tick（跟随玩家 + 半径联动质变卡 auraRadius；随专武门控显隐）。
   * 灯环为领域可读性核心（⑦ 实测不可见项），不随 fxTrails 降级关闭（静态 1 Image，成本可忽略）。
   */
  tickLanternAura(player: FxPosLike, visible: boolean, radius: number): void {
    this.lanternAura.setPosition(player.x, player.y).setDisplaySize(radius * 2, radius * 2).setVisible(visible);
  }

  /**
   * NV-INTEG-FIX P0-5：圣徒左轮 tracer（fired 事件 → 月银曳光弹）。
   * 即时结算伤害已在上游生效（exclusive-math），本弹体纯表现（B6 欠账「即时结算无弹体」补口）；
   * 方向 = 最近活跃敌（与 projectile-weapon aimAngle 同语义），无敌时向上直射。
   */
  spawnRevolverTracer(player: FxPosLike, enemies: readonly FxPosLike[]): void {
    if (!this.cfg.fxBursts) return;
    let angle = -Math.PI / 2;
    let best = Number.POSITIVE_INFINITY;
    for (const e of enemies) {
      const d = (e.x - player.x) ** 2 + (e.y - player.y) ** 2;
      if (d < best) {
        best = d;
        angle = Math.atan2(e.y - player.y, e.x - player.x);
      }
    }
    const speed = 420; // EXCLUSIVE_WEAPONS.xw_revolver.params.speed 锚（视觉同速）
    this.spawnParticle('p-streak', player.x, player.y, FX_COLORS.dash, Math.cos(angle) * speed, Math.sin(angle) * speed, 2.5, 0.35);
  }

  /** TASK-36 环绕球尾迹：每球每节流拍发 1 颗原地淡出冷青光点（速度 0），球体绕行留下光之环 */
  tickOrbitTrails(source: OrbitTrailSource, dt: number): void {
    if (!this.cfg.fxTrails) return;
    this.orbitTrailAccum += dt * 1000;
    if (this.orbitTrailAccum < FX.ORBIT_TRAIL_INTERVAL_MS) return;
    this.orbitTrailAccum = 0;
    source.eachOrbPosition((x, y) => {
      this.emitBurst('p-circle', x, y, [FX_COLORS.trail], 1, 0, FX.ORBIT_TRAIL_SIZE, FX.ORBIT_TRAIL_LIFE);
    });
  }

  /** TASK-36 环绕球命中火花：全局节流（每 ORBIT_HIT_THROTTLE_MS ≤1 次，防 6 球高频刷屏） */
  orbitHit(x: number, y: number, now: number): void {
    if (!this.cfg.fxBursts) return;
    if (now < this.orbitHitThrottleUntil) return;
    this.orbitHitThrottleUntil = now + FX.ORBIT_HIT_THROTTLE_MS / 1000;
    this.emitBurst('p-circle', x, y, [FX_COLORS.trail], FX.ORBIT_HIT_SPARK_COUNT, 90, 1.8, 0.28);
  }

  /** 宝石磁吸拖尾：仅对磁吸半径内宝石节流发射冷青微光（移动端关闭） */
  tickGemTrails(gemPool: FxPoolLike<FxPosLike>, player: FxPosLike, magnetRadius: number, dt: number): void {
    if (!this.cfg.fxTrails) return;
    this.gemTrailAccum += dt * 1000;
    if (this.gemTrailAccum < FX.GEM_TRAIL_INTERVAL_MS) return;
    this.gemTrailAccum = 0;
    gemPool.eachActive((gem) => {
      const dx = gem.x - player.x;
      const dy = gem.y - player.y;
      if (dx * dx + dy * dy > magnetRadius * magnetRadius) return;
      this.emitBurst('p-circle', gem.x, gem.y, [FX_COLORS.trail], 1, 30, 2, FX.GEM_TRAIL_LIFE);
    });
  }

  /** 击杀溅射：颜色/形状按敌人类型分化（fx-spec.DEATH_BURST） */
  deathBurst(x: number, y: number, kind: EnemyKindId): void {
    if (!this.cfg.fxBursts) return;
    const spec = DEATH_BURST[kind];
    if (!spec) return;
    this.emitBurst(spec.frame, x, y, spec.colors, spec.count, spec.speed, spec.size, spec.life);
  }

  /** 宝石拾取爆点：小规模电光蓝喷点 */
  gemPickup(x: number, y: number): void {
    if (!this.cfg.fxBursts) return;
    this.emitBurst('p-circle', x, y, [FX_COLORS.gem], FX.GEM_PICKUP_COUNT, 90, 2.5, 0.3);
  }

  /** M3 治疗道具拾取发光：治疗绿 #43D17C 喷点（复用粒子池/帧，不新增 draw call；绿=治疗语义） */
  healPickup(x: number, y: number): void {
    if (!this.cfg.fxBursts) return;
    this.emitBurst('p-circle', x, y, [FX_COLORS.heal], FX.GEM_PICKUP_COUNT, 90, 2.5, 0.3);
  }

  /** 升级三选一出现：金 + 冷青双色喷点 + 金点扩散环（稀有/奖励语义） */
  levelUpBurst(x: number, y: number): void {
    if (!this.cfg.fxBursts) return;
    this.emitBurst('p-circle', x, y, [FX_COLORS.upgradeCyan, FX_COLORS.upgradeGold], FX.LEVELUP_COUNT, 120, 3, 0.55);
    this.emitRing('p-circle', x, y, [FX_COLORS.upgradeGold], 10, 66, 90, 2.5, 0.5);
  }

  /** Boss 出场：猩红金冲击环 + 金点喷发（霸体闪红由 PlayScene tween 承担） */
  bossEntrance(x: number, y: number): void {
    if (!this.cfg.fxBursts) return;
    this.emitRing('p-circle', x, y, [FX_COLORS.boss, FX_COLORS.bossGold], FX.BOSS_RING_COUNT, FX.BOSS_RING_RADIUS, 130, 3.5, 0.7);
    this.emitBurst('p-circle', x, y, [FX_COLORS.bossGold], 8, 100, 3, 0.6);
  }

  /** 冲击波涟漪：沿当前半径均匀分布、径向外扩的血橙红粒子（8s CD 稀有触发；TASK-36 加密提速 36/24 + speed 90 + size 4） */
  shockwaveRipple(x: number, y: number, radius: number): void {
    if (!this.cfg.fxBursts) return;
    const count = this.cfg.isMobile ? FX.RIPPLE_COUNT_MOBILE : FX.RIPPLE_COUNT;
    this.emitRing('p-circle', x, y, [FX_COLORS.shockwave], count, radius, FX.RIPPLE_SPEED, FX.RIPPLE_SIZE, 0.5);
  }

  /** 圣物占位闪光（局部粒子环，半径由 relic-field-runner 传入 260）；精致化归 B6 表现批，勿与技能通屏波混改。 */
  lanternFlash(x: number, y: number, radius: number): void {
    if (!this.cfg.fxBursts) return;
    this.emitRing('p-ring', x, y, [FX_COLORS.lanternFlash], 14, radius, 60, 3, 0.5);
    this.emitBurst('p-circle', x, y, [FX_COLORS.lanternFlashCore, FX_COLORS.lanternFlash], 10, 90, 2.5, 0.4);
  }

  /**
   * 技能特效 v3 · 仅 dv_lantern_flash 使用（交付单 §2）—— 通屏圣光四层：
   * ① 灯芯爆点（12px 冷青实心，0→满→消 0.12s）
   * ② 通屏波（屏幕平面正圆，半径 0 → **屏外值**，520ms，线宽 8→1）
   * ③ 屏边泛光（四边内侧 46px 冷青，0→0.35→0，560ms）
   * ④ 弹巢补满（腰部金环 30→14 收拢，0.3s）
   * ⑤ **星眩**（每敌头顶 3 颗冷青小星，0.5s；主理人 2026-11-30 批准补回）
   *
   * 为什么不让它继续用粒子小环：该技能**没有距离判定**（`castLanternFlash` 遍历全体敌，
   * `derivative-skills.ts:130`），表现必须读作「整屏被洗过」。半径由调用方传屏外值
   * （`lanternWaveMaxRadius(屏宽,屏高)`），**不再读 `xw_lantern.params.radius`** ——
   * 那是提灯武器自身的常驻光环，借来画技能会害玩家以为站在 90px 外安全（audit §2.1 P0）。
   *
   * 与 `lanternFlash`（圣物/旧调用，粒子小环）分列：`relic-field-runner.ts:86` 仍在用
   * 半径 260 的粒子环，改写它等于顺带把圣物改成通屏波（越界改动）。
   *
   * @param daze 星眩数据源（可选）。**复用本函数那张 `lanternGfx` 绘制 → draw call 增量 0**；
   *             不传则完全不影响既有四层（圣物/旧路径行为不变）。
   */
  lanternSkillFlash(x: number, y: number, maxRadius: number, daze?: LanternDazeSource): void {
    this.lanternX = x;
    this.lanternY = y;
    this.lanternMaxR = Math.max(0, maxRadius);
    this.lanternT = 0;
    this.lanternDaze = daze ?? null;
    this.drawLantern();
    // 屏边泛光（冷青）：与通屏波同帧起算，560ms 略长于 520ms 波 → 波出画框后还留一层余韵
    this.pushEdgeFlash(LANTERN_FX.vignetteAlpha, LANTERN_FX.vignetteMs, FX_COLORS.lanternFlash);
  }

  /** 可选 skill-ring-* 扩散叠层（缺帧 no-op；不占用粒子池） */
  playSkillRing(x: number, y: number, radius: number, frame: string): void {
    if (!this.cfg.fxBursts) return;
    const slot = pickFxAtlas((atlas, name) => sceneHasFrame(this.scene, atlas, name), frame, '');
    if (slot.frame !== frame) return;
    const img = this.skillRings.find((s) => !s.active) ?? this.skillRings[0];
    if (!img) return;
    img.setTexture(slot.atlas, slot.frame);
    img.clearTint();
    img.setPosition(x, y);
    img.ringMaxLife = FX.SKILL_RING_LIFE;
    img.ringLife = FX.SKILL_RING_LIFE;
    img.ringStart = Math.max(16, radius * 2 * 0.22);
    img.ringTarget = radius * 2;
    img.ringAlpha = 0.72;
    img.setDisplaySize(img.ringStart, img.ringStart);
    img.setAlpha(img.ringAlpha);
    img.setActive(true).setVisible(true);
  }

  /**
   * 提灯白边过曝（与 `lanternSkillFlash` 成对；交付单 §2「屏边泛光」+ audit §4.1「白边过曝」）。
   * 屏幕四边内侧纸白瞬闪 180ms（`FX.SHOCKWAVE_EDGE_FLASH_LIFE`，沿用既有白闪时长口径）。
   *
   * 半径参数**不再参与绘制**：屏边泛光是屏幕空间固定内缩 46px，与角色位置无关；
   * 参数保留是为了让调用方继续按「屏外值」传半径（交付单 §2 改法），未来若改回
   * 世界空间环可直接复用同一签名，不必再改派发点。
   */
  lanternEdgeFlash(_x: number, _y: number, _radius: number): void {
    this.pushEdgeFlash(1, FX.SHOCKWAVE_EDGE_FLASH_LIFE * 1000, FX_COLORS.paper);
  }

  /**
   * 血影突袭：路径月银 p-streak + ghost ×3 + 沿线银火（T2；不画技能环）。
   * dir 为单位向量；distance = 冲刺距离。
   */
  bloodDash(x: number, y: number, dirX: number, dirY: number, distance: number): void {
    if (!this.cfg.fxBursts) return;
    const ghosts = FX.SKILL_DASH_GHOST_COUNT;
    for (let i = 1; i <= ghosts; i += 1) {
      const t = i / (ghosts + 1);
      this.spawnParticle(
        'p-circle',
        x + dirX * distance * t,
        y + dirY * distance * t,
        FX_COLORS.dash,
        0,
        0,
        6,
        0.28,
        0.45,
      );
    }
    const sparks = FX.SKILL_DASH_SPARK_COUNT;
    for (let i = 0; i < sparks; i += 1) {
      const t = (i + 1) / (sparks + 1);
      this.spawnParticle(
        'p-streak',
        x + dirX * distance * t,
        y + dirY * distance * t,
        FX_COLORS.dash,
        dirX * 80,
        dirY * 80,
        3,
        0.22,
      );
    }
  }

  /** 冲刺途中补 1 条轨迹（节流由调用方负责） */
  bloodDashTrail(x: number, y: number, dirX: number, dirY: number): void {
    if (!this.cfg.fxBursts) return;
    this.spawnParticle('p-streak', x, y, FX_COLORS.dash, dirX * 40, dirY * 40, 2.5, 0.18);
  }

  /** 誓约回响：圣诗震荡环（双环由调用方隔 150ms 再调一次） */
  requiemWave(x: number, y: number, radius: number): void {
    if (!this.cfg.fxBursts) return;
    this.emitRing('p-ring', x, y, [FX_COLORS.lanternFlash], 12, radius, 50, 3, 0.45);
  }

  /** 誓约回响回血绿点 */
  requiemHeal(x: number, y: number): void {
    if (!this.cfg.fxBursts) return;
    this.emitBurst('p-circle', x, y, [FX_COLORS.heal], 6, 70, 2.4, 0.4);
  }

  /** 血月狂化：月银主体 + 暗红兽纹粒子（不翻红、不共用提灯环） */
  rageBurst(x: number, y: number): void {
    if (!this.cfg.fxBursts) return;
    this.emitBurst('p-diamond', x, y, [FX_COLORS.dash, FX_COLORS.rageBeast], FX.SKILL_RAGE_PARTICLE_COUNT, 90, 3, 0.5);
    for (let i = 1; i <= 3; i += 1) {
      const a = (i / 3) * Math.PI * 2;
      this.spawnParticle(
        'p-circle',
        x + Math.cos(a) * 18,
        y + Math.sin(a) * 18,
        FX_COLORS.dash,
        0,
        0,
        5,
        0.3,
        0.4,
      );
    }
  }

  /** TASK-36 冲击波最大半径白闪环：扩散到位的月蚀亮边（纸白短命） */
  shockwaveEdgeFlash(x: number, y: number, radius: number): void {
    if (!this.cfg.fxBursts) return;
    this.emitRing('p-circle', x, y, [FX_COLORS.paper], FX.SHOCKWAVE_EDGE_FLASH_COUNT, radius, 20, 3, FX.SHOCKWAVE_EDGE_FLASH_LIFE);
  }

  // ────────────────── 技能特效 v3 · 血月狂化倒数环（交付单 §5） ──────────────────

  /**
   * 狂化倒数环（**由行为层每帧驱动**，不是一次性爆发）。
   *
   * @param remainPct 剩余比例 = (rageUntil − now) / 6000，钳 [0,1]
   *                  （击杀延长会让剩余短暂 > 6000 → 必须钳，否则内圈比外圈还大）
   * @param ageMs     已生效毫秒 = 6000 − 剩余，只用于驱动开场 0→100→72 爆发
   *
   * 它**不是判定范围**（本技能已无接触光环），而是「状态还剩几秒」的**计时器**：
   * 外圈固定 = 状态存在；内圈线性缩到 0 = 结束。玩家不看 HUD 也能读秒
   * —— 这是交付单 §9 盲测的硬指标，故内圈必须线性（任何缓动都会让读秒失真）。
   */
  rageAura(x: number, y: number, remainPct: number, ageMs: number): void {
    this.rage = { x, y, remainPct: clamp01(remainPct), ageMs: Math.max(0, ageMs) };
    this.rageFadeT = -1;
    this.drawRage(1);
  }

  /** 狂化结束：0.2s 淡出并清图（交付单 §5「结束 0.2s 淡出」；不留残影） */
  rageAuraEnd(): void {
    if (!this.rage) return;
    this.rageFadeT = 0;
  }

  /**
   * 狂化击杀吸回：4 颗血珠从尸体飞向玩家，0.35s（交付单 §5）。
   * 速度用 `orbVelocityTo` 精确到点 —— 与「狂化期每击杀回 1 HP」同一节奏，
   * 缓动会读成「飘」，匀速才读成「被吸走」。
   */
  rageKillOrbs(fromX: number, fromY: number, toX: number, toY: number): void {
    if (!this.cfg.fxBursts) return;
    for (let i = 0; i < RAGE_FX.orbs; i += 1) {
      // 起点小抖动：4 颗完全重合会读成 1 颗粗点，抖动后才看得出是「4 颗」
      const sx = fromX + (Math.random() - 0.5) * ORB_SPREAD_PX;
      const sy = fromY + (Math.random() - 0.5) * ORB_SPREAD_PX;
      const v = orbVelocityTo(sx, sy, toX, toY);
      this.spawnParticle('p-circle', sx, sy, FX_COLORS.rageBeast, v.vx, v.vy, ORB_SIZE_PX, RAGE_FX.orbMs / 1000);
    }
  }

  /** TASK-36 蓄力脉冲提示：冲击波冷却最后 2s 玩家周围 60px 脉冲环（正弦呼吸，低透明；随 fxTrails） */
  tickShockwaveCharge(player: FxPosLike, secondsUntilReady: number, dt: number): void {
    if (!this.cfg.fxTrails) {
      this.chargePulse.setVisible(false);
      return;
    }
    const inLead =
      secondsUntilReady > 0 && secondsUntilReady <= FX.SHOCKWAVE_CHARGE_PULSE_LEAD_SECONDS;
    this.chargePulse.setPosition(player.x, player.y).setVisible(inLead);
    if (inLead) {
      this.chargePulsePhase += dt * Math.PI * 2; // 1Hz 呼吸
      const breath = FX.SHOCKWAVE_CHARGE_PULSE_ALPHA + Math.sin(this.chargePulsePhase) * 0.05;
      this.chargePulse.setAlpha(Math.max(0.08, Math.min(0.22, breath)));
    }
  }

  /** 当前活跃粒子数（bench draw call / 审计用） */
  get activeCount(): number {
    let n = 0;
    for (const p of this.particles) if (p.active) n += 1;
    return n;
  }

  /** 清空全部粒子（终局/场景关闭兜底；场景 destroy 亦会回收子对象） */
  clearAll(): void {
    for (const p of this.particles) {
      if (p.active) p.setActive(false).setVisible(false);
    }
    for (const img of this.skillRings) {
      img.setActive(false).setVisible(false);
    }
    // 技能特效 v3：几何层（提灯通屏波 / 屏边泛光 / 狂化倒数环）一并收口，
    // 否则终局瞬间会留下一圈停住的倒数环（场景切走后 Graphics 仍在显示列表里）
    this.lanternT = -1;
    this.lanternDaze = null;
    this.lanternGfx.clear().setVisible(false);
    this.edgeFlashes.length = 0;
    this.screenEdgeGfx.clear().setVisible(false);
    this.rage = null;
    this.rageFadeT = -1;
    this.rageGfx.clear().setVisible(false);
  }

  // —— 内部发射 ——

  /** 提灯四层重绘（灯芯 / 通屏波 / 弹巢环；每帧一次 clear+redraw，1 draw call） */
  private drawLantern(): void {
    const g = this.lanternGfx;
    const t = this.lanternT;
    const x = this.lanternX;
    const y = this.lanternY;
    g.clear().setVisible(true);

    // ① 灯芯爆点：0→满→消 0.12s（读数：「灯炸了一下」）
    const coreA = lanternCoreAlpha(t);
    if (coreA > 0) {
      g.fillStyle(hexToRgbInt(FX_COLORS.lanternFlash), coreA);
      g.fillCircle(x, y, LANTERN_FX.coreR);
    }

    // ② 通屏波：**屏幕平面正圆**（不压扁）—— 与誓约的贴地椭圆是两者最主要的识别差异
    //    （audit §9.3：提灯「光冲进来」，誓约「声音从脚下推出去」，不得改成椭圆）
    const waveA = lanternWaveAlpha(t);
    if (waveA > 0) {
      const r = lanternWaveRadius(t, this.lanternMaxR);
      if (r > 0) {
        g.lineStyle(lanternWaveWidth(t), hexToRgbInt(FX_COLORS.lanternFlash), waveA);
        g.strokeCircle(x, y, r);
      }
    }

    // ④ 弹巢补满：腰部金环 30→14 收拢 0.3s（金 = 弹巢/奖励语义，与冷青的「圣光」分色）
    if (t <= LANTERN_FX.ammoRingMs) {
      const ammoA = 1 - clamp01(t / LANTERN_FX.ammoRingMs);
      g.lineStyle(LANTERN_FX.ammoRingWidth, hexToRgbInt(FX_COLORS.upgradeGold), ammoA);
      g.strokeCircle(x, y + LANTERN_FX.ammoRingOffsetY, lanternAmmoRingRadius(t));
    }

    // ⑤ 星眩：**复用本张 Graphics**（draw call 增量 0），批量画每敌头顶的 3 颗冷青小星
    this.drawLanternDaze(g, t);
  }

  /**
   * 星眩批量绘制（每敌头顶 3 颗冷青四角星，0.5s）。
   *
   * 三件必须写清的事：
   * 1. **为什么用 Graphics 而不是每敌一个 sprite/粒子**：RV-C1（`enemy.ts`）—— 400 个描边 pass
   *    就是 400 次额外 pass，直接爆 ≤8 draw call 预算。本层是 1 张 Graphics（复用提灯那张，
   *    增量甚至为 0），每颗星是 1 条 8 顶点路径（不是 fillCircle —— 圆要 ~32 段，8 倍开销）。
   * 2. **为什么先数一遍可见数**：抽样步长 stride 依赖总数（`dazeStride`），
   *    两遍都只读、零分配；在 400 敌最坏情况下也只多 400 次比较。
   * 3. **为什么可以裁剪**：屏幕外的敌就算画了也看不见，纯浪费顶点 → 用相机 `worldView`
   *    （+ 星环外扩 margin）先剔掉。相机世界视口尚未初始化（宽高 0）时不裁剪，宁多画不空画。
   */
  private drawLanternDaze(g: Phaser.GameObjects.Graphics, t: number): void {
    const src = this.lanternDaze;
    if (!src) return;
    if (t > LANTERN_FX.dazeMs) return;
    const alpha = dazeAlpha(t);
    if (alpha <= 0.004) return;

    const view = this.scene.cameras?.main?.worldView;
    const cull = view !== undefined && view.width > 0 && view.height > 0;
    const margin = LANTERN_FX.dazeRingPad * 2 + LANTERN_FX.dazeStarSize * 2 + LANTERN_FX.dazeHeadPad;
    const cap = this.cfg.isMobile ? LANTERN_FX.dazeCapMobile : LANTERN_FX.dazeCapDesktop;

    let visible = 0;
    src.eachDazed((e) => {
      if (!cull || inDazeView(e, view, margin)) visible += 1;
    });
    if (visible === 0) return;

    const stride = dazeStride(visible, cap);
    const tint = hexToRgbInt(FX_COLORS.lanternFlash); // 冷青（= 提灯语义色）
    g.fillStyle(tint, alpha);
    let seen = 0;
    src.eachDazed((e) => {
      if (cull && !inDazeView(e, view, margin)) return;
      const draw = seen % stride === 0;
      seen += 1;
      if (!draw) return;
      const cy = dazeRingCenterY(e.y, e.displayHeight);
      const r = dazeRingRadius(e.displayWidth);
      for (let k = 0; k < LANTERN_FX.dazeStars; k += 1) {
        const a = dazeStarAngle(k, LANTERN_FX.dazeStars, t);
        fillStarPath(g, e.x + Math.cos(a) * r, cy + Math.sin(a) * r, a, LANTERN_FX.dazeStarSize);
      }
    });
  }

  /** 压入一条屏幕边缘闪光（冷青泛光 / 纸白过曝可同时存在 → 最多 2 条） */
  private pushEdgeFlash(peak: number, ms: number, color: string): void {
    if (this.edgeFlashes.length >= 2) this.edgeFlashes.shift();
    this.edgeFlashes.push({ t: 0, peak, ms, color });
    this.drawScreenEdge();
  }

  /** 屏边泛光重绘：四边内侧各 EDGE_BANDS 条递减带（屏幕空间，与角色位置无关） */
  private drawScreenEdge(): void {
    const g = this.screenEdgeGfx;
    g.clear();
    if (this.edgeFlashes.length === 0) {
      g.setVisible(false);
      return;
    }
    g.setVisible(true);
    const w = this.cfg.designWidth;
    const h = this.cfg.designHeight;
    const bandW = LANTERN_FX.vignetteInset / EDGE_BANDS;
    for (const e of this.edgeFlashes) {
      const a = edgeFlashAlpha(e.t, e.ms, e.peak); // 0 → peak → 0
      if (a <= 0.004) continue;
      const tint = hexToRgbInt(e.color);
      for (let i = 0; i < EDGE_BANDS; i += 1) {
        const bandA = a * EDGE_BAND_ALPHA[i]!;
        const d = bandW * i; // 自屏幕边缘向内的第 i 条带
        g.fillStyle(tint, bandA);
        g.fillRect(0, d, w, bandW); // 上
        g.fillRect(0, h - d - bandW, w, bandW); // 下
        g.fillRect(d, 0, bandW, h); // 左
        g.fillRect(w - d - bandW, 0, bandW, h); // 右
      }
    }
  }

  /** 狂化环重绘（alphaMul < 1 = 结束淡出中） */
  private drawRage(alphaMul: number): void {
    const r = this.rage;
    if (!r) return;
    const g = this.rageGfx;
    g.clear().setVisible(true);
    const darkRed = hexToRgbInt(FX_COLORS.rageBeast); // 暗红 token（PALETTE.enemyZombie）
    const bright = hexToRgbInt(RAGE_FX.innerStrokeColor); // #E06A4E（交付单 §5 直接指定）

    // 外圈固定半径 72（纵压 0.45）：表示「状态存在」
    const outer = rageEllipse(RAGE_FX.ringR);
    g.lineStyle(RAGE_FX.outerWidth, darkRed, RAGE_FX.outerAlpha * alphaMul);
    g.strokeEllipse(r.x, r.y, outer.rx * 2, outer.ry * 2);

    // 内圈：72 → 0 线性走完 6s（填充 α0.30 + 亮描边 2.6）
    const innerR = rageInnerRadius(r.remainPct);
    if (innerR > 0.5) {
      const inner = rageEllipse(innerR);
      g.fillStyle(darkRed, RAGE_FX.innerFillAlpha * alphaMul);
      g.fillEllipse(r.x, r.y, inner.rx * 2, inner.ry * 2);
      g.lineStyle(RAGE_FX.innerStrokeWidth, bright, alphaMul);
      g.strokeEllipse(r.x, r.y, inner.rx * 2, inner.ry * 2);
    }

    // 开场爆发环 0→100→72（0.3s）：收束完成时正好落在外圈上，衔接不跳变
    if (r.ageMs < RAGE_FX.burstMs) {
      const burst = rageEllipse(rageBurstRadius(r.ageMs));
      g.lineStyle(RAGE_FX.innerStrokeWidth, bright, rageBurstAlpha(r.ageMs) * alphaMul);
      g.strokeEllipse(r.x, r.y, burst.rx * 2, burst.ry * 2);
    }
  }

  /** 随机方向爆发（每颗粒子独立角度/速度/颜色） */
  private emitBurst(
    frame: ParticleFrameName,
    x: number,
    y: number,
    colors: readonly string[],
    count: number,
    speed: number,
    size: number,
    life: number,
  ): number {
    let emitted = 0;
    for (let i = 0; i < count; i += 1) {
      const a = Math.random() * Math.PI * 2;
      const s = speed * (0.6 + Math.random() * 0.8);
      if (this.spawnParticle(frame, x, y, pickColor(colors), Math.cos(a) * s, Math.sin(a) * s, size, life)) {
        emitted += 1;
      }
    }
    return emitted;
  }

  /** 圆周环爆发：均匀分布在半径圆周、速度径向向外（涟漪/出场环） */
  private emitRing(
    frame: ParticleFrameName,
    x: number,
    y: number,
    colors: readonly string[],
    count: number,
    radius: number,
    speed: number,
    size: number,
    life: number,
  ): number {
    let emitted = 0;
    for (let i = 0; i < count; i += 1) {
      const a = (i / count) * Math.PI * 2;
      const px = x + Math.cos(a) * radius;
      const py = y + Math.sin(a) * radius;
      if (this.spawnParticle(frame, px, py, pickColor(colors), Math.cos(a) * speed, Math.sin(a) * speed, size, life)) {
        emitted += 1;
      }
    }
    return emitted;
  }

  /** 找第一个空闲粒子并配置（池满 reject；形状帧基准 8×8，streak 12×4 按视觉接受） */
  private spawnParticle(
    frame: ParticleFrameName,
    x: number,
    y: number,
    color: string,
    vx: number,
    vy: number,
    size: number,
    life: number,
    initialAlpha = 1,
  ): boolean {
    for (const p of this.particles) {
      if (p.active) continue;
      p.setTexture('fx-ambient', frame);
      p.setPosition(x, y);
      p.setTint(hexToRgbInt(color));
      p.setScale(size / 8);
      p.setAngle((Math.atan2(vy, vx) * 180) / Math.PI);
      p.vx = vx;
      p.vy = vy;
      p.maxLife = life;
      p.life = life;
      p.baseAlpha = initialAlpha;
      p.setAlpha(initialAlpha);
      p.setActive(true).setVisible(true);
      return true;
    }
    return false;
  }
}
