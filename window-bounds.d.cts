export interface WindowBoundsDefaults {
  width: number;
  height: number;
  minWidth?: number;
  minHeight?: number;
}
export interface WindowBoundsState {
  width: number;
  height: number;
  x?: number;
  y?: number;
  maximized: boolean;
}
export function sanitizeWindowBounds(saved: unknown, displays: Array<{ workArea: { x: number; y: number; width: number; height: number } }>, defaults: WindowBoundsDefaults): WindowBoundsState;
export function loadWindowBounds(filePath: string, screenObj: { getAllDisplays(): Array<{ workArea: { x: number; y: number; width: number; height: number } }> }, defaults: WindowBoundsDefaults): WindowBoundsState;
export function saveWindowBounds(filePath: string, win: any): boolean;
export function trackWindowBounds(win: any, filePath: string, options?: { delayMs?: number }): { flush(): void; dispose(): void };
