import React from 'react';

export function PageHeader({ title, sub, actions }: { title: string; sub?: string; actions?: React.ReactNode }) {
  return (
    <div className="toolbar">
      <div>
        <h1 style={{ fontSize: 'var(--t-lg)' }}>{title}</h1>
        {sub && <div style={{ color: 'var(--soft)', fontSize: 'var(--t-xs)' }}>{sub}</div>}
      </div>
      <div className="grow" />
      {actions}
    </div>
  );
}
