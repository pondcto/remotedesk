export type MouseButton = "left" | "middle" | "right" | "back" | "forward";
export interface Point { x: number; y: number }

/** Lowest layer: one implementation per operating system. Points are physical screen pixels. */
export interface InputDriver {
  move(p: Point): void;
  button(p: Point, button: MouseButton, down: boolean): void;
  /** Pixels, positive down and right, as in browser wheel events. */
  wheel(dx: number, dy: number): void;
  key(code: string, down: boolean): void;
  text(text: string): void;
  /** Turns on a display that has gone to sleep, as a touch of the mouse would. */
  wake(): void;
  /** Ignore the physical keyboard and mouse. Throws when the system won't allow it. */
  block(on: boolean): void;
  /** Returns the current native cursor position in physical screen pixels. Null when unavailable. */
  getCursorPos?(): Point | null;
}
