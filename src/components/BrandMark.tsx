import React from 'react';

export function BrandMark({ className = 'w-6 h-6' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M16 3C16 3 6.5 13.4 6.5 19.7C6.5 24.95 10.75 29 16 29C21.25 29 25.5 24.95 25.5 19.7C25.5 13.4 16 3 16 3Z"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinejoin="round"
      />
      <circle cx="16" cy="19.5" r="3.2" fill="currentColor" />
      <path
        d="M16 12.5V16.3M16 22.7V26.2"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}
