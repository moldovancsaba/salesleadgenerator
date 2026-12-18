import React from 'react';

export function Heat({
  variant,
  className = '',
  children,
}: {
  variant: 'soft' | 'band';
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={`heat heat--${variant} ${className}`.trim()}>
      <div className="heat-glow" aria-hidden="true" />
      <div className="heat-shade" aria-hidden="true" />
      <div className="heat-lines" aria-hidden="true" />
      {children}
    </div>
  );
}
