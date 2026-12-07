import { type ThemeConfig, theme as antdTheme } from 'antd';

/**
 * antd theme, ported from the design package. One accent (deep teal); every other colour carries
 * meaning (see `semantic`). Soft tag backgrounds are derived with `color-mix`, so they work in both
 * themes.
 */
const accent = '#0E7C7B';

export const semantic = {
  proposalType: { create: '#2E8B57', update: '#7B55C9', archive: '#6B7280' },
  proposalStatus: {
    pending: '#2F6FDB',
    accepted: '#2E8B57',
    rejected: '#C2413B',
    outdated: '#C77700',
    superseded: '#8A919C',
  },
  changeStatus: {
    received: '#6B7280',
    waiting_for_ai: '#C77700',
    processing: '#2F6FDB',
    proposed: '#0E7C7B',
    no_impact: '#8A919C',
    failed: '#C2413B',
  },
  changeType: { update: '#3B5BDB', new_feature: '#0E7C7B', deprecation: '#C2571B' },
  // "declined" is a calm slate-blue on purpose: an honest "I don't know" is not an error.
  answer: { answered: '#2E8B57', partial: '#B7791F', declined: '#52607A' },
  versionSource: { seed: '#6B7280', manual: '#2F6FDB', proposal: '#2E8B57', rollback: '#C2571B' },
} as const;

export type ThemeMode = 'light' | 'dark';

const light: ThemeConfig = {
  token: {
    colorPrimary: accent,
    colorInfo: '#2F6FDB',
    colorSuccess: '#2E8B57',
    colorWarning: '#C77700',
    colorError: '#C2413B',
    colorLink: accent,
    colorBgLayout: '#F6F7F8',
    colorBgContainer: '#FFFFFF',
    colorTextBase: '#1F2430',
    colorBorderSecondary: '#E8EAED',
    borderRadius: 8,
    borderRadiusLG: 12,
    borderRadiusSM: 6,
    fontSize: 14,
    controlHeight: 36,
  },
  components: {
    Layout: { headerBg: '#FFFFFF', siderBg: '#FFFFFF', headerHeight: 56, headerPadding: '0 20px' },
    Menu: {
      itemBorderRadius: 8,
      itemSelectedBg: '#E3F4F3',
      itemSelectedColor: accent,
      activeBarBorderWidth: 0,
      itemHeight: 40,
    },
    Table: { headerBg: '#FAFBFC', headerColor: '#5B6270', rowHoverBg: '#F6FBFB' },
    Button: { primaryShadow: 'none', fontWeight: 500 },
  },
};

const dark: ThemeConfig = {
  algorithm: antdTheme.darkAlgorithm,
  token: {
    ...light.token,
    colorPrimary: '#2FB5B2',
    colorLink: '#47C9C5',
    colorBgLayout: '#0F1317',
    colorBgContainer: '#171C22',
    colorBgElevated: '#1D232A',
    colorTextBase: '#E6E9EE',
    colorBorderSecondary: '#262D35',
  },
  components: {
    ...light.components,
    Layout: { headerBg: '#171C22', siderBg: '#171C22', headerHeight: 56, headerPadding: '0 20px' },
    Menu: {
      itemBorderRadius: 8,
      itemSelectedBg: '#173B3C',
      itemSelectedColor: '#47C9C5',
      activeBarBorderWidth: 0,
      itemHeight: 40,
      itemBg: 'transparent',
    },
    Table: { headerBg: '#1B2128', headerColor: '#9AA3AF', rowHoverBg: '#1C2830' },
  },
};

export const themes: Record<ThemeMode, ThemeConfig> = { light, dark };
