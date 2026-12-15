interface BrandMarkProps {
  className?: string;
}

/** Staggered frosted glass displays linked by a smooth continuity pointer. */
export function BrandMark({ className = "brand-mark" }: BrandMarkProps) {
  return (
    <svg className={className} viewBox="0 0 36 36" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="kvmflow-mark-bg" x1="0.1" y1="0.05" x2="0.9" y2="0.95">
          <stop offset="0" stopColor="#2563eb" />
          <stop offset="0.48" stopColor="#3730a3" />
          <stop offset="1" stopColor="#090d1a" />
        </linearGradient>
        <radialGradient id="kvmflow-mark-aura" cx="0.54" cy="0.42" r="0.55">
          <stop offset="0" stopColor="#38bdf8" stopOpacity="0.48" />
          <stop offset="1" stopColor="#090d1a" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="kvmflow-mark-flow" x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" stopColor="#38bdf8" stopOpacity="0.15" />
          <stop offset="0.5" stopColor="#0ea5e9" stopOpacity="0.9" />
          <stop offset="1" stopColor="#ffffff" stopOpacity="0.98" />
        </linearGradient>
      </defs>
      <rect width="36" height="36" rx="9" fill="url(#kvmflow-mark-bg)" />
      <rect width="36" height="36" rx="9" fill="url(#kvmflow-mark-aura)" />
      <rect
        x="0.5"
        y="0.5"
        width="35"
        height="35"
        rx="8.5"
        fill="none"
        stroke="#ffffff"
        strokeOpacity="0.24"
      />
      <rect
        x="14.4"
        y="7.4"
        width="15.8"
        height="11.6"
        rx="2.6"
        fill="#e0f2fe"
        fillOpacity="0.28"
        stroke="#f0f9ff"
        strokeOpacity="0.72"
        strokeWidth="0.9"
      />
      <rect
        x="5.8"
        y="16.4"
        width="15.8"
        height="11.6"
        rx="2.6"
        fill="#ffffff"
        fillOpacity="0.97"
      />
      <path
        d="M11 23.2 C13.6 19.2, 16.8 16.4, 21.8 13.8"
        fill="none"
        stroke="url(#kvmflow-mark-flow)"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <path
        d="M19.4 11.4 L26.2 10.8 L24 17.2 L22.4 14.6 Z"
        fill="#ffffff"
        stroke="#ffffff"
        strokeWidth="0.8"
        strokeLinejoin="round"
      />
    </svg>
  );
}
