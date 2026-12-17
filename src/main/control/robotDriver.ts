// InputDriver backed by @jitsi/robotjs (prebuilt for macOS and Windows).
// The rest of the app works in Electron's logical coordinates (points on
// macOS, DIPs on Windows).
//
// macOS: robotjs uses the same points (checked: robotjs and Electron report
// the same cursor position).
// Windows: Electron is per-monitor DPI aware, so robotjs's SendInput and
// GetCursorPos work in physical pixels. At 150% scaling a DIP of (100, 100)
// is pixel (150, 150), so each point is converted on the way in and out.

import robot from '@jitsi/robotjs';
import { screen } from 'electron';
import type { InputDriver, MouseButton } from './executor';
import type { RobotModifier } from './keys';

export function createRobotDriver(): InputDriver {
  // We pace actions ourselves.
  robot.setMouseDelay(0);
  robot.setKeyboardDelay(0);
  const win = process.platform === 'win32';
  const toDevice = (x: number, y: number) => (win ? screen.dipToScreenPoint({ x, y }) : { x, y });
  const fromDevice = (p: { x: number; y: number }) => (win ? screen.screenToDipPoint(p) : p);
  return {
    moveMouse: (x, y) => {
      const p = toDevice(x, y);
      robot.moveMouse(Math.round(p.x), Math.round(p.y));
    },
    mouseClick: (button: MouseButton, double) => robot.mouseClick(button, double),
    mouseToggle: (state, button: MouseButton) => robot.mouseToggle(state, button),
    // robotjs: positive y scrolls up on every OS, but positive x scrolls left.
    scroll: (dx, dy) => robot.scrollMouse(-dx, dy),
    keyTap: (key, mods: RobotModifier[]) => robot.keyTap(key, mods),
    keyToggle: (key, state, mods: RobotModifier[]) => robot.keyToggle(key, state, mods),
    typeString: (text) => robot.typeString(text),
    getMousePos: () => {
      const p = fromDevice(robot.getMousePos());
      return { x: Math.round(p.x), y: Math.round(p.y) };
    },
  };
}

/** Driver units per wheel click: pixels on macOS, wheel delta on Windows. */
export const SCROLL_UNITS_PER_CLICK = process.platform === 'win32' ? 120 : 60;
