// InputDriver backed by @jitsi/robotjs (prebuilt for macOS and Windows).
// Coordinates are global logical points on both, the same space Electron's
// screen module uses (checked on macOS: robotjs and Electron report the same
// cursor position).

import robot from '@jitsi/robotjs';
import type { InputDriver, MouseButton } from './executor';
import type { RobotModifier } from './keys';

export function createRobotDriver(): InputDriver {
  // We pace actions ourselves.
  robot.setMouseDelay(0);
  robot.setKeyboardDelay(0);
  return {
    moveMouse: (x, y) => robot.moveMouse(x, y),
    mouseClick: (button: MouseButton, double) => robot.mouseClick(button, double),
    mouseToggle: (state, button: MouseButton) => robot.mouseToggle(state, button),
    // robotjs: positive y scrolls up on every OS, but positive x scrolls left.
    scroll: (dx, dy) => robot.scrollMouse(-dx, dy),
    keyTap: (key, mods: RobotModifier[]) => robot.keyTap(key, mods),
    keyToggle: (key, state, mods: RobotModifier[]) => robot.keyToggle(key, state, mods),
    typeString: (text) => robot.typeString(text),
    getMousePos: () => robot.getMousePos(),
  };
}

/** Driver units per wheel click: pixels on macOS, wheel delta on Windows. */
export const SCROLL_UNITS_PER_CLICK = process.platform === 'win32' ? 120 : 60;
