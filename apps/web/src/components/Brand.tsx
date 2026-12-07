import type { ReactNode } from 'react';

export function LogoMark({ size = 30 }: { size?: number }) {
  const nodes = [
    [16, 8],
    [22, 12.5],
    [22, 19.5],
    [16, 24],
    [10, 19.5],
    [10, 12.5],
  ];
  return (
    <svg className="kb-mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <rect width="32" height="32" rx="9" fill="var(--ant-color-primary)" />
      <path
        d="M16 8v16M10 12.5l6 3.5 6-3.5M10 19.5l6-3.5 6 3.5"
        fill="none"
        stroke="#fff"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
      {nodes.map(([x, y], i) => (
        <circle
          key={i}
          className="node"
          style={{ animationDelay: `${i * 0.4}s` }}
          cx={x}
          cy={y}
          r="2.1"
          fill="#fff"
        />
      ))}
    </svg>
  );
}

export function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <span className="kb-logo">
      <LogoMark />
      {!compact && (
        <span className="kb-wordmark">
          <span className="name">TaskFlow</span>
          <span className="sub">Knowledge Brain</span>
        </span>
      )}
    </span>
  );
}

interface EmptyStateProps {
  icon: ReactNode;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}

export function EmptyState({ icon, title, children, action }: EmptyStateProps) {
  return (
    <div className="kb-empty">
      <div className="art" aria-hidden>
        {icon}
      </div>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action && <div className="action">{action}</div>}
    </div>
  );
}
