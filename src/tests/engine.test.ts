import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setTabspotActive, setTabspotAttributes, tabspot } from "../index.ts";
import { press } from "./fixtures/context.ts";

let instance: ReturnType<typeof tabspot>;

beforeEach(() => {
  document.body.innerHTML = "";
  instance = tabspot();
});
afterEach(() => instance.destroy());

describe("attributes / engine", () => {
  it("setTabspotAttributes writes valid data-tabspot", () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    setTabspotAttributes({ element: el, config: { root: {}, mover: { axis: "vertical" } } });
    const raw = el.getAttribute("data-tabspot");
    expect(raw).not.toBeNull();
    expect(JSON.parse(raw!)).toEqual({ root: {}, mover: { axis: "vertical" } });
    expect(el.hasAttribute("data-tabspot-root")).toBe(false);
  });

  it("rejects nested roots", () => {
    const outer = document.createElement("div");
    const inner = document.createElement("div");
    outer.appendChild(inner);
    document.body.appendChild(outer);
    setTabspotAttributes({ element: outer, config: { root: {} } });
    const result = setTabspotAttributes({ element: inner, config: { root: {} } });
    expect(result.ok).toBe(false);
    expect(inner.hasAttribute("data-tabspot")).toBe(false);
  });

  it("tabspot() returns the same singleton", () => {
    const a = tabspot({ debug: "basic" });
    const b = tabspot();
    expect(a).toBe(b);
  });

  it("MutationObserver marks tree dirty when DOM changes", async () => {
    const root = document.createElement("ul");
    root.setAttribute("tabindex", "-1");
    document.body.appendChild(root);
    const a = document.createElement("li");
    a.tabIndex = 0;
    a.textContent = "A";
    const b = document.createElement("li");
    b.tabIndex = 0;
    b.textContent = "B";
    root.append(a, b);
    setTabspotAttributes({
      element: root,
      config: { root: {}, mover: { axis: "vertical" } },
    });

    a.focus();
    a.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(b);

    // Insert C dynamically; next keydown should pick it up.
    const c = document.createElement("li");
    c.tabIndex = 0;
    c.textContent = "C";
    root.appendChild(c);
    await new Promise((r) => setTimeout(r, 10));
    b.focus();
    b.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(c);
  });

  it("ignoreKeys lets ArrowDown fall through to native", () => {
    const root = document.createElement("ul");
    document.body.appendChild(root);
    const a = document.createElement("li");
    a.tabIndex = 0;
    const b = document.createElement("li");
    b.tabIndex = 0;
    root.append(a, b);
    setTabspotAttributes({
      element: root,
      config: { root: {}, mover: { axis: "vertical", ignoreKeys: ["ArrowDown"] } },
    });

    a.focus();
    a.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    // Should NOT have moved focus — Tabspot ignored the key.
    expect(document.activeElement).toBe(a);
  });

  it("removing the root section unregisters the root", () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const a = document.createElement("button");
    const b = document.createElement("button");
    root.append(a, b);
    setTabspotAttributes({
      element: root,
      config: { root: {}, mover: { axis: "horizontal" } },
    });
    a.focus();
    a.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(b);

    // Drop the root section -> Tabspot should stop managing this subtree.
    setTabspotAttributes({
      element: root,
      config: { mover: { axis: "horizontal" } },
    });
    a.focus();
    a.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(a);
  });
});

describe("dynamic declarative roots", () => {
  const config = '{"root":{},"mover":{"axis":"horizontal"}}';
  const buttons = "<button>A</button><button>B</button>";
  const markup = `<div data-tabspot='${config}'>${buttons}</div>`;

  it.each([markup, `<section><article>${markup}</article></section>`])(
    "discovers a root in inserted markup: %s",
    async (html) => {
      document.body.insertAdjacentHTML("beforeend", html);
      await Promise.resolve();

      const [a, b] = document.querySelectorAll("button");
      expect(b.tabIndex).toBe(-1);
      press(a, "ArrowRight");
      expect(document.activeElement).toBe(b);
    },
  );

  it("registers and unregisters when a root declaration changes in place", async () => {
    document.body.innerHTML = `<div>${buttons}</div>`;
    const root = document.body.firstElementChild!;
    const [a, b] = root.querySelectorAll("button");
    await Promise.resolve();
    expect(b.hasAttribute("tabindex")).toBe(false);

    root.setAttribute("data-tabspot", config);
    await Promise.resolve();
    expect(b.tabIndex).toBe(-1);
    press(a, "ArrowRight");
    expect(document.activeElement).toBe(b);

    root.removeAttribute("data-tabspot");
    await Promise.resolve();
    expect(b.hasAttribute("tabindex")).toBe(false);
    press(a, "ArrowRight");
    expect(document.activeElement).toBe(a);
  });

  it("discovers an outer root first when both declarations change in one batch", async () => {
    instance.destroy();
    const registered: unknown[] = [];
    instance = tabspot({
      debug: "basic",
      logger: (_level, [message, detail]) => {
        if (message === "root registered") registered.push(detail);
      },
    });
    document.body.innerHTML = `<section><div>${buttons}</div></section>`;
    const outer = document.body.firstElementChild!;
    const inner = outer.firstElementChild!;
    await Promise.resolve();

    inner.setAttribute("data-tabspot", config);
    outer.setAttribute("data-tabspot", config);
    await Promise.resolve();

    expect(registered).toEqual([{ el: outer, opts: {} }]);
  });

  it.each([false, true])("binds a late activation controller (active: %s)", async (activate) => {
    document.body.innerHTML = `
      <ul data-tabspot='{"root":{},"mover":{"axis":"vertical","items":"li",
        "activation":{"mode":"activedescendant","controller":"#late-controller"}}}'>
        <li id="late-a">A</li>
        <li id="late-b">B</li>
      </ul>`;
    await Promise.resolve();
    if (activate) expect(setTabspotActive(document.getElementById("late-a")!).ok).toBe(true);

    const controller = document.createElement("input");
    controller.id = "late-controller";
    document.body.append(controller);
    await Promise.resolve();

    expect(controller.getAttribute("aria-activedescendant")).toBe(activate ? "late-a" : null);
    press(controller, "ArrowDown");
    expect(controller.getAttribute("aria-activedescendant")).toBe(activate ? "late-b" : "late-a");
    expect(document.activeElement).toBe(controller);
  });

  it.each([false, true])(
    "transfers roving ownership (remove old root immediately: %s)",
    async (removeImmediately) => {
      document.body.innerHTML = `
      <div data-tabspot='${config}'>
        <button tabindex="-1">Move me</button>
        <button>Stay</button>
      </div>`;
      const oldRoot = document.body.firstElementChild!;
      const [item, remaining] = oldRoot.querySelectorAll("button");
      await Promise.resolve();
      expect(item.tabIndex).toBe(0);

      const newRoot = document.createElement("div");
      newRoot.setAttribute("data-tabspot", config);
      newRoot.append(item);
      document.body.append(newRoot);
      if (removeImmediately) oldRoot.remove();
      await Promise.resolve();

      expect(item.tabIndex).toBe(0);
      if (!removeImmediately) {
        expect(remaining.tabIndex).toBe(0);
        oldRoot.remove();
        await Promise.resolve();
        expect(item.tabIndex).toBe(0);
      }
      newRoot.remove();
      await Promise.resolve();
      expect(item.getAttribute("tabindex")).toBe("-1");
    },
  );

  it("cleans up on removal and registers only once per mount", async () => {
    instance.destroy();
    const registrations: unknown[] = [];
    instance = tabspot({
      debug: "basic",
      logger: (_level, [message, detail]) => {
        if (message === "root registered") registrations.push(detail);
      },
    });
    const wrapper = document.createElement("section");
    wrapper.innerHTML = markup;
    const root = wrapper.firstElementChild!;
    const [a, b] = root.querySelectorAll("button");
    document.body.append(wrapper);
    root.setAttribute("data-tabspot", config);
    await Promise.resolve();
    expect(registrations).toHaveLength(1);
    expect(b.tabIndex).toBe(-1);

    wrapper.remove();
    document.body.append(wrapper);
    await Promise.resolve();
    expect(registrations).toHaveLength(1);

    wrapper.remove();
    await Promise.resolve();
    expect(a.hasAttribute("tabindex")).toBe(false);
    expect(b.hasAttribute("tabindex")).toBe(false);

    document.body.append(wrapper);
    await Promise.resolve();
    expect(registrations).toHaveLength(2);
    expect(b.tabIndex).toBe(-1);
    press(a, "ArrowRight");
    expect(document.activeElement).toBe(b);
  });
});
