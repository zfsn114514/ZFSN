import { siteDefaults, nodeDefaults, normalizeSite } from './site-settings.js';
export function appearanceDefaults(theme = 'classic') {
  const base = { ...siteDefaults, menu: { ...siteDefaults.menu }, typing: { ...siteDefaults.typing },
    nodes: nodeDefaults.map(n => ({ ...n })) };
  if (theme === 'galaxy') return { ...base, theme, accent: '#8b7cff', background: '#05060f', motion: true };
  if (theme === 'sakura') return { ...base, theme, accent: '#e8749f', background: '#fff7fa', motion: true };
  if (theme === 'eldenring') return { ...base, theme, accent: '#d8b46a', background: '#0a0805', motion: true };
  if (theme === 'deepdive') return { ...base, theme, accent: '#ff6a63', background: '#100b10', motion: true };
  if (theme === 'nightcity') return { ...base, theme, accent: '#ff4d5c', background: '#070d16', motion: true };
  return theme === 'cyberpunk'
    ? { ...base, theme, accent: '#f3e600', background: '#080c12', motion: true }
    : { ...base, theme: 'classic', accent: '#22d3ee', background: '#0a0f14', motion: true };
}

export function validateAppearance(value) {
  if (!value || !['classic', 'cyberpunk', 'nightcity', 'deepdive', 'eldenring', 'blockcraft', 'galaxy', 'sakura'].includes(value.theme) ||
      !/^#[0-9a-f]{6}$/i.test(value.accent) || !/^#[0-9a-f]{6}$/i.test(value.background) ||
      typeof value.motion !== 'boolean') {
    throw new Error('请选择有效主题、六位颜色值和动效开关');
  }
  return { theme: value.theme, accent: value.accent.toLowerCase(), background: value.background.toLowerCase(), motion: value.motion, ...normalizeSite(value, true) };
}
