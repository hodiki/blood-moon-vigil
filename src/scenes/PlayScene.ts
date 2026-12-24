/**
 * scenes/PlayScene.ts —— 唯一玩法场景（ADR-003：单场景 + 四态状态机）
 *
 * 职责（ARCH §3.1）：装配各系统（状态/输入/玩家/地图/敌人池/武器/生成器/相机/HUD/结算），
 * update 只做「按状态机转发」——非 RUNNING 第一行短路（ADR-003）。
 * 业务逻辑在各子模块；本场景只做装配、碰撞接线与事件订阅。
 *
 * E4 装配（收束与性能达标）：
 * - E4-S1 HUD：DOM 覆盖层（等级/经验/HP/武器槽/暂停键 + Boss 顶部血条），0 draw call
 * - E4-S2 Boss「血月尊者」：同池复用（weapons 自动可命中）、0.5s 霸体闪红、猩红金程序贴图
 * - E4-S3 6:00 收束：spawner.onBossTime → 清场 + Boss 出场；Boss 击杀→胜利终局、
 *   玩家死亡→失败终局（GAMEOVER 四态机）
 * - E4-S4 结算页：game:over { stats } → ResultsOverlay；再来一局/返回启动事件
 * - E4-S5 性能基准：`?bench=1` 36s 峰值压力（20× 时缩放 + 三武器全开 + 玩家免死），
 *   记录 avg/min fps、实体峰值、draw call 估算 → window.__BENCH_RESULT__
 */

import Phaser from 'phaser';
import { GameState, GamePhase } from '@/core/game-state';
import { resetGameEvents, GameEvents, GameEvent } from '@/core/events';
import { getRuntimeConfig, type RuntimeConfig } from '@/config/runtime-config';
import { BOSS, BOSSES, ENEMY_CONFIGS, MOON_AVATAR, PALETTE, HEROES, MAP_CONFIGS, WEAPON_CONFIGS, FX, HERO_EXCLUSIVE_PAIRS, EXCLUSIVE_TO_DERIVATIVE, EXCLUSIVE_WEAPONS, DERIVATIVE_SKILLS, XP_CASE, type HeroId, type MapId, type WeaponId, } from '@/config/balance';
import { defaultExclusiveFor } from '@/weapons/loadout';
import { getSelectedHero, getSelectedMap } from '@/config/session-selection';
import { detectIsMobile } from '@/utils/device';
import { clampDelta } from '@/core/time';
import { hexToRgbInt } from '@/utils/math';
import type { InputSource } from '@/input/input-source';
import { KeyboardInput } from '@/input/keyboard-input';
import { TouchInput } from '@/input/touch-input';
import { RageBuff } from '@/active-skill/active-skill-effects';
import { Player } from '@/player/player';
import { MapSystem, DECAL_COUNT_DESKTOP, DECAL_COUNT_MOBILE } from '@/map/map';
import { createArcadePool, type ArcadePoolLike } from '@/core/object-pools';
import { Enemy } from '@/enemies/enemy';
import { Boss } from '@/enemies/boss';
import { EnemyAiDirector } from '@/enemies/enemy-ai-runtime';
import { EliteSkillDirector, type EliteEnemyLike } from '@/enemies/elite-skill-runtime';
import { OathkeeperRuntime } from '@/weapons/companion/oathkeeper-runtime';
import { OathkeeperViewSprite } from '@/weapons/companion/oathkeeper-view-sprite';
import { TelegraphLayer } from '@/fx/telegraph-layer';
import { BossSkillConsumer } from '@/scenes/run/boss-skill-consumer';
import { corruptHealMultFor } from '@/config/balance';
import { moonAvatarTriggerDue } from '@/enemies/boss-math';
import { WeaponSystem } from '@/weapons/weapon-system';
import { EnemySpawner, splitGemCluster } from '@/spawner/enemy-spawner';
import { XpGem } from '@/xp/xp-gem';
import { XpManager } from '@/xp/xp-manager';
import { HealPickup } from '@/xp/heal-pickup';
import { HealManager } from '@/xp/heal-manager';
import { UpgradeState } from '@/upgrade/upgrade-pool';
import { DerivativeSkillController } from '@/active-skill/derivative/derivative-controller';
import { computeTreeApplication, ledgerFromSaveData, type TreeApplication } from '@/progression/tree-state';
import { resonancePairByExclusive } from '@/config/balance';
import { resonanceSanctuaryBonus } from '@/weapons/resonance/resonance-math';
import { playerEnemyContact, type ContactEnemy } from '@/combat/contact';
import { LevelUpOverlay } from '@/ui/levelup-overlay';
import { Hud, createHud } from '@/ui/hud';
import { ResultsOverlay, createResultsOverlay } from '@/ui/results-overlay';
import { PauseOverlay, createPauseOverlay } from '@/ui/pause-overlay';
import { getOverlayHost } from '@/ui/overlay-host';
import { showResonanceFreeze } from '@/ui/resonance-freeze';
import { RunStats } from '@/stats/run-stats';
import { readRestartCount } from '@/stats/session-stats';
import { CodexTracker, eventEntriesForMapCleared } from '@/codex/codex';
import { calculateMeritPoints } from '@/stats/merit';
import { loadSave, writeSave, recordMapCleared, type SaveData } from '@/stats/save';
import { createProceduralTextures } from '@/fx/procedural-textures';
import { sceneHasFrame } from '@/fx/external-atlas';
import { createCharacterAnims, tickPlayer as tickPlayerAnim, tickEnemy as tickEnemyAnim, hasCharacterFrame } from '@/fx/anim';
import { skillPoseStanceForExclusive } from '@/fx/skill-pose';
import { FxManager } from '@/fx/fx-manager';
import { StatusMarkerLayer } from '@/fx/status-markers';
import { FloatTextLayer } from '@/fx/float-text';
import { bossEntranceFrameName } from '@/fx/skill-pose';
import { AudioManager } from '@/audio/audio-manager';
import { bindAudioEvents } from '@/audio/audio-events';
import { NarrativeDispatcher } from '@/narratives/narrative-dispatcher';
import { DEFAULT_NARRATIVE_BINDINGS } from '@/narratives/narrative-bindings';
import { SHOW_OPEN_BANNER, prologueScreensForMap } from '@/narratives/narratives';
import { PrologueOverlay, createPrologueOverlay } from '@/ui/prologue-overlay';
import { ExclusiveSelectOverlay } from '@/ui/exclusive-select-overlay';
import { RelicDirector } from '@/relics/relic-runtime';
import { RelicFieldRunner } from '@/scenes/run/relic-field-runner';
import type { ExclusiveWeaponBehavior } from '@/weapons/exclusive/exclusive-behaviors';
import { BenchSmokeRunner } from '@/scenes/run/bench-smoke-runner';
import { ExclusiveRunAssembler } from '@/scenes/run/exclusive-run-assembler';
import { UpgradeFlowController, type UpgradeChosenPayload } from '@/scenes/run/upgrade-flow-controller';
import { DerivativeCastBridge } from '@/scenes/run/derivative-cast-bridge';
import { KillLootConsumer } from '@/scenes/run/kill-loot-consumer';
import { TreeApplier } from '@/scenes/run/tree-applier';

/**
 * E4-S5 基准：20× 时缩放 —— 36 真实秒 ≈ 720 局时秒（2 局；6:00 Boss 收束覆盖）。
 * TASK-31 收尾（rhythm-pace-adj §6）：BENCH_DURATION_MS 60_000→36_000，
 * 36s = 完整 1 局 + Boss 战全程 + 第 2 局爬升，峰值段（300–360 局时 = 15–18 真实秒）有 18s 持续采样。
 */
const BENCH_TIME_SCALE = 20;
/** W-3：化身判定窗口上界（= BOSS_TIME 360s；spawner-v2 §⑥-5 同帧常规优先口径） */
const BOSS_TIME_GATE = 360;

export class PlayScene extends Phaser.Scene {
  /** P0-1 修复（AI 自动化测试报告 2026-09-02）：W-F1 拆分时 constructor 整体遗失导致场景 key 回退类名，
   *  BootScene scene.start('Play') 找不到目标 → 点击开始黑屏。显式注册 'Play'。 */
  constructor() {
    super('Play');
  }
  private state!: GameState;
  private inputSource!: InputSource;
  private player!: Player;
  private mapSystem!: MapSystem;
  private cfg!: RuntimeConfig;
  private enemyPool!: ArcadePoolLike<Enemy>;
  private weaponSystem!: WeaponSystem;
  private spawner!: EnemySpawner;
  private gemPool!: ArcadePoolLike<XpGem>;
  private xp!: XpManager;
  /** M3 治疗道具：池 + 掉落/拾取管理器（content-design-outline §7；随修女被动落地） */
  private healPool!: ArcadePoolLike<HealPickup>;
  private healManager!: HealManager;
  private upgradeState!: UpgradeState;
  private overlay!: LevelUpOverlay;
  private hud!: Hud;
  private results!: ResultsOverlay;
  /** Phase 6 音频：暂停菜单（静音/减少闪烁/触觉共用入口，audio-bible §6） */
  private pauseOverlay!: PauseOverlay;
  /** Phase 6 音频：事件 → AudioManager 接线解绑（配合 resetGameEvents 纪律） */
  private unbindAudioEvents: (() => void) | null = null;
  private stats = new RunStats();
  /** 当前 Boss（6:00 出场；null = 未出场；持有方 = bossConsumer，原字段已搬移） */
  private get boss(): Boss | null {
    return this.bossConsumer.boss;
  }
  /** TASK-28 特效管理器（粒子池 ≤ cfg.maxParticles + 血月/渐晕常驻） */
  private fx!: FxManager;
  /** 特殊行为标记（尸巫光环 / 猎手警告线 / 侍僧符文 / 状态小点） */
  private markers!: StatusMarkerLayer;
  /** P2-7② 世界内短飘字层（Boss 免疫飘「免疫」；共享飘字管线底座） */
  private floatTexts!: FloatTextLayer;
  /** TASK-28 冲击波涟漪上升沿检测（active 从 false→true 时触发一次涟漪） */
  private shockwaveWasActive = false;
  /** B5-W4 衍生技控制器（替代旧 4 技 ActiveSkill 运行时；EG-2 归档） */
  private derivativeController!: DerivativeSkillController;
  /** W-1 特殊行为 AI 运行时（光环/召唤/冲锋；enemy-ai-runtime） */
  private aiDirector!: EnemyAiDirector;
  /** W-16 精英技能运行时（五精英技能化 + MN-20 打断） */
  private eliteDirector!: EliteSkillDirector;
  /** W-13 telegraph 演出基座（扇形/预警圈/警告线/阵纹，程序化） */
  private telegraphs!: TelegraphLayer;
  /** W-D/W-15 Boss 五槽运行时（消费端拆分到 run/boss-skill-consumer；场景只装配端口与步进） */
  private readonly bossConsumer = new BossSkillConsumer();
  /** W-14 宝藏实体（驮尸全灭落地；拾取 = offer 直发 MN-21；TTL 30s） */
  private treasure: { x: number; y: number; age: number } | null = null;
  /** W-4 守誓者运行时（FQ-2：薇奥莱+圣铃开局自带；索敌切换/承伤转移/撕咬/墓碑） */
  private oathkeeper!: OathkeeperRuntime;
  /** NV-ENG-EXEC-25 批 E 守誓者可视化壳（唯一持有其精灵；决策器 `oathkeeper-view.ts` 的消费端） */
  private oathkeeperView!: OathkeeperViewSprite;
  /** W-4 血渍减速区（忏悔者弹着点；60px/2s/减速 15%，工程锚） */
  private bloodstains: Array<{ x: number; y: number; until: number }> = [];
  /** W-3 MN-12：血月化身本局已触发（5% 判定 once；常规 Boss 优先口径 §⑥-5） */
  private avatarTriggeredThisRun = false;
  /** W-3：化身判定节拍（1s 一次；工程锚） */
  private avatarRollAcc = 0;
  /** E4-S1 当前角色（开局从 session-selection 读取） */
  private heroId: HeroId = 'hero_edmund';
  /** E4-S1 当前地图（开局从 session-selection 读取；相机/玩家 clamp 按 MAP_CONFIGS 尺寸） */
  private mapId: MapId = 'map_graveyard';
  // B5-W3 树质变节点运行时状态
  /** Q-c/Q-e：天赋复活剩余次数 */
  private treeReviveRemaining = 0;
  /** Q-f1/f2/f3：首精英额外 offer 次数与消费标记 */
  private treeEliteOffers = 0;
  private treeEliteOfferConsumed = false;
  /** Q-s1：开局窗口截止局时 s（-1 = 未点亮） */
  private treeS1UntilElapsed = -1;
  /** P1-5 R-5 圣域达成标记（refreshSanctuaryOverlap 每帧据此写 dynamicDamageReductionPct） */
  private r5SanctuaryAchieved = false;
  /** P1-11 Q-s4 双灯并祀：P4 卡前移旗（树应用写回） */
  private treeS4Active = false;
  /** Q-s3：遗言余烬（首次 HP 归零事件 + 终局折算） */
  private treeS3Active = false;
  /** 当前树应用快照（HUD/结算数据接口） */
  private treeApp: TreeApplication | null = null;
  /** 誓约回响第二环 delayedCall（场景销毁时移除） */
  private requiemRingTimer: Phaser.Time.TimerEvent | null = null;
  /** E4-S2 血月狂化 buff（8s 窗口；玩家死亡/重开清空） */
  private rage = new RageBuff();
  private rageExtraSeconds = 0;
  /** E4-S3 主动技运行时配置（升级分支改写；效果结算统一读本类） */
  /** E4-S5 已拥有武器 id（初始武器 + 解锁；v2 抽取上下文） */
  private ownedWeaponIds: WeaponId[] = [];
  /** E4-S6 图鉴追踪器（单会话内存态；持久化走 save） */
  private codex = new CodexTracker();
  /** E4-S7/S8 局外存档（读入 create；局终写回） */
  private saveData: SaveData | null = null;
  /** E4-S7 纯局内模式（关闭全部功绩加成） */
  private pureInGame = false;
  /** 击杀消费/掉落/图鉴/预警/宝箱（W-F1 拆分：run/kill-loot-consumer） */
  private readonly killLoot = new KillLootConsumer();
  /** 天赋树写回与复活判定（W-F1 拆分：run/tree-applier） */
  private readonly treeApplier = new TreeApplier();
  /** M3 轻叙事：局内事件 → 文本表 → DOM 覆盖层（narrative-framework §5/§7；宿主 #ui-overlay） */
  private narratives!: NarrativeDispatcher;
  private unbindNarratives: (() => void) | null = null;
  /** M3 图鉴 toast：局内首次解锁任一条目 → 同帧合并 emit 1 条（narratives-spec §6 n_toast_codex） */
  private codexToastPending = false;
  /** M3 序章屏（narratives-spec §3）：点击开始后进入战斗前展示（PROLOGUE 态；通用 + 地图序章） */
  private prologue!: PrologueOverlay;
  /** NV-INTEG-FIX P0-2：专武 2 选 1 插页（EXCLUSIVE_SELECT 态；序章后、进战斗前） */
  private exclusiveSelect!: ExclusiveSelectOverlay;
  /** M3 结算日志条：本局开局图鉴已解锁数（结算 delta = 局终 snapshot − 开局数，codex-ui-spec §6） */
  private codexUnlockedAtStart = 0;
  /** 衍生技施放桥（W-F1 拆分：run/derivative-cast-bridge） */
  private readonly derivativeCast = new DerivativeCastBridge();
  /** P0-1 圣物/祭坛/持续场运行时（W-F1 拆分：run/relic-field-runner） */
  private readonly relicFields = new RelicFieldRunner(new RelicDirector());

  // 冒烟 / 基准 / QA 运行模式（W-F1 拆分：状态与判定逻辑搬入 run/bench-smoke-runner）
  private readonly runModes = new BenchSmokeRunner();
  /** 专武开局装配链（W-F1 拆分：run/exclusive-run-assembler） */
  private readonly exclusiveRun = new ExclusiveRunAssembler();
  /** 升级三选一/质变卡管线（W-F1 拆分：run/upgrade-flow-controller） */
  private readonly upgrades = new UpgradeFlowController();
  /** B3-W1 当前专武（持有方 = exclusiveRun；升级上下文/圣域判定/质变卡 id 拼装消费） */
  private get currentExclusiveId(): import('@/config/balance').ExclusiveWeaponId {
    return this.exclusiveRun.exclusive;
  }

  constructor() {
    super('Play');
  }

  create(): void {
    this.cfg = getRuntimeConfig(detectIsMobile());
    createProceduralTextures(this, this.cfg);
    // TASK-28：角色 2 帧循环动画 + 特效管理器（粒子池/血月/渐晕），纹理就绪后装配
    createCharacterAnims(this);
    this.fx = new FxManager(this, this.cfg);
    this.markers = new StatusMarkerLayer(this, this.cfg);
    // P2-7② 世界内短飘字层（Boss 免疫飘「免疫」；伤害数字共享管线底座）
    this.floatTexts = new FloatTextLayer(this);

    // E4-S1/S9：开局角色 + 地图从 session-selection 读取（解锁门禁由保存数据层校验，
    // PlayScene 兜底非法选择回退默认，见 session-selection.selectHeroSafely/selectMapSafely）
    this.heroId = getSelectedHero();
    this.mapId = getSelectedMap();
    // E4-S6/S7/S8：加载局外存档（图鉴/功绩/通关；多端独立）+ 装配图鉴追踪器 + 纯局内模式
    this.saveData = loadSave(window.localStorage, this.cfg.isMobile ? 'mobile' : 'desktop');
    this.codex = new CodexTracker(this.saveData.codexUnlocked);
    this.pureInGame = this.saveData.pureInGame;
    // M3 结算日志条：记录开局已解锁数（局终 delta = snapshot − 开局数，codex-ui-spec §6）
    this.codexUnlockedAtStart = this.saveData.codexUnlocked.length;

    // QA-FIX-3 修复 2（R3 §6「再来一局」__BMV_LAST_RUN 串号）：scene.restart 复用同一场景实例，
    // RunStats 类字段累积数组（build/upgradeTimestamps）与累计埋点（offersPerRun/xpGained/...）
    // 跨局存活 → 每局开始（create 即唯一入口，含 restart 路径）重置全部 per-run 字段。
    this.stats.reset();
    // 同族 per-run 计数：功绩首杀/化身击杀（kill-loot-consumer）、图鉴 toast 挂起（跨局存活，一并归零）
    this.killLoot.resetRun();
    this.codexToastPending = false;
    // P0-1 圣物层 per-run 复位（scene.restart 复用实例；祭坛标记要显式销毁防残留在场）
    this.relicFields.resetRun();

    // M3 序章屏：初始相位 PROLOGUE（世界冻结、不开始计时/生成器；update() RUNNING 短路保证）
    this.state = new GameState(GamePhase.PROLOGUE);
    // 副作用唯一入口（ADR-003）：物理/Tween/输入冻结集中在 applyPhase
    this.state.onChange((phase) => this.applyPhase(phase));
    // 初始相位副作用立即生效（PROLOGUE 冻结世界：物理/Tween/动画/输入；
    // create 内 inputSource 尚未装配，applyPhase 内对未初始化依赖做守卫）
    this.applyPhase(this.state.get());

    const mapCfg = MAP_CONFIGS[this.mapId];
    this.mapSystem = new MapSystem(
      this,
      undefined,
      this.cfg.isMobile ? DECAL_COUNT_MOBILE : DECAL_COUNT_DESKTOP,
      this.mapId,
    );
    this.player = new Player(this, mapCfg.width / 2, mapCfg.height / 2, HEROES[this.heroId], this.mapId);

    // 对象池：maxSize 读 RuntimeConfig（ARCH §3.3 / 性能预算 #1）；classType=Boss（含普通敌）
    this.enemyPool = createArcadePool(this, this.cfg, 'enemies', Boss);
    this.gemPool = createArcadePool(this, this.cfg, 'gems', XpGem);
    // M3 治疗道具池（merit-ui-spec §11：精英/Boss 保底掉落；数值改 balance.HEAL 常量，管线零改动）
    this.healPool = createArcadePool(this, this.cfg, 'heals', HealPickup);
    this.healManager = new HealManager(this.healPool, this.player, this.player.stats);
    this.weaponSystem = new WeaponSystem(this, this.cfg, this.player, this.enemyPool, this.fx);
    // E4-S1 角色初始武器门控：仅角色初始武器启用（守夜人=飞弹 / 血猎手=银针 / 修女=火铳 / 狼裔=猎犬）
    this.weaponSystem.applyInitialWeapon(HEROES[this.heroId].initialWeapon);
    // E4-S5 已拥有武器集（初始武器 + 后续解锁；v2 抽取上下文 / 新武器解锁变体）
    this.ownedWeaponIds = [HEROES[this.heroId].initialWeapon];
    // E4-S6 初始武器 → 图鉴 obtain 记录（首获幂等）
    this.codex.recordObtain(HEROES[this.heroId].initialWeapon);
    // B5-W2/W4 树驱动开局（computeTreeApplication 替代 merit 加成，A-2；GT-11 纯局内属性段空、质变全开）
    const treeLedger = ledgerFromSaveData(this.saveData);
    const treeApp = computeTreeApplication(treeLedger, this.pureInGame);
    this.treeApp = treeApp;
    this.treeApplier.attach({
      player: () => this.player, runStats: () => this.stats, weaponSystem: () => this.weaponSystem,
      exw: (id) => this.exw(id), reviveCharges: () => this.treeReviveRemaining, s3Active: () => this.treeS3Active,
      spendReviveCharge: () => { this.treeReviveRemaining -= 1; },
      dropGem: (xp, x, y) => this.xp.dropGem(xp, x, y),
    });
    this.treeApplier.applyToStats(treeApp);
    this.treeReviveRemaining = treeApp.mutations.reviveCharges;
    this.treeEliteOffers = treeApp.mutations.eliteOffers;
    this.treeS3Active = treeApp.mutations.emberOnDeath;
    this.treeS1UntilElapsed = treeApp.mutations.openingWindow ? 30 : -1;
    this.treeS4Active = treeApp.mutations.derivativeUpgradePrereq; // P1-11 Q-s4：P4 卡前移旗
    // B6-W5 树节奏遥测：质变节点点亮数（mutation flags 真值计数）
    this.stats.setTreeMutationCount(Object.values(treeApp.mutations).filter(Boolean).length);
    // B5-W3 复活判定序挂钩（gdd-talent-tree §⑥-3；Q-c/Q-e 判定序最低优先级）
    this.player.reviveHandler = (now) => this.treeApplier.judgePlayerRevive(now);
    // M2 收口：生成器按当前地图装配（槽位池/权重覆盖/移速加权，E3-S7）
    this.spawner = new EnemySpawner(this.cfg, this.enemyPool, this.player, this.mapId, true);
    // W-8 面板链：等级滞后宽容玩家等级来源 +（裁决后）c 案联动系数
    this.spawner.playerLevelProvider = () => this.xp.level;
    // NV-BATCH-G G6：c 案 HP 联动接线（XP_CASE.hpCaseLink ×1.125 → spawnOneById → applyPanelScale
    // 链 caseLink；仅基础面板，精英/Boss 独立曲线不吃；sim-freeze-recommendation §⑥）
    this.spawner.caseHpLink = XP_CASE.hpCaseLink;
    // Boss 五槽消费端口（W-F1 拆分：run/boss-skill-consumer；闭包调用期解引用）
    this.bossConsumer.attach({
      hurtPlayer: (damage, now) => this.hurtPlayer(damage, now),
      spawnSummon: (enemyId, x, y, tag) => this.spawner.spawnRuntimeSummon(enemyId, x, y, tag),
      spawnPhantom: (x, y, tag, contactDamage) => this.spawner.spawnPhantom(x, y, tag, contactDamage),
      bossBody: () => this.boss?.body as unknown as { setVelocity(x: number, y: number): void } | undefined,
      player: () => this.player,
      maxEnemies: () => this.cfg.maxEnemies,
      enemyActiveCount: () => this.enemyPool.activeCount,
    });
    // 专武装配链端口（W-F1 拆分：run/exclusive-run-assembler；闭包调用期解引用）
    this.exclusiveRun.attach({
      heroId: () => this.heroId,
      treeMutations: () => this.treeApp?.mutations ?? null,
      ownedWeaponIds: () => this.ownedWeaponIds,
      addOwnedWeapon: (w) => this.ownedWeaponIds.push(w),
      weaponSystem: () => this.weaponSystem,
      hud: () => this.hud,
      oathkeeper: () => this.oathkeeper,
      setDerivativeController: (c) => {
        this.derivativeController = c;
      },
      preselectedWeapon: () => (this.saveData?.preselectedWeapon ?? null) as WeaponId | null,
      hasKey: (keyId) => this.upgradeState.hasKey(keyId),
    });
    // 圣物/祭坛/持续场端口（W-F1 拆分：run/relic-field-runner）
    this.relicFields.attach({
      isRunning: () => this.state.get() === GamePhase.RUNNING,
      nowSeconds: () => this.time.now / 1000,
      playerX: () => this.player.x,
      playerY: () => this.player.y,
      stats: () => this.player.stats,
      eachActiveEnemy: (fn) => this.enemyPool.eachActive(fn),
      fx: () => this.fx,
      hud: () => this.hud,
      elapsedSeconds: () => this.spawner.elapsedSeconds,
      mapSize: () => MAP_CONFIGS[this.mapId],
      addAltarMarker: (x, y) => {
        const marker = this.add.circle(x, y, 26, 0x54e6c9, 0.28);
        marker.setStrokeStyle(2, 0x54e6c9);
        marker.setDepth(20);
        return marker;
      },
      recordRelicDamage: (amount) => this.stats.recordRelicDamage(amount),
    });
    // 升级/质变卡管线端口（W-F1 拆分：run/upgrade-flow-controller）
    this.upgrades.attach({
      heroId: () => this.heroId,
      exclusiveId: () => this.currentExclusiveId,
      ownedWeaponIds: () => this.ownedWeaponIds,
      upgradeState: () => this.upgradeState,
      stats: () => this.player.stats,
      runStats: () => this.stats,
      xp: () => this.xp,
      weaponSystem: () => this.weaponSystem,
      oathkeeper: () => this.oathkeeper,
      derivativeController: () => this.derivativeController,
      fx: () => this.fx,
      overlay: () => this.overlay,
      elapsed: () => this.spawner.elapsedSeconds,
      playerX: () => this.player.x,
      playerY: () => this.player.y,
      phase: () => this.state.get(),
      setPhase: (ph) => this.state.set(ph),
      isBench: () => this.runModes.bench,
      treeS4Active: () => this.treeS4Active,
      refreshResonanceBadge: () => this.exclusiveRun.refreshResonanceBadge(),
      // P2-3（NV-P2-ZERO）：共鸣达成 0.8s 定格演出（纯视觉层，ADR-004 DOM 宿主）
      showResonanceFreeze: (pairName) => showResonanceFreeze(getOverlayHost(), pairName),
      onWeaponUnlocked: (w) => this.onWeaponUnlocked(w),
      // P2-4：共鸣达成 → 共鸣形态图鉴条目解锁（幂等；toast 同帧合并）
      onResonanceAchieved: (commonWeaponId) => {
        if (this.codex.recordResonance(commonWeaponId as Parameters<CodexTracker['recordResonance']>[0])) {
          this.codexToastPending = true;
        }
      },
      setR5Sanctuary: (v) => {
        this.r5SanctuaryAchieved = v;
      },
    });
    // 衍生技施放桥端口（W-F1 拆分：run/derivative-cast-bridge）
    this.derivativeCast.attach({
      isRunning: () => this.state.get() === GamePhase.RUNNING,
      nowSeconds: () => this.time.now / 1000,
      player: () => this.player,
      stats: () => this.player.stats,
      runStats: () => this.stats,
      fx: () => this.fx,
      heroId: () => this.heroId,
      mapSize: () => MAP_CONFIGS[this.mapId],
      // 技能特效 v3 §2：提灯通屏波按「一屏」取半径 → 视口设计尺寸（非地图 3000）
      screenSize: () => ({ width: this.scale.width, height: this.scale.height }),
      weaponSystem: () => this.weaponSystem,
      oathkeeper: () => this.oathkeeper,
      ownedWeaponIds: () => this.ownedWeaponIds,
      exw: (id) => this.exw(id),
      rage: () => this.rage,
      elapsed: () => this.spawner.elapsedSeconds,
      s1Until: () => this.treeS1UntilElapsed,
      eachActiveEnemy: (fn) => this.enemyPool.eachActive(fn),
      derivativeControllerRef: () => this.derivativeController,
    });
    // 击杀消费/掉落端口（W-F1 拆分：run/kill-loot-consumer）
    this.killLoot.attach({
      runStats: () => this.stats,
      notifyGroupMemberKilled: (payload) => this.spawner.notifyGroupMemberKilled(payload),
      onBossSummonKilled: (groupId) => this.bossConsumer.onSummonKilled(groupId),
      codex: () => this.codex,
      setCodexToastPending: () => {
        this.codexToastPending = true;
      },
      treeEliteOffers: () => (this.treeEliteOfferConsumed ? 0 : this.treeEliteOffers),
      consumeTreeEliteOffer: () => {
        this.treeEliteOfferConsumed = true;
      },
      notifyEliteKilled: () => this.upgrades.notifyEliteKilled(),
      notifyEliteOffers: (n) => this.upgrades.notifyEliteOffers(n),
      fx: () => this.fx,
      dropGem: (xp, x, y) => this.xp.dropGem(xp, x, y),
      dropHeal: (x, y) => this.healManager.dropHeal(x, y),
      stats: () => this.player.stats,
      rage: () => this.rage,
      hasRageUpgrade: () => this.upgradeState.stackOf('up_d_rage' as import('@/config/balance').UpgradeId) >= 1,
      extendRageKill: () => {
        this.rageExtraSeconds = Math.min(3, this.rageExtraSeconds + 0.5);
        this.rage.apply(this.time.now / 1000, 6 + this.rageExtraSeconds);
      },
      nowSeconds: () => this.time.now / 1000,
      spawnTankMark: (x, y) => {
        const mark = this.add
          .image(x, y, 'fx-ambient', 'p-ring')
          .setDepth(60)
          .setDisplaySize(72, 72)
          .setTint(hexToRgbInt(PALETTE.danger))
          .setAlpha(0.9);
        this.tweens.add({
          targets: mark,
          alpha: 0.35,
          scale: 0.92,
          duration: 350,
          yoyo: true,
          repeat: 3,
        });
        return mark;
      },
      eachActiveEnemy: (fn) => this.enemyPool.eachActive(fn),
      playerX: () => this.player.x,
      playerY: () => this.player.y,
      hasChestFrame: () => sceneHasFrame(this, 'effects', 'chest'),
      addChestImage: (x, y) => {
        const img = this.physics.add.image(x, y, 'effects', 'chest');
        img.setDepth(25);
        return img;
      },
    });
    // W-1 特殊行为 AI 运行时（召唤出口走 spawner 敌方技能召唤口：noXp 自动置位）
    this.aiDirector = new EnemyAiDirector(this.enemyPool, (id, x, y, tag) =>
      this.spawner.spawnRuntimeSummon(id, x, y, tag),
    );
    // W-6/MN-4 腐蚀词缀：治疗效能消费口（120px 内腐蚀精英 → ×0.7；拾取事件级扫描，频率低）
    this.healManager.healEfficiencyProvider = () => {
      const sources: Array<{ x: number; y: number; affix: string | null }> = [];
      this.enemyPool.eachActive((e) => sources.push({ x: e.x, y: e.y, affix: e.affix }));
      return corruptHealMultFor(sources, this.player);
    };
    // W-16 精英技能运行时 + W-13 telegraph 演出基座
    this.eliteDirector = new EliteSkillDirector();
    this.telegraphs = new TelegraphLayer(this);
    // W-4 守誓者运行时（FQ-2：修女选圣铃开局自带；墓碑回血 sink = 玩家回血钳上限）
    // NV-INTEG-FIX ③：原条件 ownedWeaponIds.includes('xw_bell') 在 create 期恒 false（圣铃开局
    // 自带但专武入册在此之后）→ 启用判定改为「修女 && 选中圣铃」，随专武选择结果联动（见下）。
    // EN-06（D8 / GDD §4.4 v1.4）：守誓者上限 = 玩家「**当局当前**」最大生命 ×150%——**动态跟随**，
    // 非入场快照、非固定 200。入场即按「此刻」玩家面板值初始化（此处 stats.maxHp 已含角色初始 HP +
    // 天赋树生存节点，见上方 treeApplier.applyToStats）；运行期玩家生命成长由下方 HpChanged 订阅同步。
    this.oathkeeper = new OathkeeperRuntime(this.player.x + 40, this.player.y, this.player.stats.maxHp);
    // P1-7 支线墓碑回血：applyTreeToStats 早于守誓者装配 → 暂存加值在此写入 machine（+1 HP/s ×层数）
    if (this.treeApplier.tombHealBonus > 0) {
      this.oathkeeper.state.machine['tombHealFlatBonus'] = this.treeApplier.tombHealBonus;
    }
    // NV-ENG-EXEC-25 批 E：守誓者可视化壳（「有数据没画面」的收口点）。
    // - 只读轮询 rt.state（不订阅事件）：相位是状态不是事件，单消费者用总线是纯开销（方案 §3.3）；
    // - depth 由决策器给（常量 30，裁决②）：> 敌人默认 0（不被敌群淹没）、< 玩家 100（不遮挡玩家）；
    // - scene.restart 由 create 重建本实例（旧精灵随场景销毁），onShutdown 里显式 destroy 兜底。
    this.oathkeeperView = new OathkeeperViewSprite(this, this.oathkeeper, this.player);
    // P0-7c 圣铃治疗同源落点：每 8s 铃响治疗「自身 **与** 守誓者」8 HP（旧实现只写玩家 HP）。
    // 挂在行为层 onHeal 上（与 healSink 同量同源）；未启用守誓者时 healCompanion 内部短路。
    this.exw('xw_bell').onHeal = (amount: number) => {
      this.oathkeeper.healCompanion(amount);
    };
    // W-14：宝藏落地监听（实体由 PlayScene 持有；拾取 = MN-21 offer 直发）
    GameEvents.on(GameEvent.TreasureDropped, (args: unknown) => {
      const p = args as { x: number; y: number };
      this.treasure = { x: p.x, y: p.y, age: 0 };
    }, this);
    // E4-S3 收束：6:00 清场 + Boss 出场（预算恒 0 由 spawner 停止保证，S8 §⑥.3）
    this.spawner.onBossTime = () => {
      this.spawner.clearAll();
      this.spawnBoss();
    };

    // E3 成长闭环：经验 / 升级池 / 覆盖层
    this.xp = new XpManager(this.gemPool, this.player);
    this.xp.setXpGainMultiplier(this.treeApplier.xpGainMult); // P1-8：applyTreeToStats 早于 XpManager 装配，此处补挂乘区
    // P1-13 F-6：方阵完整击破宝石簇（普通阵 5~10 / 骑士团 15~20；拆 3~5 颗散布落地）
    this.spawner.onFormationReward = (x, y, lo, hi) => {
      const total = lo + Math.floor(Math.random() * (hi - lo + 1));
      const parts = splitGemCluster(total);
      const count = parts.length;
      parts.forEach((v, i) => {
        const a = (i / count) * Math.PI * 2;
        this.xp.dropGem(v, x + Math.cos(a) * 18, y + Math.sin(a) * 18);
      });
    };
    // E4-S1 守夜人「提灯圣辉」：经验磁力 +20px（专属被动；非守夜人为 0）
    this.xp.setMagnetRadiusBonus(this.player.stats.magnetRadiusBonus);
    this.xp.addPickupRadiusBonus(this.player.stats.pickupRadiusBonus); // B5 属性 A-10 拾取半径
    this.upgradeState = new UpgradeState();
    // B3-W1：当前专武默认角色对第一把 + 守誓者默认路径即时生效（W-F1 拆分 exclusive-run-assembler）
    this.exclusiveRun.initDefaultExclusive();
    // NV-INTEG-FIX ⑤：?qa=1 方阵掷点观测（每次掷点结果/被拒原因 → console，验证节奏修复）
    if (this.runModes.qa) {
      this.spawner.groupRollLogger = (info) => {
        const detail = info.rolled
          ? `formation=${info.formationId} cost=${info.cost}`
          : `reason=${info.reason ?? 'gate'}`;
        console.info(`[qa][formation] t=${info.time.toFixed(1)}s rolled=${info.rolled} ${detail}`);
      };
    }
    // B5-W4 Q-b/Q-d 开局预发（W-F1 拆分 exclusive-run-assembler；树质变节点写回）
    this.exclusiveRun.preGrantOpeningWeapons();
    // B3-W4：v3 升级池写回目标装配（W-F1 拆分 run/upgrade-flow-controller）
    this.upgrades.buildTargets();

    this.overlay = new LevelUpOverlay(getOverlayHost(), {});
    // B5-W4 衍生技装配（落选专武转化技；旧 4 技运行时退出——EG-2 归档）
    this.derivativeController = new DerivativeSkillController(EXCLUSIVE_TO_DERIVATIVE[this.currentExclusiveId]);
    this.hud = createHud({
      cfg: this.cfg,
      skillName: DERIVATIVE_SKILLS[EXCLUSIVE_TO_DERIVATIVE[this.currentExclusiveId]].name,
      skillIconFrame: `skill-${this.heroId.replace('hero_', '')}`,
      onPauseToggle: () => this.togglePause(),
      onActiveSkill: () => this.derivativeCast.tryCast(), // 移动端技能按钮 → 同一释放入口
      // P0-1 圣物：移动端第二技能钮（桌面走 Q 键，见 inputSource.onRelicSkill）
      onRelicSkill: () => this.relicFields.tryUseRelic(),
    });
    if (this.cfg.isMobile) this.hud.setSkillCharges(this.derivativeController.chargeCount);
    // NV-INTEG-FIX P1：HUD 动态武器槽初始同步（初始通武 + Q-b/Q-d 预发 + 默认专武）
    this.exclusiveRun.refreshHudWeaponSlots();
    this.exclusiveRun.refreshResonanceBadge();
    // QA-FIX-3 修复 3（R3 T-F40「装备 +20 HP 开局仍显示 100」）：HUD 只消费 hp:changed 事件、
    // 初始态硬编码 100/100，而功绩加成在 HUD 装配前已写入 PlayerStats —— 装配后立即同步一次
    // 实际数值（装备 merit_hp 时 120/120 起步可见；无功绩时为幂等 100/100）。
    GameEvents.emit(GameEvent.HpChanged, { hp: this.player.stats.hp, maxHp: this.player.stats.maxHp });
    // M1b 主动技：非 RUNNING 态技能按钮隐藏（CM §5 状态联动；桌面无按钮 no-op）
    this.state.onChange((phase) => this.hud.setSkillVisible(phase === GamePhase.RUNNING));
    this.results = createResultsOverlay();

    // M3 轻叙事：装配分发器 + 默认事件绑定（spec §6/§7 局内触发）
    this.narratives = new NarrativeDispatcher({
      host: getOverlayHost(),
      isMobile: () => this.cfg.isMobile,
    });
    this.narratives.resetRunState();
    this.unbindNarratives = this.narratives.bind(GameEvents, DEFAULT_NARRATIVE_BINDINGS);
    // M3 序章屏（spec §3）：通用序章（n_prologue_common）+ 地图序章（按 mapId 选句），
    // 每屏 ≤3 句、固定 3s 自动进入、可点击跳过；初始 PROLOGUE 态 → 序章期间不开始计时/生成器
    // （update() RUNNING 短路保证 elapsedSeconds 恒 0）。完成后 → RUNNING + 开局横幅（C-1 开关）。
    // BUG-4（P1-16）：序章 timer 改 Phaser clock（随相位冻结）；Esc 由序章消费
    this.prologue = createPrologueOverlay({
      isMobile: () => this.cfg.isMobile,
      clock: { delay: (ms, cb) => this.time.delayedCall(ms, cb) },
    });
    const prologueScreens = prologueScreensForMap(this.mapId);
    // NV-INTEG-FIX P0-2：专武 2 选 1 插页（EXCLUSIVE_SELECT → RUNNING；smoke/bench 跳过保确定性）
    this.exclusiveSelect = new ExclusiveSelectOverlay(getOverlayHost(), {
      onChoose: (chosen) => {
        this.exclusiveRun.applySelection(chosen);
        this.state.set(GamePhase.RUNNING); // 选择完成 → 世界恢复（applyPhase RUNNING）
        if (SHOW_OPEN_BANNER) this.narratives.show('map-open', { mapId: this.mapId });
      },
    });
    if (this.runModes.smoke || this.runModes.bench) {
      // 冒烟（?smoke=1：60 帧内须 RUNNING 判据）/ 基准（?bench=1：36s 连续 20× 采样）：
      // 跳过序章与专武选择 UI 直接进战斗；**装配照走默认角色对第一把**（P1-1：
      // 旧实现跳过 applyExclusiveSelection → 8 专武恒 disabled，QA 会误判「专武未做」）。
      this.exclusiveRun.applySelection(defaultExclusiveFor(this.heroId) ?? HERO_EXCLUSIVE_PAIRS[this.heroId][0]);
      this.state.set(GamePhase.RUNNING);
      if (SHOW_OPEN_BANNER) this.narratives.show('map-open', { mapId: this.mapId });
    } else {
      // 真实局：序章屏（如有）→ 专武 2 选 1 → 进战斗；无序章句时直接进选择页
      const startExclusiveSelect = () => {
        this.state.set(GamePhase.EXCLUSIVE_SELECT);
        this.exclusiveSelect.show(this.heroId);
      };
      if (prologueScreens.length === 0) startExclusiveSelect();
      else {
        this.prologue.show(prologueScreens, startExclusiveSelect);
      }
    }

    // Phase 6 音频：新一局 BGM 心跳重置回 60 + 事件接线（audio-bible §4）
    const audio = AudioManager.getInstance();
    audio.startGameplay();
    this.pauseOverlay = createPauseOverlay({
      onResume: () => this.state.set(GamePhase.RUNNING),
      onMuteToggle: (next) => {
        audio.setMuted(next);
        this.refreshPauseOverlay();
      },
      onReduceFlashToggle: (next) => {
        audio.setReduceFlash(next);
        this.refreshPauseOverlay();
      },
      onHapticsToggle: (next) => {
        audio.setHaptics(next);
        this.refreshPauseOverlay();
      },
    });
    // 暂停菜单随状态机显示/隐藏（PAUSED 展示；其余隐藏）
    this.state.onChange((phase) => {
      if (phase === GamePhase.PAUSED) this.refreshPauseOverlay();
      else this.pauseOverlay.hide();
    });
    this.unbindAudioEvents = bindAudioEvents();

    // 碰撞接线
    // 1) 玩家-障碍 AABB（E1，S9）
    this.physics.add.collider(this.player, this.mapSystem.blockers);
    // 2) 敌人-障碍 AABB（复用 E1 障碍碰撞体系，E2-S5）
    this.physics.add.collider(this.enemyPool.group, this.mapSystem.blockers);
    // 3) 玩家-敌人接触伤害（overlap + attackTimer 间隔 + 玩家 0.5s 无敌帧，E8 §⑥.3；
    //    Boss 同池 → 自动纳入本 overlap，接触伤害 30 / 间隔 2.0s 生效）。
    //    TASK-37 B1：箭头函数闭包绑 `this`（方法引用 `this.onPlayerEnemyOverlap` 直接传入
    //    `add.overlap` 会丢失 `this` 绑定，物理 step 内 `this.player` 为 undefined → 首次接触
    //    抛 `Cannot read properties of undefined (reading 'hurt')` → Phaser 主循环崩溃 → 画面卡死）。
    this.physics.add.overlap(
      this.player,
      this.enemyPool.group,
      (_o1, o2) =>
        playerEnemyContact(
          // P0-2：Enemy 结构性满足 ContactEnemy（含 cc 状态载荷）→ 眩晕期内不造成接触伤害
          o2 as unknown as ContactEnemy,
          this.time.now / 1000,
          // W-4：接触伤经守誓者承伤转移路由（替身圈 150px 内 50%/mc_bell_2 65%）
          { hurt: (amount: number, nowSeconds: number) => this.hurtPlayer(amount, nowSeconds) },
        ),
    );

    // 事件订阅（ARCH §3.4：统一在 create 注册，shutdown 清空）
    GameEvents.on(GameEvent.PlayerDied, this.onPlayerDied, this);
    // EN-06（D8 / GDD §4.4 v1.4）：玩家最大生命运行期变更 → 守誓者上限同步 ×150%（**动态跟随**，
    // 非快照）。运行期「玩家当局当前最大生命」变更源——升级成长（hpPerLevel）/ 升级池 up_g_3
    // 生命上限 +20——写回后统一 emit HpChanged（payload { hp, maxHp }）→ 此处单点接线；入场值
    // （角色初始 HP + 天赋树生存节点）已由上方构造参数带入。纯受击/治疗（maxHp 不变）时
    // syncMaxHp 幂等；守誓者未启用（非修女/非圣铃）时该调用为无害空写。
    GameEvents.on(
      GameEvent.HpChanged,
      (args: unknown) => {
        this.oathkeeper.syncMaxHp((args as { maxHp: number }).maxHp);
      },
      this,
    );
    // P2-7②：Boss 硬控免疫 → 飘「免疫」短文本（FloatTextLayer 同位节流 1.2s）
    GameEvents.on(GameEvent.StatusImmune, (args: unknown) => {
      const p = args as { x: number; y: number; now: number };
      this.floatTexts.showImmune(p.x, p.y, p.now);
    }, this);
    GameEvents.on(GameEvent.EnemyKilled, (args: unknown) => this.killLoot.onEnemyKilled(args), this);
    // P0-1 口径 B：血月化身击杀独立分支（非进度门）—— 订阅序在 killLoot 之后，产出链先结算
    //   （图鉴/宝箱/功绩 +5），再收口场景侧副作用（技能召唤物清场 / 方阵复位）。见 onAvatarKilled。
    GameEvents.on(GameEvent.EnemyKilled, (args: unknown) => this.onAvatarKilled(args), this);
    GameEvents.on(GameEvent.PlayerRevived, (args: unknown) => this.killLoot.onPlayerRevived(args), this);
    GameEvents.on(GameEvent.LevelUp, (args: unknown) => this.upgrades.onLevelUp(args as { level: number; xpNeeded: number }), this);
    GameEvents.on(GameEvent.UpgradeChosen, (args: unknown) => this.upgrades.onUpgradeChosen(args as UpgradeChosenPayload), this);
    GameEvents.on(GameEvent.BossDefeated, this.onBossDefeated, this);
    GameEvents.on(GameEvent.RestartRequested, this.onRestartRequested, this);
    GameEvents.on(GameEvent.ToMenuRequested, this.onToMenuRequested, this);
    // TASK-28：宝石拾取爆点（负载含 x/y，TASK-28 增补）
    GameEvents.on(GameEvent.GemCollected, (args: unknown) => this.killLoot.onGemCollected(args), this);
    // TASK-39 E2：屠夫预警（血月印记出现/落地）
    GameEvents.on(GameEvent.TankWarning, (args: unknown) => this.killLoot.onTankWarning(args), this);
    GameEvents.on(GameEvent.TankSpawned, () => this.killLoot.onTankSpawned(), this);
    // M3 治疗道具：拾取完成 → 治疗绿发光 + HpChanged（治疗量已由 HealManager 应用）
    GameEvents.on(GameEvent.HealCollected, (args: unknown) => this.killLoot.onHealCollected(args), this);

    // 相机跟随 + 世界边界（S9 / E4-S9：按 MAP_CONFIGS 尺寸联动，替换 WORLD 3000 硬编码）
    this.cameras.main.setBounds(0, 0, mapCfg.width, mapCfg.height);
    this.cameras.main.startFollow(this.player, true, 0.12, 0.12);
    this.cameras.main.setRoundPixels(true);

    // 输入：双端共用逻辑，仅适配器不同（ADR-002）
    this.inputSource = this.cfg.isMobile
      ? new TouchInput(this, this.cfg)
      : new KeyboardInput(this);
    this.inputSource.onPauseToggle(() => this.togglePause());
    // M1b 主动技：桌面 Space/Shift + 移动端按钮统一走 tryCastActiveSkill（相位门禁在场景层）
    this.inputSource.onActiveSkill(() => this.derivativeCast.tryCast());
    // P0-1 圣物：独立键（桌面 Q / 移动端第二技能钮）→ tryUseRelic
    this.inputSource.onRelicSkill(() => this.relicFields.tryUseRelic());

    // 防泄漏：场景关闭时清事件总线 + 输入
    this.events.on(Phaser.Scenes.Events.SHUTDOWN, this.onShutdown, this);

    // E4-S5 基准模式：三武器全开 + 玩家免死 + 36s 峰值压力（生成器 20× 加速到 6:00 收束）
    if (this.runModes.bench) {
      this.weaponSystem.orbit.unlock();
      this.weaponSystem.shockwave.unlock();
      this.player.stats.maxHp = Number.MAX_SAFE_INTEGER;
      this.player.stats.hp = Number.MAX_SAFE_INTEGER;
      this.runModes.beginBench();
    }

    if (this.runModes.smoke) {
      this.runModes.beginSmoke();
    }

    // 运行模式端口注入（smoke/bench 断言依赖在 update 期才解引用；W-F1 拆分）
    this.runModes.attach({
      sceneReady: () => this.state.get() === GamePhase.RUNNING && this.player.active,
      activeEnemies: () => this.enemyPool.activeCount,
      activeBullets: () => this.weaponSystem.missilePool.activeCount,
      playerActive: () => this.player.active,
      orbCount: () => this.weaponSystem.orbit.orbCount,
      shockwaveActive: () => this.weaponSystem.shockwave.active,
      fxActive: () => this.fx.activeCount > 0,
      isMobile: () => this.cfg.isMobile,
    });
  }

  update(_time: number, delta: number): void {
    // E4-S5 基准：持续记录帧率（不受状态机短路影响），36s 后写结果一次（run/bench-smoke-runner）
    this.runModes.updateBench(delta);

    // Phase 6 音频：心跳 BPM 消费 spawner.elapsedSeconds（bible §1/§3：暂停/选卡降 4dB、GAMEOVER 静默）
    // 放在 RUNNING 短路之前 —— 暂停/选卡期心跳以冻结 BPM 继续低音量，保持氛围
    AudioManager.getInstance().update(
      this.spawner.elapsedSeconds,
      this.playerHpFraction(),
      this.state.get(),
      delta / 1000,
    );

    if (this.state.get() !== GamePhase.RUNNING) return; // ADR-003 短路：非 RUNNING 不做战斗逻辑

    let dt = clampDelta(delta); // 秒制、防跳怪（ARCH §3.5 / 预算表 #10）
    if (this.runModes.bench) dt *= BENCH_TIME_SCALE; // 基准：20× 时缩放模拟 6 分钟收束
    const realDt = clampDelta(delta); // TASK-28：特效寿命用真实 dt（基准 20× 不加速视觉节奏）
    const now = this.time.now / 1000; // 秒时间戳（无敌帧/环绕球 CD/Boss 霸体）

    // 1) 玩家移动（velocity 驱动，fixedStep 60Hz）+ TASK-28 idle/移动动画
    const move = this.inputSource.getMove();
    this.player.update(move, now);
    const lanternEquipped = Boolean(
      (this.weaponSystem.exclusiveBehaviors.xw_lantern as { isEnabled?: boolean }).isEnabled,
    );
    this.player.setWeaponStance(
      skillPoseStanceForExclusive(this.player.visualFrame, lanternEquipped ? 'xw_lantern' : null),
    );
    tickPlayerAnim(this.player);
    // P1-5 R-5 圣域重叠区：双武启用状态帧级刷新（廉价赋值；状态变化才会改变写入值）
    this.refreshSanctuaryOverlap();
    // E4-S2 血月狂化：buff 生效/失效同步（B5-W4 起 = 血月狂化衍生技增益；接触光环随旧技退役移除）
    this.derivativeCast.updateRage(now);
    // B5-W4 衍生技：CD 递减 + 蓄力结算 + 移动端按钮冷却转圈（HUD 只读展示）
    //    P1-14：蓄力技（月痕狙击 1.2s）在蓄满帧由 update 返回结果，走与瞬发相同的收口
    if (this.derivativeController.chargePhase === 'charging') this.derivativeCast.refreshEnemies();
    const chargedResult = this.derivativeController.update(dt, now);
    if (chargedResult) this.derivativeCast.applyResult(chargedResult, now);
    if (this.cfg.isMobile) {
      this.hud.setSkillCooldown(this.derivativeController.cooldown, this.derivativeController.cdSeconds);
      this.hud.setSkillCharges(this.derivativeController.chargeCount);
    }
    // B6-W2 HUD 补全：左轮弹巢点阵（usesAmmo 仅左轮）+ 复活次数指示（Q-c/Q-e）
    if (this.ownedWeaponIds.includes('xw_revolver' as unknown as WeaponId)) {
      const revolver = this.weaponSystem.exclusiveBehaviors.xw_revolver as unknown as { getState(): { ammo: import('@/weapons/ammo').AmmoState } };
      const ammo = revolver.getState().ammo;
      this.hud.setAmmoDots(ammo.reloading ? 0 : ammo.current);
    } else {
      this.hud.setAmmoDots(null);
    }
    this.hud.setReviveCharges(this.treeReviveRemaining > 0 ? this.treeReviveRemaining : null);
    // 2) 敌潮生成（budget(t) 秒制累加；6:00 自动触发 onBossTime）
    this.spawner.update(dt);
    // 3) 敌人 AI（朝玩家移动 + 攻击计时）
    //    M1b：now 秒时间戳供眩晕判定（updateMovement 内冻结移动）
    //    动画在精英技能换装之后 tick（石甲狼破甲同帧切 `enemy-stonewolf-broken`）
    this.enemyPool.eachActive((e) => {
      e.updateMovement(dt, this.player, now);
    });
    // W-1 特殊行为 AI（光环攻速/侍僧召唤/猎手冲锋；冲锋速度覆盖在 updateMovement 之后）
    this.aiDirector.update(dt, now, this.player, this.oathkeeper.friendlyTarget());
    // P1-12 方阵个体 AI（围猎环游/低伏/扑击 + 骑士团蓄势/冲锋/硬直；速度覆写在 updateMovement 之后当帧生效）
    this.spawner.stepFormationMemberAI(dt, now);
    // P0-1 圣物：祭坛占位交互 + HUD CD 环（每帧刷新；数值变化 <0.5% 时 HUD 内部跳过重绘）
    this.relicFields.stepAltar(now);
    this.relicFields.syncRelicHud(now);
    // P1-14 审判光环持续段 + P0-1 银潮汐落场银雨（W-F1 拆分 relic-field-runner）
    this.derivativeCast.stepJudgmentAura(dt, now);
    this.relicFields.stepFields(dt, now);
    // W-4 守誓者步进（跟随/墓碑/重召唤/撕咬）+ 血渍区/幻影到期
    this.stepCompanion(dt, now);
    // NV-ENG-EXEC-25 批 E：可视化壳步进。**必须紧跟 stepCompanion**——
    // 本帧的跟随位移与本帧撕咬信号（notifyBite）都要在同一帧落到精灵上；放到 aiDirector 之前会晚 1 帧，
    // attack 帧读到的是上一帧的 sinceBiteMs（= 撕咬永远慢一帧出画）。
    this.oathkeeperView.update(dt);
    // W-16 精英技能运行时（五精英 + MN-20 打断 + P0-5 180s 技能门；技能伤走 player.hurt 独立结算）
    this.stepEliteSkills(dt, now);
    this.enemyPool.eachActive((e) => {
      tickEnemyAnim(e);
    });
    // W-15/P0-6 Boss 五槽运行时（调度 = engine；几何消费 = boss-skill-runtime；场景仅端口）
    this.stepBossSkillRuntime(dt, now);
    // W-14 宝藏拾取（40px；MN-21 offer 直发；TTL 30s §⑥-5）
    this.stepTreasurePickup(dt);
    // W-3 MN-12：血月化身稀有触发（270s 后 5%/判定，1s 节拍工程锚；once；BOSS_TIME 前独立）
    this.tickAvatarTrigger(dt);
    this.markers.sync(this.enemyPool, this.player, now);
    this.floatTexts.update(dt); // P2-7②：短飘字上浮/淡出
    // W-13 telegraph 演出同步（精英预警/阵纹/Boss 施法圈；移动端线宽 +1px §⑦）+ P0-4 突袭蓄身预警
    {
      const eliteTel: import('@/enemies/elite-skill-runtime').EliteTelegraph[] = [];
      const eliteList: EliteEnemyLike[] = [];
      const lungeTel: Array<{ x: number; y: number; angle: number; alpha: number; range: number }> = [];
      this.enemyPool.eachActive((e) => {
        if (!e.enemyId) return;
        if (ENEMY_CONFIGS[e.enemyId].tier === 'elite') eliteList.push(e);
        const lt = this.aiDirector.lungeTelegraphOf(e);
        if (lt) lungeTel.push(lt);
      });
      for (const e of eliteList) {
        const t = this.eliteDirector.telegraphOf(e, this.player);
        if (t) eliteTel.push(t);
      }
      // P0-6：Boss 技能区视图（zone 形状 = 危险范围；boss 在场才有；消费端 boss-skill-consumer）
      const bossZones = this.bossConsumer.zoneViews(now);
      this.telegraphs.sync(eliteTel, this.spawner.getPendingFormationWarnings(), bossZones, this.cfg.isMobile ? 1 : 0, this.bloodstains, lungeTel);
    }
    // 4) 武器（飞弹/环绕球/冲击波全自动；Boss 霸体期内被 refreshEnemies 过滤）
    this.weaponSystem.update(dt, now, this.derivativeCast.s1WindowDamageMult(), this.derivativeCast.s1WindowIntervalMult());
    // 5) 经验宝石磁吸/拾取（E3-S1）
    this.xp.update(dt);
    // 5b) M3 治疗道具拾取（精英/Boss 保底；拾取即治疗 + emit）
    this.healManager.update(dt);
    this.killLoot.updateRareChestPickup();
    // 5c) M3 图鉴 toast：局内首次解锁任一条目 → 同帧合并 emit 1 条（spec §6 n_toast_codex「多条目同帧合并 1 条」）
    if (this.codexToastPending) {
      this.codexToastPending = false;
      GameEvents.emit(GameEvent.CodexUpdated);
    }
    // 6) 升级挂起消费：跨阈值 → emit level:up → onLevelUp（LEVEL_UP 流程）
    this.xp.consumePendingLevelUp();

    // —— TASK-28 特效层（全部带降级开关；粒子/拖尾均真实 dt）——
    this.fx.update(realDt);
    this.fx.tickMissileTrails(this.weaponSystem.missilePool, realDt);
    this.fx.tickOrbitRing(this.player, this.weaponSystem.orbit.unlocked, realDt);
    this.fx.tickOrbitTrails(this.weaponSystem.orbit, realDt); // TASK-36 环绕球尾迹
    this.fx.tickGemTrails(this.gemPool, this.player, this.xp.magnetRadius, realDt);
    // NV-INTEG-FIX P0-5：提灯灯环可见化（守夜人选中破旧提灯时常驻；半径联动质变卡 auraRadius）
    const lanternBehavior = this.weaponSystem.exclusiveBehaviors['xw_lantern'] as unknown as
      { isEnabled?: boolean; machine: Record<string, number> } | undefined;
    if (lanternBehavior?.isEnabled) {
      const baseRadius = EXCLUSIVE_WEAPONS['xw_lantern'].params.radius ?? 90;
      this.fx.tickLanternAura(this.player, true, lanternBehavior.machine['auraRadius'] ?? baseRadius);
    } else {
      this.fx.tickLanternAura(this.player, false, 0);
    }
    // TASK-36 冲击波蓄力脉冲提示（最后 2s 呼吸）
    this.fx.tickShockwaveCharge(this.player, this.weaponSystem.shockwave.cooldownRemaining, realDt);
    const shockwaveActive = this.weaponSystem.shockwave.active;
    if (shockwaveActive && !this.shockwaveWasActive) {
      // 冲击波涟漪：释放瞬间沿当前半径（含升级 +50%）扩散一圈粒子
      this.fx.shockwaveRipple(this.player.x, this.player.y, this.weaponSystem.shockwave.radiusPx);
    }
    this.shockwaveWasActive = shockwaveActive;

    // E4-S2：Boss 顶部 UI 血条（每帧刷新；DOM HUD 只读事件流）
    if (this.boss?.active) {
      GameEvents.emit(GameEvent.BossHpChanged, { hp: this.boss.hp, maxHp: this.boss.maxHp });
    }

    this.runModes.tickSmoke();
  }

  /**
   * E4-S3 失败终局（玩家死亡）
   * 由 core/events 订阅（PlayerDied），碰撞伤害在 src/combat/contact.playerEnemyContact 派发。
   */
  private onPlayerDied(): void {
    this.finishGame(false);
  }

  /** E4-S3 胜利终局（地图进度门 Boss 击杀；P0-1 口径 B：化身 boss_4 不走此路径） */
  private onBossDefeated(args?: unknown): void {
    // P0-1 口径 B 防御性守卫：收到 boss_4 则早退（化身 = 独立事件，非进度门）。
    // 正常路径 boss.ts 已不发此事件；此守卫防未来有人误发导致化身"白嫖"通关。
    const bossId = (args as { bossId?: string | null } | undefined)?.bossId;
    if (bossId === 'boss_4') return;
    // MN-23：Boss 死亡随 BOSS 清场（召唤物一并清除，不掉 XP——静默回收语义）
    this.bossConsumer.endFight((tag) => {
      this.enemyPool.eachActive((e) => {
        if (e.groupId === tag) e.kill();
      });
    });
    // P2 修复（AI 测试报告 §4.8.4）：elapsedSeconds 在 6:00 收束后冻结于 360，spawn/defeat 相减恒 0——
    // Boss 计时改用游戏时钟（收束后继续走动），bossFightSeconds 才能测出真实战斗墙钟（60~85s 锚）
    this.stats.recordBossDefeated(this.time.now / 1000);
    // 口径 B 圣物保底兜底：Boss 击杀补齐（出场/化身已发则此处 no-op，共用闸门每局至多 1 枚）
    if (this.relicFields.relics.grantBossGuaranteed()) this.relicFields.syncRelicHud(this.time.now / 1000);
    // E4-S6 图鉴 progress：首通地图 → 事件条目（墓地→起源/守夜会；教堂→血廷；狼穴→兽群）
    if (this.saveData) {
      const isNewClear = recordMapCleared(this.saveData, this.mapId);
      for (const entryId of eventEntriesForMapCleared(this.mapId)) {
        if (this.codex.recordProgress(entryId)) this.codexToastPending = true;
      }
      if (isNewClear) writeSave(window.localStorage, this.saveData, this.cfg.isMobile ? 'mobile' : 'desktop');
    }
    this.finishGame(true);
  }

  /**
   * P0-1 口径 B：血月化身（boss_4）击杀独立分支 —— 化身 = **独立事件 / 特殊 Boss**，非进度门。
   *
   * 由 EnemyKilled 二次订阅触发（`payload.bossId === 'boss_4'`）；产出链（图鉴隐藏条目 / 事件条目 /
   * 稀有宝箱 / 功绩 +5）已由 KillLootConsumer 结算，这里只收口场景侧副作用：
   *   ① `bossConsumer.endFight` —— 清化身技能同源召唤物 + 技能区/状态机复位。**否则**化身技能运行时
   *      （月坠 / 月相脉冲 / 引力潮汐）在化身死后继续施放（endFight 原唯一调用点在 onBossDefeated 终局路径）。
   *   ② `spawner.boss4OnField = false` —— 复位方阵停掷。**否则**方阵永久停掷（原唯一置位在 spawnAvatar，
   *      全仓无复位点，是此前被"化身通关"掩盖的现存缺陷）。
   *   ③ **不**调 finishGame / **不**调 recordMapCleared / **不**按 victory=true 计功绩；亦不调
   *      stats.recordBossSpawn/recordBossDefeated（主理人口径：化身属 45~60s 有意偏差的稀有短战，不计入
   *      60~90s Boss 战时长锚）。地图 Boss 的 6:00 出场与终局结算不受影响。
   */
  private onAvatarKilled(args: unknown): void {
    const bossId = (args as { bossId?: string | null }).bossId;
    if (bossId !== 'boss_4') return;
    // ① 化身技能召唤物静默清场（tag 由 BossSkillConsumer.BOSS_SUMMON_TAG 内部注入）+ 状态机复位
    this.bossConsumer.endFight((tag) => {
      this.enemyPool.eachActive((e) => {
        if (e.groupId === tag) e.kill();
      });
    });
    // ② 方阵停掷复位（W-A F-2：化身不再在场）
    this.spawner.boss4OnField = false;
  }

  /** 统一终局：停止生成/清武器/隐藏选卡 → 聚合统计 → GAMEOVER → 结算页（CM R5 / E4-S4） */
  private finishGame(victory: boolean): void {
    this.spawner.stop(); // S8 §⑥.2：立即停止生成
    this.weaponSystem.clearAll(); // W8 §⑥.5：清空子弹/环绕球 + 冲击波冷却重置
    this.fx.clearAll(); // TASK-28：清空粒子（结算页背景干净）
    this.markers.hideAll();
    this.floatTexts.hideAll(); // P2-7②：清空短飘字
    this.overlay.hide(); // 防止结算时残留选卡覆盖层
    // E4-S2 玩家死亡/终局：狂化 buff 立即清除（gdd §⑥.8）、冲刺中断、倍率/移速加成归零
    this.rage.clear();
    this.requiemRingTimer?.remove(false);
    this.requiemRingTimer = null;
    this.player.stats.setRageBonus(0);
    this.player.stats.rageSpeedPct = 0;
    this.player.setCombatRageMult(1);
    // 技能特效 v3 §5：狂化身体描边同帧收掉（否则结算页背景上角色仍带暗红光晕；
    // 环/波/边光已由上面 clearAll 统一清空）
    this.player.setRageOutline(false);
    // M3 真机埋点：局终汇入经验拾取总量（xpGainedPerRun；XpManager 为唯一经验入口，须在 finish 快照前）
    this.stats.recordXpGained(this.xp.xpGained);
    const result = this.stats.finish(victory, this.spawner.elapsedSeconds);
    // TASK-26 P0：本局 RunResult 挂全局，供导出脚本自动捕获（production/playtests/export-script.js）
    (globalThis as any).__BMV_LAST_RUN = result;
    // E4-S7 功绩结算：存活/击杀/通关/首杀/化身 → 累计到局外存档（纯局内模式仍结算点数，
    // 但加成不生效；gdd-codex §3.4 数据层记录）
    let earned = 0;
    if (this.saveData) {
      earned = calculateMeritPoints({
        survivalSeconds: result.survivalSeconds,
        kills: result.kills,
        victory: result.victory,
        firstBossKills: this.killLoot.firstBossKillCount,
        avatarKills: this.killLoot.avatarKillCount,
      });
      this.saveData.meritPoints += earned;
      // 图鉴解锁快照 + 功绩点数 + 装备 + 通关 + 纯局内模式 一并持久化
      this.saveData.codexUnlocked = this.codex.snapshot();
      writeSave(window.localStorage, this.saveData, this.cfg.isMobile ? 'mobile' : 'desktop');
    }
    // M3 结算日志条：本局新解锁图鉴条数（codex-ui-spec §6「日志 +N」；snapshot − 开局数）
    const codexUnlockedDelta = Math.max(0, this.codex.snapshot().length - this.codexUnlockedAtStart);
    this.state.set(GamePhase.GAMEOVER); // CM §5 联动
    // TASK-21 P1：game:over payload 增补 session 级累计重开次数（concept §9 重开率数据源）
    // M3：增补功绩条/日志条数据（merit-ui-spec §7 / codex-ui-spec §6）
    GameEvents.emit(GameEvent.GameOver, {
      stats: result,
      sessionRestartCount: readRestartCount(window.localStorage),
      meritEarned: earned,
      meritTotal: this.saveData?.meritPoints ?? 0,
      codexUnlockedDelta,
    });
  }

  /** E4-S3 6:00 Boss 出场：清场已完成，在玩家前方一段距离登场 + 0.5s 霸体闪红 */
  /**
   * W-4 玩家受击统一入口：守誓者承伤转移路由（替身圈内 50%/mc_bell_2 65% 转移至
   * 守誓者——R-5 圣域叠加口径经 mc_bell_2 machine 参数化）→ 剩余伤走 player.hurt
   * （无敌帧/护盾/死亡分发语义不变）。
   */
  private hurtPlayer(amount: number, now: number): boolean {
    const remaining = this.oathkeeper.isEnabled
      ? this.oathkeeper.routePlayerHurt(amount, now, this.player)
      : amount;
    if (remaining <= 0) return false;
    return this.player.hurt(remaining, now);
  }

  private stepCompanion(dt: number, now: number): void {
    // 守誓者（撕咬目标 = 敌池最近敌；咬死走 Enemy.kill 全链路）
    const biteTargets: Array<{ x: number; y: number; hp: number; kill(): void }> = [];
    this.enemyPool.eachActive((e) => {
      if (e.enemyId && !e.noXp) biteTargets.push(e); // 召唤物不咬（noXp 实体非合法撕咬目标语义）
    });
    const dealt = this.oathkeeper.update(dt, now, this.player, biteTargets, (amount) => {
      const healed = Math.min(amount, this.player.stats.maxHp - this.player.stats.hp);
      if (healed > 0) {
        this.player.stats.hp += healed;
        GameEvents.emit(GameEvent.HpChanged, { hp: this.player.stats.hp, maxHp: this.player.stats.maxHp });
      }
      return healed;
    });
    // NV-ENG-EXEC-25 批 E 撕咬信号接线（**关键修复**）：
    // `tickBite()` 返回 dealt、`OathkeeperRuntime.update()` 原样返回，但此前此处**丢弃了返回值**
    // → 决策器永远收不到撕咬 → attack 帧从不出现。这里接住并喂给壳的 sinceBiteMs（`dealt > 0` 记 0）。
    // 不引入事件总线：单消费者 + 同帧同帧序（stepCompanion → oathkeeperView.update）。
    if (dealt > 0) this.oathkeeperView.notifyBite();
    // 血渍减速区（60px/2s/减速 15%；玩家 externalSlowMult 乘区消费）
    this.bloodstains = this.bloodstains.filter((b) => now < b.until);
    const inBlood = this.bloodstains.some((b) => Math.hypot(b.x - this.player.x, b.y - this.player.y) <= 60);
    // P0-6：Boss 持续场（血池/血雾）减速并入同一乘区（取最强）
    const fieldSlow = this.bossConsumer.externalSlowAt(this.player.x, this.player.y);
    this.player.stats.setExternalSlowMult(Math.min(inBlood ? 0.85 : 1, fieldSlow));
    // 月影幻影到期自散（释放同源计数；搬移至 run/boss-skill-consumer）
    this.bossConsumer.stepPhantoms(now);
  }

  /** W-16：精英技能逐帧推进 + 事件消费（伤害/位移/telegraph 由各消费端承接）；P0-5 局时门控 */
  private stepEliteSkills(dt: number, now: number): void {
    const elites: EliteEnemyLike[] = [];
    this.enemyPool.eachActive((e) => {
      if (e.enemyId && ENEMY_CONFIGS[e.enemyId].tier === 'elite') elites.push(e);
    });
    const events = this.eliteDirector.update(dt, now, this.player, elites, this.spawner.elapsedSeconds);
    for (const ev of events) {
      if (ev.type === 'skill-damage') {
        this.hurtPlayer(ev.damage, now); // 技能伤独立字段（经守誓者转移路由）
      } else if (ev.type === 'velocity') {
        const body = ev.override.enemy.body as { setVelocity(x: number, y: number): void } | undefined;
        body?.setVelocity(ev.override.vx, ev.override.vy);
      } else if (ev.type === 'bloodstain') {
        // W-4 实体化：血渍减速区（60px/2s，工程锚；演出 = telegraph 层暗红圆）
        this.bloodstains.push({ x: ev.x, y: ev.y, until: now + 2 });
      }
      // 'interrupted'（演出/音效挂点 W-13）/'armor-broken'（白闪/崩落粒子后置；换装已由 director 写 visualFrame）
    }
  }

  /** W-15/P0-6：Boss 五槽运行时步进（调度/几何结算/端口装配已拆入 run/boss-skill-consumer） */
  private stepBossSkillRuntime(dt: number, now: number): void {
    this.bossConsumer.step(dt, now);
  }

  /** W-14：宝藏拾取（40px 拾取区；MN-21 三选一 offer 直发 1 次；TTL 30s） */
  private stepTreasurePickup(dt: number): void {
    if (!this.treasure) return;
    this.treasure.age += dt;
    if (this.treasure.age >= 30) {
      this.treasure = null; // §⑥-5：30s 未拾取消失（防永久存场）
      return;
    }
    const d = Math.hypot(this.treasure.x - this.player.x, this.treasure.y - this.player.y);
    if (d <= 40) {
      GameEvents.emit(GameEvent.TreasureCollected, { x: this.treasure.x, y: this.treasure.y });
      this.treasure = null;
      // MN-21 a：宝藏拾取 = 三选一 offer 直发（与卡 2 精英宝箱渠道解耦、每局 ≤1 由生成侧保证）
      this.upgrades.triggerExtraOffer();
    }
  }

  /**
   * W-3 MN-12：血月化身稀有触发（任意图；BOSS_TIME 后 4:30（270s）起判定 5%，已触发本局不再触发）。
   * 判定节拍 = 1s/次（工程锚；spawner-v2 §⑥-5：与 BOSS_TIME 同帧常规优先——BOSS_TIME 触发后
   * spawner 停止 + boss4OnField 由 spawner 停掷，本节拍在 360s 后不再进入）。
   */
  private tickAvatarTrigger(dt: number): void {
    if (this.avatarTriggeredThisRun) return;
    const t = this.spawner.elapsedSeconds;
    if (t < MOON_AVATAR.AFTER_SECONDS || t >= BOSS_TIME_GATE) return;
    this.avatarRollAcc += dt;
    if (this.avatarRollAcc < 1) return;
    this.avatarRollAcc = 0;
    if (!moonAvatarTriggerDue(t, Math.random())) return;
    this.avatarTriggeredThisRun = true;
    this.spawnAvatar();
  }

  /** W-3：血月化身出场（boss_4 独立曲线面板；月坠机制属 Boss 技能内容批演出） */
  private spawnAvatar(): void {
    const now = this.time.now / 1000;
    const avatar = this.enemyPool.acquire(this.player.x, this.player.y, 'characters', BOSSES.boss_4.frame) as Boss | null;
    if (!avatar) return;
    const angle = Math.random() * Math.PI * 2;
    const bx = this.player.x + Math.cos(angle) * BOSS.SPAWN_DISTANCE;
    const by = this.player.y + Math.sin(angle) * BOSS.SPAWN_DISTANCE;
    avatar.spawnByBossConfig(BOSSES.boss_4, bx, by);
    avatar.beginGrace(now);
    this.bossConsumer.beginSkills('boss_4', null); // 无阶段短战高密度；化身不改写常规 boss 引用（原语义）
    this.spawner.boss4OnField = true; // W-A F-2：化身在场方阵停掷
    // 口径 B（主理人裁决）：圣物保底渠道 =「血月化身优先 + 地图 Boss 兜底」，共用 hasGuaranteedDrop
    // 闸门、每局至多 1 枚；化身出场即发（更早的更优渠道），6:00 地图 Boss 出场处 / 击杀处为 no-op 兜底。
    if (this.relicFields.relics.grantBossGuaranteed()) this.relicFields.syncRelicHud(now);
    this.tweens.add({
      targets: avatar,
      alpha: 0.35,
      duration: 120,
      yoyo: true,
      repeat: 2,
      onComplete: () => {
        if (avatar.active) avatar.setAlpha(1);
      },
    });
  }

  private spawnBoss(): void {
    const now = this.time.now / 1000;
    const bossCfg = BOSSES[MAP_CONFIGS[this.mapId].boss];
    const boss = this.enemyPool.acquire(this.player.x, this.player.y, 'characters', bossCfg.frame) as Boss | null;
    if (!boss) return; // 池满兜底（清场后正常不会）
    const angle = Math.random() * Math.PI * 2;
    const bx = this.player.x + Math.cos(angle) * BOSS.SPAWN_DISTANCE;
    const by = this.player.y + Math.sin(angle) * BOSS.SPAWN_DISTANCE;
    // W-3/W-8 收口：Boss 面板单源化（BOSSES 表 + ccProfile 覆写；legacy spawn('boss') 退役）
    boss.spawnByBossConfig(bossCfg, bx, by);
    boss.beginGrace(now);
    this.bossConsumer.beginSkills(bossCfg.id, boss); // W-15：五槽调度运行时 + P0-6 清残留技能区
    const entranceFrame = bossEntranceFrameName(bossCfg.frame);
    if (hasCharacterFrame(this, entranceFrame)) {
      boss.entranceUntil = now + FX.BOSS_ENTRANCE_MS / 1000;
      boss.setTexture('characters', entranceFrame);
    } else {
      // 尊者无 -entrance：出场 0.5s 霸体闪红（art-bible §4 / enemies §⑥.5）
      this.tweens.add({
        targets: boss,
        alpha: 0.35,
        duration: 120,
        yoyo: true,
        repeat: 2,
        onComplete: () => {
          if (boss.active) boss.setAlpha(1);
        },
      });
    }
    // TASK-28：Boss 出场特效 —— 猩红金冲击环 + 金点爆发 + 屏幕震动（移动端震动关闭）
    this.fx.bossEntrance(bx, by);
    // 口径 B 圣物保底兜底：Boss 渠道发牌（化身已发则此处 no-op；共用 hasGuaranteedDrop 闸门，每局至多 1 枚）
    if (this.relicFields.relics.grantBossGuaranteed()) this.relicFields.syncRelicHud(now);
    if (this.cfg.screenShake) this.cameras.main.shake(150, 0.004);
    // M3 叙事：Boss 登场按 bossId 分句（spec §5/§6 bottom-banner；narrative-bindings 路由）
    GameEvents.emit(GameEvent.BossSpawned, { bossHp: boss.hp, bossId: MAP_CONFIGS[this.mapId].boss });
    this.stats.recordBossSpawn(this.time.now / 1000, boss.hp); // P2 修复：与 recordBossDefeated 同源游戏时钟（elapsedSeconds 收束后冻结）
  }

  /**
   * 专武行为的扩展型访问（WeaponBehavior 基接口只有 setEnabled/update，
   * 而 onHeal / applyFireRateBurst / applyMutationCard 属 ExclusiveWeaponBehavior 专有）。
   */
  private exw(id: import('@/config/balance').ExclusiveWeaponId): ExclusiveWeaponBehavior<unknown> {
    return this.weaponSystem.exclusiveBehaviors[id] as unknown as ExclusiveWeaponBehavior<unknown>;
  }

  /** B5-W2 结算页「余辉行」数据接口（B6 渲染）：s3 终局折算 +2 余辉 */
  getTreeMeritBonus(): number {
    return this.treeApplier.meritBonus;
  }

  /** B5-W2 树应用快照（B6 HUD 复活次数指示 / 开局阵容来源徽记消费） */
  getTreeApplication(): TreeApplication | null {
    return this.treeApp;
  }

  /** P1-5 R-5 圣域重叠区帧级判定（每帧调用；几何锚：壁垒光环与铃音领域均玩家居中
   *  → 重叠区判定退化 ≡ 双武启用，无需逐点求交）：双武齐 → 18% 动态 DR；缺一 → 0 */
  private refreshSanctuaryOverlap(): void {
    const sanctuary = this.r5SanctuaryAchieved
      && this.ownedWeaponIds.includes('wpn_b_3' as unknown as WeaponId)
      && this.currentExclusiveId === 'xw_bell';
    const pct = sanctuary ? resonanceSanctuaryBonus(resonancePairByExclusive('xw_bell')!.machine).damageReductionPct : 0;
    if (this.player.stats.dynamicDamageReductionPct !== pct) this.player.stats.dynamicDamageReductionPct = pct;
  }

  /** E4-S5/E4-S6：武器解锁（v2 目标 unlockWeapon / 初始武器 / 进化超武） */
  private onWeaponUnlocked(weaponId: string): void {
    const wid = weaponId as WeaponId;
    if (WEAPON_CONFIGS[wid]) {
      this.weaponSystem.unlockWeapon(wid);
      if (!this.ownedWeaponIds.includes(wid)) this.ownedWeaponIds.push(wid);
      if (this.codex.recordObtain(wid)) this.codexToastPending = true; // E4-S6 图鉴：首获幂等
      GameEvents.emit(GameEvent.WeaponUnlocked, { weaponId: wid, name: WEAPON_CONFIGS[wid].name });
    } else {
      // 超武（evo_*）：仅登记 owned（无行为注册表项；行为由 evolve 切换）
      this.weaponSystem.unlockWeapon(wid as Parameters<WeaponSystem['unlockWeapon']>[0]);
      GameEvents.emit(GameEvent.WeaponUnlocked, { weaponId: wid, name: wid });
    }
    // NV-INTEG-FIX P1：解锁 → HUD 动态槽扩列
    this.exclusiveRun.refreshHudWeaponSlots();
    // P2 修复（AI 测试报告 §4.7.3 次级观察）：局内共鸣达成后 HUD 常驻徽记此前无刷新路径（achieved 态不可达）——
    // 共鸣 commit 走 WeaponUnlocked 遥测，此处同步徽记四态
    if (this.weaponSystem.resonance.achievedIds().length > 0) this.hud.setResonanceBadge('achieved');
  }

  /** 暂停切换（Esc/P/移动暂停键；LEVEL_UP 期不响应，CM §5） */
  private togglePause(): void {
    if (this.runModes.bench) return; // 基准模式不暂停
    const cur = this.state.get();
    if (cur === GamePhase.RUNNING) this.state.set(GamePhase.PAUSED);
    else if (cur === GamePhase.PAUSED) this.state.set(GamePhase.RUNNING);
  }

  private onRestartRequested(): void {
    this.scene.restart(); // CM R1/R2：重置本局回 RUNNING
  }

  private onToMenuRequested(): void {
    this.scene.start('Boot'); // ux-spec §1：返回启动（重载 BootScene → Play）
  }

  /** 状态副作用集中处理（ADR-003 / CM §5）；TASK-28：LEVEL_UP/PAUSED 同时暂停角色动画；M3 序章 PROLOGUE 同冻结 */
  private applyPhase(phase: GamePhase): void {
    switch (phase) {
      case GamePhase.PROLOGUE:
      case GamePhase.EXCLUSIVE_SELECT: // NV-INTEG-FIX P0-2：专武选择页同冻结（世界/输入/动画）
      case GamePhase.LEVEL_UP:
      case GamePhase.PAUSED:
        this.physics.pause();
        this.tweens.pauseAll();
        this.anims.pauseAll(); // TASK-28：动画随世界冻结
        if (this.inputSource) this.inputSource.setEnabled(false); // 冻结移动输入 + 摇杆隐藏（create 早期未装配时守卫）
        break;
      case GamePhase.RUNNING:
        this.physics.resume();
        this.tweens.resumeAll();
        this.anims.resumeAll(); // TASK-28：恢复动画
        // 输入源默认 enabled=true；守卫防 create 早期同步转 RUNNING（smoke/bench 直接进战斗）时未装配
        if (this.inputSource) this.inputSource.setEnabled(true); // 恢复；移动向量归零由适配器处理（ux-spec §3 ②④）
        break;
      case GamePhase.GAMEOVER:
        // 结算页由 ResultsOverlay 接管（E4-S4）；此处先冻结输入（ADR-003 / CM §5）
        this.inputSource.setEnabled(false);
        break;
    }
  }

  /** 暂停菜单刷新（PAUSED 进入/开关切换后同步 UI 状态） */
  private refreshPauseOverlay(): void {
    const audio = AudioManager.getInstance();
    this.pauseOverlay.show({
      muted: audio.isMuted(),
      reduceFlash: audio.isReduceFlash(),
      haptics: audio.isHaptics(),
    });
  }

  /** 玩家 HP 比例（0..1；基准模式免死 maxHp 极大 → 视为满血，避免濒死音频误触发） */
  private playerHpFraction(): number {
    const maxHp = this.player.stats.maxHp;
    if (!Number.isFinite(maxHp) || maxHp <= 0 || maxHp >= 1e9) return 1;
    return this.player.stats.hp / maxHp;
  }

  private onShutdown(): void {
    // Phase 6 音频：解绑事件 → 停音乐层（重开 scene.restart 由 startGameplay 恢复）
    this.unbindAudioEvents?.();
    this.unbindAudioEvents = null;
    AudioManager.getInstance().stopGameplay();
    this.pauseOverlay.destroy();
    // M3 轻叙事：解绑事件订阅 + 销毁 DOM 覆盖层（配合 resetGameEvents 防泄漏）
    this.unbindNarratives?.();
    this.unbindNarratives = null;
    this.narratives?.destroy();
    this.prologue?.destroy();
    this.exclusiveSelect?.destroy();
    this.killLoot.destroyChest();
    this.requiemRingTimer?.remove(false);
    this.requiemRingTimer = null;
    this.markers?.destroy();
    this.floatTexts?.destroy(); // P2-7②
    this.oathkeeperView?.destroy(); // NV-ENG-EXEC-25：守誓者精灵（scene 重建时防泄漏）
    resetGameEvents(); // 防泄漏（ARCH §3.4 约定）
    this.inputSource.destroy();
    this.overlay.destroy();
    this.hud.destroy();
    this.results.destroy();
  }
}
