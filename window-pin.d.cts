export function toggleWindowPin(win: {
  isAlwaysOnTop(): boolean
  setAlwaysOnTop(flag: boolean, level?: 'screen-saver'): void
}, platform?: string): boolean
