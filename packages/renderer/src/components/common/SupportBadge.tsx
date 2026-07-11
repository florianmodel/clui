import type { CSSProperties } from 'react';
import type { SupportTier } from '@gui-bridge/shared';

const LABELS: Record<SupportTier, string> = {
  verified: 'Verified', compatible: 'Compatible', experimental: 'Experimental', unsupported: 'Needs attention',
};

const COLORS: Record<SupportTier, { color: string; background: string; border: string }> = {
  verified: { color: '#16784b', background: 'rgba(39, 174, 96, 0.12)', border: 'rgba(39, 174, 96, 0.3)' },
  compatible: { color: '#2367a8', background: 'rgba(52, 152, 219, 0.12)', border: 'rgba(52, 152, 219, 0.3)' },
  experimental: { color: '#9a6410', background: 'rgba(241, 196, 15, 0.14)', border: 'rgba(241, 196, 15, 0.35)' },
  unsupported: { color: '#a83b32', background: 'rgba(231, 76, 60, 0.12)', border: 'rgba(231, 76, 60, 0.3)' },
};

export function SupportBadge({ tier = 'experimental', title }: { tier?: SupportTier; title?: string }) {
  return <span title={title} style={{ ...styles.badge, ...COLORS[tier] }}>{LABELS[tier]}</span>;
}

const styles: Record<string, CSSProperties> = {
  badge: { display: 'inline-flex', alignItems: 'center', width: 'fit-content', padding: '2px 7px', borderRadius: 999, border: '1px solid', fontSize: 9, fontWeight: 750, letterSpacing: '0.03em', whiteSpace: 'nowrap' },
};
