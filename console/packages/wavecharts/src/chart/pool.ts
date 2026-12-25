/**
 * Element pools: axis ticks, labels and overlay boxes are created once and reused, so a pan or zoom frame updates
 * attributes in place instead of allocating and garbage-collecting elements (a weakness of zcharts).
 */
import type { Element, Group } from "zrender";

export class Pool<T extends Element> {
  private items: T[] = [];
  private used = 0;
  constructor(
    private readonly group: Group,
    private readonly create: () => T,
  ) {}

  /** Starts a frame: every element is free again. */
  begin(): void {
    this.used = 0;
  }

  /** The next element of this frame, shown. */
  take(): T {
    let el = this.items[this.used];
    if (!el) {
      el = this.create();
      this.items.push(el);
      this.group.add(el);
    }
    this.used++;
    el.show();
    return el;
  }

  /** Ends a frame: hides what was not taken. */
  end(): void {
    for (let i = this.used; i < this.items.length; i++) this.items[i]!.hide();
  }

  get size(): number {
    return this.items.length;
  }
}
