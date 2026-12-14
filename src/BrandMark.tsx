interface BrandMarkProps {
  className?: string;
}

/** Apple Universal-Control inspired KVMFlow emblem: two screens bridged by a pointer. */
export function BrandMark({ className = "brand-mark" }: BrandMarkProps) {
  return (
    <svg className={className} viewBox="0 0 36 36" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="kvmflow-mark-bg" x1="0.15" y1="0" x2="0.85" y2="1">
          <stop offset="0" stopColor="#1d4ed8" />
          <stop offset="0.55" stopColor="#2563eb" />
          <stop offset="1" stopColor="#0f172a" />
        </linearGradient>
      </defs>
      <rect width="36" height="36" rx="9" fill="url(#kvmflow-mark-bg)" />
      <rect
        x="0.5"
        y="0.5"
        width="35"
        height="35"
        rx="8.5"
        fill="none"
        stroke="#ffffff"
        strokeOpacity="0.16"
      />
      <rect x="4.5" y="11" width="11.5" height="9.5" rx="2" fill="#ffffff" fillOpacity="0.95" />
      <rect x="8.2" y="21.8" width="4.2" height="1.2" rx="0.6" fill="#ffffff" fillOpacity="0.7" />
      <rect
        x="20"
        y="11"
        width="11.5"
        height="9.5"
        rx="2"
        fill="#93c5fd"
        fillOpacity="0.32"
        stroke="#e0f2fe"
        strokeOpacity="0.6"
        strokeWidth="0.9"
      />
      <rect x="23.7" y="21.8" width="4.2" height="1.2" rx="0.6" fill="#e0f2fe" fillOpacity="0.45" />
      <path
        d="M15.6 13.2 L22.2 17.6 L18.9 18.4 L20.4 21.8 L18.7 22.5 L17.2 19.1 L15.6 21.1 Z"
        fill="#ffffff"
        stroke="#0f172a"
        strokeWidth="0.9"
        strokeLinejoin="round"
      />
    </svg>
  );
}
