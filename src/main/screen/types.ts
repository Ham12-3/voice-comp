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
  /** With more than one screen: this one's number (1 is the left-most). */
  screen?: number;
  /** How long the capture took, ms. */
  captureMs: number;
}

/** An image that is not a full screenshot (a zoom), so has no geometry of its own. */
export interface ImageOut {
  data: Buffer;
  mediaType: ImageMediaType;
  width: number;
  height: number;
}

/** A connected display, numbered for Claude (left to right, then top to bottom). */
export interface ScreenInfo {
  number: number;
  displayId: number;
  bounds: Rect;
}

/** Every screen captured at once (Guide mode). */
export interface ScreenSet {
  /** In screen-number order. */
  shots: ScreenShot[];
  /** Index in shots of the screen with the mouse pointer. */
  pointer: number;
  /** All connected screens, also ones left out of shots. */
  screens: ScreenInfo[];
}

export interface ScreenPort {
  /** False when the app cannot capture (for example, no Screen Recording permission). */
  available(): boolean;
  /** The display under the cursor, or a given display (Do mode keeps to one). */
  capture(displayId?: number): Promise<ScreenShot>;
  /** Every screen (up to a limit, always including the pointer's), in one capture. */
  captureAll?(): Promise<ScreenSet>;
  /** The connected screens, numbered. */
  screens?(): ScreenInfo[];
  /**
   * A region of a screenshot at full resolution, scaled to fit the screenshot's
   * own size. region is [x0, y0, x1, y1] in that screenshot's pixels.
   */
  zoom?(shot: ScreenShot, region: [number, number, number, number]): Promise<ImageOut>;
}
