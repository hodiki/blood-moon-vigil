/**
 * config/balance/fx.ts —— 画面特效常量
 *
 * balance.ts 域拆分（EG-1）纯搬移：数值与注释原样保留，不改任何行为。
 */

/**
 * 画面特效（TASK-28 美术表现力专项升级 · Phase 6 穿插）。
 * 所有特效常量收敛于此（ARCH §2 唯一配置来源）；色值一律取 PALETTE/BOSS/GEM token（token 统一来源纪律）。
 * 粒子池上限由 runtime-config.maxParticles 驱动（桌面 200 / 移动 100）；拖尾类（fxTrails=false）移动端关闭后池负载大幅下降。
 * 纯时长/数量为视觉参数，不触碰任何 GDD 数值（GDD 数值表在 §敌面板/武器/生成器/升级池）。
 */
export const FX = {
  /** 粒子池双端预算硬上限（桌面 200 / 移动 100 由 runtime-config 覆盖；此为口径值，用于单测/审计断言） */
  PARTICLE_BUDGET: 200,
  /** 通用粒子寿命 s */
  PARTICLE_LIFE: 0.45,
  /** 飞弹拖尾（TASK-36：点→彗尾 p-streak）：发射间隔 ms / 粒子寿命 s / 每枚每拍粒子数 / 帧 */
  TRAIL_INTERVAL_MS: 70,
  TRAIL_LIFE: 0.32,
  TRAIL_COUNT_PER_MISSILE: 1,
  TRAIL_FRAME: 'p-streak',
  /** TASK-36 飞弹发射喷涌：喷点数（开火小 puff，呼应提灯冷青） */
  MISSILE_LAUNCH_PUFF_COUNT: 3,
  /** TASK-36 飞弹命中反馈：冷青冲击环（粒子数/半径）+ 火花（粒子数） */
  MISSILE_IMPACT_RING_COUNT: 6,
  MISSILE_IMPACT_RING_RADIUS: 12,
  MISSILE_IMPACT_SPARK_COUNT: 4,
  /** 环绕球轨道残影（环）：外环透明度 / 转速 deg/s；TASK-36 双层环（内环反向慢旋） */
  ORBIT_RING_ALPHA: 0.26,
  ORBIT_RING_SPIN_DEG: 24,
  ORBIT_RING_SECONDARY_ALPHA: 0.12,
  ORBIT_RING_SECONDARY_OFFSET: 12,
  ORBIT_RING_SECONDARY_SPIN_DEG: -12,
  /** TASK-36 环绕球尾迹：节流 ms / 寿命 s / 粒子尺寸（原地淡出渐隐光点） */
  ORBIT_TRAIL_INTERVAL_MS: 140,
  ORBIT_TRAIL_LIFE: 0.25,
  ORBIT_TRAIL_SIZE: 2.2,
  /** TASK-36 环绕球命中火花：粒子数 / 全局节流 ms（防高频刷屏） */
  ORBIT_HIT_SPARK_COUNT: 3,
  ORBIT_HIT_THROTTLE_MS: 200,
  /** 宝石磁吸拖尾：发射间隔 ms / 粒子寿命 s */
  GEM_TRAIL_INTERVAL_MS: 150,
  GEM_TRAIL_LIFE: 0.2,
  /** 冲击波涟漪（TASK-36 加密提速）：环上粒子数（桌面 36 / 移动 24 降档）/ 外扩速度 / 粒子尺寸 */
  RIPPLE_COUNT: 36,
  RIPPLE_COUNT_MOBILE: 24,
  RIPPLE_SPEED: 90,
  RIPPLE_SIZE: 4,
  /** TASK-36 冲击波最大半径白闪环：粒子数 / 寿命 s（月蚀亮边） */
  SHOCKWAVE_EDGE_FLASH_COUNT: 12,
  SHOCKWAVE_EDGE_FLASH_LIFE: 0.18,
  /** TASK-36 蓄力脉冲提示（随 fxTrails 开关）：alpha / 半径 px / 提前提示秒 */
  SHOCKWAVE_CHARGE_PULSE_ALPHA: 0.15,
  SHOCKWAVE_CHARGE_PULSE_RADIUS: 60,
  SHOCKWAVE_CHARGE_PULSE_LEAD_SECONDS: 2,
  /** Boss 出场：冲击环粒子数 / 半径 px */
  BOSS_RING_COUNT: 22,
  BOSS_RING_RADIUS: 90,
  /** 升级粒子：数量（金 + 冷青双色） */
  LEVELUP_COUNT: 16,
  /** 宝石拾取爆点：数量 */
  GEM_PICKUP_COUNT: 6,
  /**
   * 主动技姿态叠层（表现层，不挡移动、不延迟伤害；gdd-active-skill §3.1 无蓄力资源）。
   * 默认 combo：skill-a → skill-b → idle。艾德蒙改为按技 hold 单帧，禁止 a/b 连播。
   */
  SKILL_POSE_A_MS: 300,
  SKILL_POSE_B_MS: 150,
  /** 誓约回响双环间隔 ms（asset-spec §3.2） */
  SKILL_REQUIEM_RING_GAP_MS: 150,
  /** 血月狂化体型倍率（asset-spec §3.2；主体仍月银白，不靠 PNG 放大） */
  SKILL_RAGE_SCALE: 1.1,
  /** 血影突袭残影数（asset-spec §3.2 ghost ×3） */
  SKILL_DASH_GHOST_COUNT: 3,
  /** 血影突袭沿线银火粒数 */
  SKILL_DASH_SPARK_COUNT: 8,
  /** 血月狂化兽纹粒子数 */
  SKILL_RAGE_PARTICLE_COUNT: 10,
  /** 可选 skill-ring-* 扩散叠层寿命（秒）；缺帧则 no-op，粒子环仍在 */
  SKILL_RING_LIFE: 0.35,
  /** 血月狂化周身环半径（非清屏半径；asset-spec 兽影形态） */
  SKILL_RAGE_RING_RADIUS: 56,
  /** Boss 出场姿态时长 ms（有 `-entrance` 帧时切姿态；尊者无后缀仍闪红） */
  BOSS_ENTRANCE_MS: 500,

  /*
   * ── 技能特效 v3（dev-handoff-skill-fx-v1.md §8，2026-11-25）──────────────────
   * 交付单原表只有 LANTERN / RAGE 两组落在第 1 批；其余（DASH / ECHO / READY /
   * REVOLVER / SNIPE / JUDGMENT）等对应批次再入表，本批不预埋。
   * 表内若有交付单正文给出、而 §8 汇总表未列的数值（如灯芯 12px、屏边 46px、
   * 弹巢 30→14、内外圈透明度/线宽、血珠飞行 350ms），一律**补登在此**并标注来源，
   * 以守住「FX 代码零魔数」纪律（§2 通用纪律 3）。
   */

  /**
   * 破旧提灯技 `dv_lantern_flash`（交付单 §2 / §8）。
   * 半径不在此表：调用方按**屏外值** `lanternWaveMaxRadius(屏宽,屏高)` 传入
   * （= max(屏宽,屏高) × waveRadiusFactor），因为该技能无距离判定（全体眩晕）。
   */
  SKILL_FX_LANTERN: {
    /** 通屏波走完 0 → 屏外 的总时长 ms */
    waveMs: 520,
    /** 通屏波线宽 8 → 1（视觉「光洗过整屏」的衰减） */
    waveFrom: 8,
    waveTo: 1,
    /** 通屏波半径系数：0 → max(屏宽,屏高) × 0.52（超出画框） */
    waveRadiusFactor: 0.52,
    /** 灯芯爆点 0 → 满 → 消 时长 ms（交付单 §2：0.12s） */
    coreMs: 120,
    /** 灯芯爆点半径 px（交付单 §2：12px 冷青实心圆；§8 未列，补登） */
    coreR: 12,
    /** 屏边泛光 0 → 0.35 → 0 时长 ms（交付单 §2：560ms） */
    vignetteMs: 560,
    /** 屏边泛光峰值透明度（交付单 §2：0.35） */
    vignetteAlpha: 0.35,
    /** 屏边泛光「四边内侧」厚度 px（交付单 §2：46px；§8 未列，补登） */
    vignetteInset: 46,
    /** 弹巢补满金环收拢时长 ms（交付单 §2：0.3s） */
    ammoRingMs: 300,
    /** 弹巢补满金环半径 30 → 14 收拢（交付单 §2 原文；§8 未列，补登） */
    ammoRingFrom: 30,
    ammoRingTo: 14,
    /** 弹巢补满金环线宽（交付单未规定，工程补登：细环才读作「补弹」而非「范围」） */
    ammoRingWidth: 2,
    /** 弹巢补满金环相对角色锚点的纵向偏移 px（交付单 §2「腰部」；角色锚点在画布中心 → 上移 10 到腰） */
    ammoRingOffsetY: -10,

    /*
     * ── 星眩（每敌头顶一圈冷青小星，状态反馈）────────────────────────────────
     * 交付单 §2 参数表**未列**这一项（v3 定稿时删掉了 spec v1 §3.1 的「全体敌人头顶转星 2.0s」），
     * 由**主理人 2026-11-30 批准补回**，时长改为 0.5s（原 spec 写 2.0s）。
     * 三秒盲测的硬指标「所有敌人被定住」缺了它就不达标 —— 通屏波只说明「光洗过整屏」，
     * 落在敌人身上的持续反馈才说明「他们都动不了」。
     *
     * ⚠ 性能纪律（`enemy.ts` RV-C1：400 个描边 pass 直接爆 draw call 预算）：
     * 星眩**绝不为每个敌各起 sprite/粒子**。实现是复用提灯那张 Graphics
     * （`lanternGfx`，depth 84）批量画 → **draw call 增量 = 0**；成本随敌数增长的是
     * 「路径条数」（= 敌数 × dazeStars），故再用视口裁剪 + 上方两个 cap 兜住。
     */
    /** 星眩持续 ms（主理人 2026-11-30：0.5s） */
    dazeMs: 500,
    /** 每敌星星颗数（3 颗绕头顶一圈 → 「转星」读法，2 颗会读成一对眼睛） */
    dazeStars: 3,
    /** 单颗星的外半径 px（8 顶点四角星的外侧顶点；内顶点 = ×dazeStarInner） */
    dazeStarSize: 3.6,
    /** 四角星内顶点 / 外顶点半径比（0.3 = 尖角细长，读作「闪」而不是「方点」） */
    dazeStarInner: 0.3,
    /** 星星绕头顶旋转角速度 rad/s（≈1Hz 一圈 → 肉眼读得出在转，不晃眼） */
    dazeSpinRadPerSec: 6.28,
    /** 星环半径 = 敌 sprite 半宽 + 该 pad px（贴着剪影外缘，不压住头部像素） */
    dazeRingPad: 3,
    /** 星环中心相对敌 sprite **顶边**再上移 px（「头顶上方」而不是压在头上） */
    dazeHeadPad: 4,
    /** 渐入 ms（瞬时弹出会读成一次闪白，60ms 渐入才读成「星星转出来」） */
    dazeRampMs: 60,
    /** 渐出 ms（0.5s 硬切会在 500ms 那一帧整体跳掉 → 提前 160ms 线性收） */
    dazeFadeMs: 160,
    /**
     * 同时绘制的星眩敌数上限（**桌面 128 / 移动 64**）。
     * 推导：星眩路径条数 = cap × dazeStars → 384 / 192，正好是既有粒子池上限
     * （`maxParticles` 200 / 100）的 ≈2 倍。即「星眩层最多与已通过预算的粒子层同量级 ×2」，
     * 不引入新的预算等级；超出的敌按 stride 抽样（见 `dazeStride`），不是丢掉。
     */
    dazeCapDesktop: 128,
    dazeCapMobile: 64,
  },

  /**
   * 血月狂化 `dv_blood_rage`（交付单 §5 / §8）。
   * 贴地倒数环**不是判定范围**（本技能无接触光环），是「状态还剩几秒」的计时器，
   * 故环大小可自由定，不必与任何判定对齐。
   */
  SKILL_FX_RAGE: {
    /** 狂化窗口 ms（= 6s；remainPct 的分母） */
    durMs: 6000,
    /** 外圈固定半径 px（内圈从该值线性收到 0） */
    ringR: 72,
    /** 贴地椭圆纵向压扁系数（外圈与内圈同一压扁） */
    squash: 0.45,
    /** 开场爆发 0 → peak → ringR 收束时长 ms（交付单 §5：0.3s） */
    burstMs: 300,
    /** 开场爆发峰值半径 px（交付单 §5：0→100→72） */
    peak: 100,
    /** 身体描边结束淡出 ms（交付单 §5：0.2s） */
    outlineMs: 200,
    /** 击杀吸回血珠颗数（交付单 §5：4 颗） */
    orbs: 4,
    /** 血珠从尸体飞向玩家时长 ms（交付单 §5：0.35s；§8 未列，补登） */
    orbMs: 350,
    /** 外圈固定环透明度 α0.22（交付单 §5；§8 未列，补登） */
    outerAlpha: 0.22,
    /** 外圈固定环线宽 1（交付单 §5；§8 未列，补登） */
    outerWidth: 1,
    /** 内圈倒计时填充透明度 α0.30（交付单 §5；§8 未列，补登） */
    innerFillAlpha: 0.3,
    /** 内圈亮描边线宽 2.6（交付单 §5；§8 未列，补登） */
    innerStrokeWidth: 2.6,
    /** 内圈亮描边色 #E06A4E —— 交付单 §5 直接指定（非 PALETTE 令牌，来源标注） */
    innerStrokeColor: '#E06A4E',
  },
} as const;
