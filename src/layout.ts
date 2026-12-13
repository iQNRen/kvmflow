import type { Device, LayoutState, Screen } from './types'

const SNAP_TOLERANCE = 80

export interface FlattenedScreen extends Screen {
  deviceName: string
  deviceColor: string
  platform: Device['platform']
  online: boolean
  inputReady: boolean
  upgrading?: boolean
  role: Device['role']
}

export interface LayoutBounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
  width: number
  height: number
}

export interface ScreenPosition {
  x: number
  y: number
}

export function screenPositionOverlaps(
  layout: LayoutState,
  screenId: string,
  nextPosition: ScreenPosition,
): boolean {
  const movingScreen = getScreenById(layout, screenId)
  if (!movingScreen) {
    return false
  }

  const nextScreen = { ...movingScreen, ...nextPosition }
  return flattenScreens(layout).some(
    (screen) => screen.id !== screenId && screensOverlap(nextScreen, screen),
  )
}

export function snapOverlappingScreenPosition(
  layout: LayoutState,
  screenId: string,
  nextPosition: ScreenPosition,
  startPosition: ScreenPosition,
): ScreenPosition | null {
  const movingScreen = getScreenById(layout, screenId)
  if (!movingScreen) {
    return null
  }

  const nextScreen = { ...movingScreen, ...nextPosition }
  let target: Screen | null = null
  let targetOverlapArea = 0
  for (const screen of flattenScreens(layout)) {
    if (screen.id === screenId) {
      continue
    }

    const area = screenOverlapArea(nextScreen, screen)
    if (area > targetOverlapArea) {
      target = screen
      targetOverlapArea = area
    }
  }

  if (!target) {
    return null
  }

  const dx = nextPosition.x - startPosition.x
  const dy = nextPosition.y - startPosition.y
  const horizontal = Math.abs(dx) >= Math.abs(dy)
  const movingCenterX = nextScreen.x + nextScreen.width / 2
  const movingCenterY = nextScreen.y + nextScreen.height / 2
  const targetCenterX = target.x + target.width / 2
  const targetCenterY = target.y + target.height / 2
  const snapped = horizontal
    ? {
        x:
          movingCenterX < targetCenterX || (movingCenterX === targetCenterX && dx < 0)
            ? target.x - movingScreen.width
            : target.x + target.width,
        y: nextPosition.y,
      }
    : {
        x: nextPosition.x,
        y:
          movingCenterY < targetCenterY || (movingCenterY === targetCenterY && dy < 0)
            ? target.y - movingScreen.height
            : target.y + target.height,
      }

  return screenPositionOverlaps(layout, screenId, snapped) ? null : snapped
}

export function flattenScreens(layout: LayoutState): FlattenedScreen[] {
  return layout.devices.flatMap((device) =>
    device.screens.map((screen) => ({
      ...screen,
      deviceName: device.name,
      deviceColor: device.color,
      platform: device.platform,
      online: device.online,
      inputReady: device.inputReady,
      upgrading: device.upgrading,
      role: device.role,
    })),
  )
}

export function getLayoutBounds(screens: Screen[]): LayoutBounds {
  const minX = Math.min(...screens.map((screen) => screen.x))
  const minY = Math.min(...screens.map((screen) => screen.y))
  const maxX = Math.max(...screens.map((screen) => screen.x + screen.width))
  const maxY = Math.max(...screens.map((screen) => screen.y + screen.height))

  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(maxX - minX, 1),
    height: Math.max(maxY - minY, 1),
  }
}

function screensOverlap(a: Screen, b: Screen) {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  )
}

function screenOverlapArea(a: Screen, b: Screen) {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return width > 0 && height > 0 ? width * height : 0
}

export function moveScreen(
  layout: LayoutState,
  screenId: string,
  nextPosition: ScreenPosition,
): LayoutState {
  return {
    ...layout,
    devices: layout.devices.map((device) => ({
      ...device,
      screens: device.screens.map((screen) =>
        screen.id === screenId ? { ...screen, ...nextPosition } : screen,
      ),
    })),
  }
}

export function snapScreenPosition(
  layout: LayoutState,
  screenId: string,
  nextPosition: ScreenPosition,
): ScreenPosition {
  const movingScreen = getScreenById(layout, screenId)
  if (!movingScreen) {
    return nextPosition
  }

  const screens = flattenScreens(layout).filter((screen) => screen.id !== screenId)

  return {
    x: snapAxis(
      nextPosition.x,
      screens.flatMap((screen) => [
        screen.x,
        screen.x + screen.width,
        screen.x - movingScreen.width,
        screen.x + screen.width - movingScreen.width,
      ]),
    ),
    y: snapAxis(
      nextPosition.y,
      screens.flatMap((screen) => [
        screen.y,
        screen.y + screen.height,
        screen.y - movingScreen.height,
        screen.y + screen.height - movingScreen.height,
      ]),
    ),
  }
}

function snapAxis(value: number, candidates: number[]) {
  let closest = value
  let closestDistance = SNAP_TOLERANCE + 1

  for (const candidate of candidates) {
    const distance = Math.abs(value - candidate)
    if (distance < closestDistance) {
      closest = candidate
      closestDistance = distance
    }
  }

  return closestDistance <= SNAP_TOLERANCE ? closest : value
}

export function getScreenById(layout: LayoutState, screenId: string) {
  return flattenScreens(layout).find((screen) => screen.id === screenId)
}

export interface SharedEdgeSegment {
  key: string
  orientation: 'vertical' | 'horizontal'
  x1: number
  y1: number
  x2: number
  y2: number
}

/** Finds touching screen edges across different devices so the canvas can highlight crossing bridges. */
export function getSharedEdgeSegments(screens: FlattenedScreen[]): SharedEdgeSegment[] {
  const tolerance = 6
  const minOverlap = 24
  const segments: SharedEdgeSegment[] = []

  for (let i = 0; i < screens.length; i += 1) {
    for (let j = i + 1; j < screens.length; j += 1) {
      const a = screens[i]
      const b = screens[j]
      if (a.deviceId === b.deviceId) {
        continue
      }

      const overlapTop = Math.max(a.y, b.y)
      const overlapBottom = Math.min(a.y + a.height, b.y + b.height)
      if (overlapBottom - overlapTop >= minOverlap) {
        if (Math.abs(a.x + a.width - b.x) <= tolerance) {
          const x = (a.x + a.width + b.x) / 2
          segments.push({
            key: `${a.id}-${b.id}-v`,
            orientation: 'vertical',
            x1: x,
            y1: overlapTop + 10,
            x2: x,
            y2: overlapBottom - 10,
          })
        } else if (Math.abs(b.x + b.width - a.x) <= tolerance) {
          const x = (b.x + b.width + a.x) / 2
          segments.push({
            key: `${b.id}-${a.id}-v`,
            orientation: 'vertical',
            x1: x,
            y1: overlapTop + 10,
            x2: x,
            y2: overlapBottom - 10,
          })
        }
      }

      const overlapLeft = Math.max(a.x, b.x)
      const overlapRight = Math.min(a.x + a.width, b.x + b.width)
      if (overlapRight - overlapLeft >= minOverlap) {
        if (Math.abs(a.y + a.height - b.y) <= tolerance) {
          const y = (a.y + a.height + b.y) / 2
          segments.push({
            key: `${a.id}-${b.id}-h`,
            orientation: 'horizontal',
            x1: overlapLeft + 10,
            y1: y,
            x2: overlapRight - 10,
            y2: y,
          })
        } else if (Math.abs(b.y + b.height - a.y) <= tolerance) {
          const y = (b.y + b.height + a.y) / 2
          segments.push({
            key: `${b.id}-${a.id}-h`,
            orientation: 'horizontal',
            x1: overlapLeft + 10,
            y1: y,
            x2: overlapRight - 10,
            y2: y,
          })
        }
      }
    }
  }

  return segments
}

/** Places local screens first and snaps remote devices cleanly side-by-side along touching edges. */
export function autoArrangeLayout(layout: LayoutState): LayoutState {
  const localDevice = layout.devices.find((device) => device.role === 'local')
  const localScreens = localDevice?.screens ?? []
  const anchorCenterY =
    localScreens.length > 0
      ? localScreens.reduce((sum, s) => sum + s.y + s.height / 2, 0) / localScreens.length
      : 0

  let cursorX =
    localScreens.length > 0
      ? Math.max(...localScreens.map((screen) => screen.x + screen.width))
      : 0

  const devices = layout.devices.map((device) => {
    if (device.role === 'local' || device.screens.length === 0) {
      return device
    }

    const deviceBounds = getLayoutBounds(device.screens)
    const offsetX = cursorX - deviceBounds.minX
    const deviceCenterY = deviceBounds.minY + deviceBounds.height / 2
    const offsetY = Math.round(anchorCenterY - deviceCenterY)
    cursorX += deviceBounds.width

    return {
      ...device,
      screens: device.screens.map((screen) => ({
        ...screen,
        x: Math.round(screen.x + offsetX),
        y: Math.round(screen.y + offsetY),
      })),
    }
  })

  return {
    ...layout,
    devices,
  }
}
