import type { AppLanguage, ThemePreset } from './types'

export interface ThemePresetOption {
  id: ThemePreset
  cn: string
  en: string
  swatch: string
}

export const THEME_PRESETS: readonly ThemePresetOption[] = [
  { id: 'ocean', cn: '经典蓝', en: 'Ocean', swatch: '#0a84ff' },
  { id: 'aurora', cn: '极光紫', en: 'Aurora', swatch: '#8b5cf6' },
  { id: 'emerald', cn: '森系绿', en: 'Forest', swatch: '#10b981' },
  { id: 'graphite', cn: '石墨灰', en: 'Graphite', swatch: '#64748b' },
  { id: 'amber', cn: '暖阳琥珀', en: 'Amber', swatch: '#f59e0b' },
]

export function themePresetLabel(preset: ThemePreset, language: AppLanguage): string {
  const entry = THEME_PRESETS.find((item) => item.id === preset) ?? THEME_PRESETS[0]
  return language === 'cn' ? entry.cn : entry.en
}
