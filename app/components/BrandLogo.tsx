import React from 'react';

export function BrandLogo({
  size = 32,
  inverted = false,
}: {
  size?: number;
  inverted?: boolean;
}) {
  const ringStroke = inverted ? 'var(--color-white)' : 'var(--color-navy)';
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      style={{ flexShrink: 0, display: 'block' }}
    >
      <path
        d="M16 2.8c7.6 0 13.4 5.6 13.2 13.1-.2 7.4-6.2 13.3-13.6 13.2C8.4 29 2.6 23.2 2.8 15.9 3 8.5 8.7 2.8 16 2.8z"
        stroke={ringStroke}
        strokeWidth="1.6"
      />
      <path
        d="M14.6 8.4c4.6-.1 8.2 3.3 8.1 7.8-.1 4.4-3.8 7.9-8.3 7.8-4.3-.1-7.6-3.6-7.5-7.9.1-4.2 3.4-7.6 7.7-7.7z"
        stroke={ringStroke}
        strokeWidth="1.6"
      />
      <path
        d="M13.4 13.2c1.8 0 3.2 1.4 3.2 3.1s-1.5 3.1-3.3 3.1-3.1-1.4-3.1-3.1 1.4-3.1 3.2-3.1z"
        stroke={ringStroke}
        strokeWidth="1.6"
      />
      <circle cx="23.6" cy="8.6" r="3.4" fill="var(--color-alpenglow)" />
    </svg>
  );
}
