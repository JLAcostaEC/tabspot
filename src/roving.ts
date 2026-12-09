/**
 * Roving tabindex manager.
 *
 * For a roving root, exactly one item carries `tabindex="0"` (the tab stop) and
 * the rest `tabindex="-1"`, so `Tab` treats the whole widget as a single stop
 * while arrows navigate within it. The tab stop follows focus.
 *
 * Tabspot owns the `tabindex` of managed items while roving is on, snapshots the
 * author's original value, and restores it on unregister/destroy. The observer
 * ignores `tabindex` mutations on managed elements (see `isManaged`) so these
 * writes never trigger a rebuild.
 */

interface RovingState {
  items: Set<HTMLElement>;
  /** Managed items the tab stop must never rest on (the mover's `skip`). */
  skipped: Set<HTMLElement>;
  tabStop: HTMLElement | null;
}

export class RovingManager {
  private owners = new WeakMap<HTMLElement, { root: HTMLElement; original: string | null }>();
  private roots = new Map<HTMLElement, RovingState>();

  /** True if `el` is currently a roving-managed item of any root. */
  isManaged(el: HTMLElement): boolean {
    return this.owners.has(el);
  }

  private setTab(el: HTMLElement, value: "0" | "-1"): void {
    if (el.getAttribute("tabindex") !== value) el.setAttribute("tabindex", value);
  }

  private restore(el: HTMLElement): void {
    const owner = this.owners.get(el);
    if (!owner) return;
    if (owner.original === null) el.removeAttribute("tabindex");
    else el.setAttribute("tabindex", owner.original);
    this.owners.delete(el);
  }

  private takeOwnership(root: HTMLElement, el: HTMLElement): void {
    const owner = this.owners.get(el);
    if (!owner) {
      this.owners.set(el, { root, original: el.getAttribute("tabindex") });
      return;
    }
    if (owner.root === root) return;

    // A moved item keeps its original tabindex until its new owner releases it.
    const previous = this.roots.get(owner.root);
    if (previous) {
      previous.items.delete(el);
      previous.skipped.delete(el);
      if (previous.tabStop === el) {
        const next = [...previous.items].find(
          (item) => owner.root.contains(item) && !previous.skipped.has(item),
        );
        previous.tabStop = next ?? null;
        if (next) this.setTab(next, "0");
      }
    }
    owner.root = root;
  }

  /**
   * (Re)apply roving over `items` for `root`. The tab stop is, in order of
   * preference: `preferred` (if a managed item), the previous tab stop (if still
   * present), else the first item — each only if not `skipped`.
   *
   * A skipped item stays MANAGED rather than being left out: that way it carries
   * `tabindex="-1"` and `Tab` passes it by, instead of keeping whatever tabindex
   * the author left on it and possibly becoming a stop of its own.
   */
  apply(
    root: HTMLElement,
    items: HTMLElement[],
    preferred: HTMLElement | null,
    skipped: ReadonlySet<HTMLElement> = new Set(),
  ): void {
    const set = new Set(items);
    const prev = this.roots.get(root);
    if (prev) {
      for (const el of prev.items) {
        if (!set.has(el)) this.restore(el);
      }
    }
    const canStop = (el: HTMLElement | null | undefined): boolean =>
      el != null && set.has(el) && !skipped.has(el);
    let stop: HTMLElement | null = null;
    if (canStop(preferred)) stop = preferred;
    else if (canStop(prev?.tabStop)) stop = prev?.tabStop ?? null;
    else stop = items.find((el) => !skipped.has(el)) ?? null;

    for (const el of items) {
      this.takeOwnership(root, el);
      this.setTab(el, el === stop ? "0" : "-1");
    }
    this.roots.set(root, { items: set, skipped: new Set(skipped), tabStop: stop });
  }

  /** Migrate the tab stop of `root` to `to` (a managed, non-skipped item). No-op otherwise. */
  migrate(root: HTMLElement, to: HTMLElement): void {
    const st = this.roots.get(root);
    if (!st || !st.items.has(to) || st.skipped.has(to) || st.tabStop === to) return;
    if (st.tabStop && st.items.has(st.tabStop)) this.setTab(st.tabStop, "-1");
    this.setTab(to, "0");
    st.tabStop = to;
  }

  /** Stop managing `root`, restoring each item's original tabindex. */
  unregister(root: HTMLElement): void {
    const st = this.roots.get(root);
    if (!st) return;
    for (const el of st.items) this.restore(el);
    this.roots.delete(root);
  }

  /** Restore every managed root (used by engine destroy). */
  destroyAll(): void {
    // Copy keys: unregister() mutates `this.roots` during iteration.
    for (const root of Array.from(this.roots.keys())) this.unregister(root);
  }
}
