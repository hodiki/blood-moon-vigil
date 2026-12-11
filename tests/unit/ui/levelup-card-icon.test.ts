import { describe, it, expect } from 'vitest';
import { cardIconHtml, upgradeFrameForId } from '@/ui/levelup-overlay';

/**
 * ui-audit-backlog §15：部分升级 id（mc_* 专武强化 / up_d_* 衍生技强化）没有对应图标帧。
 * 卡面只调整布局、不编造像素：无帧时不占图标位，effectText 也不重复出现在图标盒里
 * （它已由卡面 effect 行承担）。
 */
describe('升级卡图标区：无帧卡不留空盒、不重复 effectText', () => {
  it('mc_ / up_d_ 映射不到 upg-* 帧', () => {
    expect(upgradeFrameForId('mc_lantern_1')).toBeNull();
    expect(upgradeFrameForId('up_d_lantern')).toBeNull();
  });

  it('有帧 id 按 content-id-frame-map 规则映射', () => {
    expect(upgradeFrameForId('up_g_1')).toBe('upg-g-1');
    expect(upgradeFrameForId('up_w_a1')).toBe('upg-w-a1');
    expect(upgradeFrameForId('up_a_cd')).toBe('upg-a-cd');
    expect(upgradeFrameForId('key_scope')).toBe('upg-key-scope');
  });

  it('无帧 → 不渲染图标位（否则「机制改变」会在图标盒与 effect 行各出现一次）', () => {
    const frame = upgradeFrameForId('mc_lantern_1');
    expect(cardIconHtml(frame, '机制改变')).toBe('');
    expect(cardIconHtml(upgradeFrameForId('up_d_lantern'), '机制改变')).toBe('');
  });

  it('有帧 → 图标盒含文字兜底，且兜底文案只出现一次', () => {
    const html = cardIconHtml(upgradeFrameForId('up_g_1'), '数值提升');
    expect(html).toContain('bmv-v2-icon');
    expect(html.split('数值提升')).toHaveLength(2); // 恰好一处
    expect(html).not.toContain('bmv-star');
  });

  it('解锁变体（★ 新武器）在有帧时才随图标盒出现', () => {
    expect(cardIconHtml(upgradeFrameForId('up_w_a1'), '机制改变', true)).toContain('★');
    expect(cardIconHtml(null, '机制改变', true)).toBe('');
  });

  it('文案进 HTML 前转义，不吃掉标签', () => {
    expect(cardIconHtml('upg-g-1', '<b>值</b>')).toContain('&lt;b&gt;值&lt;/b&gt;');
  });
});
