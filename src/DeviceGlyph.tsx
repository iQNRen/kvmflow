import type { Platform } from './types'

interface DeviceGlyphProps {
  platform: Platform | string
  className?: string
  size?: number
}

/** Apple SF-Symbol inspired MacBook / Desktop display silhouette. */
export function DeviceGlyph({ platform, className, size = 16 }: DeviceGlyphProps) {
  if (platform === 'macos') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className}
        aria-hidden="true"
      >
        <rect
          x="4"
          y="4.5"
          width="16"
          height="11"
          rx="2"
          fill="currentColor"
          fillOpacity="0.1"
        />
        <path d="M2.5 17.5h19l-1 1.5H3.5l-1-1.5Z" fill="currentColor" fillOpacity="0.18" />
        <path d="M2 17.5h20" />
      </svg>
    )
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <rect
        x="3"
        y="4"
        width="18"
        height="12"
        rx="2.2"
        fill="currentColor"
        fillOpacity="0.1"
      />
      <path d="M9 19.5h6M12 16v3.5" />
    </svg>
  )
}
