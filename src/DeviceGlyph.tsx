import type { Platform } from './types'

interface DeviceGlyphProps {
  platform: Platform | string
  className?: string
  size?: number
}

/** Minimalist MacBook / Desktop display silhouette shared by the tray popover and layout canvas. */
export function DeviceGlyph({ platform, className, size = 16 }: DeviceGlyphProps) {
  if (platform === 'macos') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className}
        aria-hidden="true"
      >
        <path d="M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9H4V6z" />
        <path d="M2 17h20" />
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
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 16v4" />
    </svg>
  )
}
