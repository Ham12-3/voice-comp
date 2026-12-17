// Screen capture types. No Electron imports, so the orchestrator and tests
// can use them.

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export type ImageMediaType = 'image/png' | 'image/jpeg';

export interface ScreenShot {
  /** Encoded image, kept in memory only. */
  data: Buffer;
  mediaType: ImageMediaType;
  /** Image size in pixels: the coordinate space Claude answers in. */
  width: number;
  height: number;
  displayId: number;
  /** The display's bounds in global logical coordinates (points / DIPs). */
  bounds: Rect;
  /** Image pixels per logical unit: width / bounds.width. */
  scale: number;
  /** Mouse pointer in image pixels, if it was on this display. */
  cursor?: Point;
  /** How long the capture took, ms. */
  captureMs: number;
}

export interface ScreenPort {
  /** False when the app cannot capture (for example, no Screen Recording permission). */
  available(): boolean;
  capture(): Promise<ScreenShot>;
}
