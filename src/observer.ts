import type { Engine } from "./core.ts";
import { setTabspotAttributes } from "./attributes.ts";
import { readTabspotConfig, TABSPOT_ATTR } from "./parser.ts";
import type { TabspotObserverAPI, TabspotObserverRegistration } from "./types.ts";

interface Pending {
  registration: TabspotObserverRegistration;
  ref: WeakRef<HTMLElement> | null;
}

const DECLARATION_SELECTOR = `[${TABSPOT_ATTR}]`;

/**
 * Discovers declarative roots and marks existing roots dirty on relevant changes.
 * Also drives the `tabspotObserver` pending-target queue.
 */
export class DomReactor {
  private observer: MutationObserver;
  private pending = new Map<string, Pending>();

  constructor(private engine: Engine) {
    this.observer = new MutationObserver((records) => this.onMutations(records));
  }

  start(): void {
    this.observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [TABSPOT_ATTR, "tabindex", "disabled", "hidden", "aria-hidden"],
    });
    for (const el of document.querySelectorAll(DECLARATION_SELECTOR)) {
      if (el instanceof HTMLElement) this.engine.discoverRoot(el);
    }
  }

  stop(): void {
    this.observer.disconnect();
    this.pending.clear();
  }

  flush(): void {
    const records = this.observer.takeRecords();
    if (records.length > 0) this.onMutations(records);
  }

  api(): TabspotObserverAPI {
    return {
      observe: (registration) => this.register(registration),
      disconnect: (name) => {
        this.pending.delete(name);
      },
    };
  }

  private register(registration: TabspotObserverRegistration): void {
    const match = document.querySelector(registration.selector);
    if (match instanceof HTMLElement) {
      const applied = setTabspotAttributes({
        element: match,
        config: registration.config,
        merge: true,
      });
      // Only retain the WeakRef when the attributes were actually applied;
      // otherwise keep the entry queued so a later mutation can retry.
      this.pending.set(registration.name, {
        registration,
        ref: applied.ok ? new WeakRef(match) : null,
      });
      return;
    }
    this.pending.set(registration.name, { registration, ref: null });
  }

  private onMutations(records: MutationRecord[]): void {
    // Deduplicate per root within a single mutation batch: each root is marked
    // dirty at most once, regardless of how many records target it.
    const dirtyRoots = new Set<HTMLElement>();
    const addedHosts = new Set<Element>();
    const changedDeclarations = new Set<HTMLElement>();
    const removedRoots = new Set<HTMLElement>();

    const flag = (n: Node) => {
      for (const root of this.engine.rootElements()) {
        if (dirtyRoots.has(root)) continue;
        if (root === n || root.contains(n)) dirtyRoots.add(root);
      }
    };

    // A move within the observed document keeps the root registered.
    const checkRemovedRoot = (n: Node) => {
      if (!(n instanceof Element)) return;
      for (const root of this.engine.rootElements()) {
        if (n.contains(root) && !document.documentElement.contains(root)) removedRoots.add(root);
      }
    };

    for (const rec of records) {
      if (rec.type === "attributes") {
        // Tabspot's own roving tabindex writes must not trigger a rebuild: they
        // never change the tree structure, only which item is the tab stop.
        if (
          rec.attributeName === "tabindex" &&
          rec.target instanceof HTMLElement &&
          this.engine.isRovingManaged(rec.target)
        ) {
          continue;
        }
        flag(rec.target);
        if (rec.attributeName === TABSPOT_ATTR && rec.target instanceof HTMLElement) {
          changedDeclarations.add(rec.target);
        }
      } else if (rec.type === "childList") {
        // Removed nodes no longer belong to their former parent.
        flag(rec.target);
        rec.addedNodes.forEach((n) => {
          if (!(n instanceof Element) || !document.documentElement.contains(n)) return;
          if (n instanceof HTMLElement && this.engine.hasRoot(n)) dirtyRoots.add(n);
          addedHosts.add(n);
        });
        rec.removedNodes.forEach(checkRemovedRoot);
      }
    }

    for (const el of changedDeclarations) {
      if (this.engine.hasRoot(el) && !removedRoots.has(el) && !readTabspotConfig(el)?.root) {
        removedRoots.add(el);
      }
    }
    for (const root of removedRoots) this.engine.unregisterRoot(root);
    for (const root of dirtyRoots) {
      if (!removedRoots.has(root)) this.engine.markRootDirty(root);
    }

    // Use final DOM order so a new outer root is considered before nested declarations.
    const candidates = new Set<Element>();
    for (const el of changedDeclarations) {
      if (document.documentElement.contains(el) && el.hasAttribute(TABSPOT_ATTR)) {
        candidates.add(el);
      }
    }
    for (const host of addedHosts) {
      if (host.matches(DECLARATION_SELECTOR)) candidates.add(host);
      for (const el of host.querySelectorAll(DECLARATION_SELECTOR)) candidates.add(el);
    }
    for (const el of [...candidates].toSorted((a, b) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
    )) {
      if (el instanceof HTMLElement) this.engine.discoverRoot(el);
    }
    for (const host of addedHosts) this.tryMatchPending(host);
    if (addedHosts.size > 0 || changedDeclarations.size > 0) {
      this.engine.retryPendingControllers(changedDeclarations);
    }

    if (dirtyRoots.size > 0 || addedHosts.size > 0) {
      this.engine.logger.full("mutations processed", {
        records: records.length,
        dirtyRoots: dirtyRoots.size,
      });
    }
  }

  private tryMatchPending(added: Element): void {
    if (this.pending.size === 0) return;
    for (const [, entry] of this.pending) {
      if (entry.ref?.deref()) continue;
      const match = added.matches(entry.registration.selector)
        ? added
        : added.querySelector(entry.registration.selector);
      if (match instanceof HTMLElement) {
        const applied = setTabspotAttributes({
          element: match,
          config: entry.registration.config,
          merge: true,
        });
        if (applied.ok) entry.ref = new WeakRef(match);
      }
    }
  }
}
