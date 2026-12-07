import type { ThemeConfig } from 'antd';

/**
 * antd theme, ported from the design package (light only). One accent (deep teal); every other
 * colour carries meaning (see `semantic`). Soft tag backgrounds are derived with `color-mix`.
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

export const theme: ThemeConfig = {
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
    // Not bundled: used if installed, otherwise the system font.
    fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
    fontFamilyCode: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
    fontSize: 14,
    fontSizeHeading1: 30,
    fontSizeHeading2: 24,
    fontSizeHeading3: 20,
    fontSizeHeading4: 16,
    controlHeight: 36,
    padding: 16,
    paddingLG: 24,
    margin: 16,
    marginLG: 24,
    boxShadowTertiary: '0 1px 2px rgba(16,24,40,.04), 0 1px 3px rgba(16,24,40,.06)',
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
    Card: { headerFontSize: 15 },
    Table: { headerBg: '#FAFBFC', headerColor: '#5B6270', rowHoverBg: '#F6FBFB' },
    Tag: { borderRadiusSM: 6 },
    Button: { primaryShadow: 'none', fontWeight: 500 },
  },
};
