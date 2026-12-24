import { readFileSync } from "node:fs";
import { constants, runInNewContext } from "node:vm";
import { describe, expect, test, vi } from "vitest";

const source = readFileSync(new URL("../../public/startup-recovery.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../../index.html", import.meta.url), "utf8");

class FakeElement {
  children: FakeElement[] = [];
  style = {};
  textContent = "";
  type = "";
  constructor(readonly tag: string) {}
  get childElementCount() { return this.children.length; }
  get text(): string { return [this.textContent, ...this.children.map((child) => child.text)].join(" "); }
  setAttribute() {}
  addEventListener() {}
  append(...children: FakeElement[]) { this.children.push(...children); }
}
class FakeScript extends FakeElement {
  constructor(public type: string, public src: string) { super("script"); }
}

/** Runs the script; an `import()` in it resolves or rejects through Node's own loader. */
function start() {
  let onError!: (event: { target: unknown }) => void;
  const root = new FakeElement("div");
  const console = { warn: vi.fn(), error: vi.fn() };
  const context = {
    HTMLScriptElement: FakeScript,
    console,
    document: { getElementById: () => root, createElement: (tag: string) => new FakeElement(tag) },
    window: { addEventListener: (type: string, listener: typeof onError, capture: boolean) => {
      // Load errors of an element do not bubble; only a capturing listener sees them.
      expect([type, capture]).toEqual(["error", true]);
      onError = listener;
    } }
  };
  runInNewContext(source, context, { importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER });
  return { console, context, fail: (target: unknown) => onError({ target }), root };
}

describe("startup recovery", () => {
  test("runs before the entry script", () => {
    const recovery = html.indexOf('<script src="/startup-recovery.js"></script>');
    expect(recovery).toBeGreaterThan(-1);
    expect(recovery).toBeLessThan(html.indexOf('<script type="module"'));
  });

  test("loads a failed entry a second time, once", async () => {
    const { console, fail, root } = start();
    fail(new FakeScript("module", "data:text/javascript,export default 1"));
    fail(new FakeScript("module", "data:text/javascript,export default 1"));
    await new Promise((done) => setTimeout(done, 50));

    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(console.error).not.toHaveBeenCalled();
    expect(root.childElementCount).toBe(0);
  });

  test("offers a reload when the second load fails too", async () => {
    const { console, fail, root } = start();
    fail(new FakeScript("module", "data:text/javascript,throw new Error('gone')"));
    await vi.waitFor(() => expect(root.childElementCount).toBe(1));

    expect(console.error).toHaveBeenCalledTimes(1);
    expect(root.text).toContain("OpenFEA could not start.");
    expect(root.text).toContain("Reload OpenFEA");
  });

  test("leaves an entry that threw, and other scripts and images, alone", () => {
    const { console, context, fail, root } = start();
    fail(context.window);
    fail(new FakeElement("img"));
    fail(new FakeScript("", "https://example.test/classic.js"));

    expect(console.warn).not.toHaveBeenCalled();
    expect(root.childElementCount).toBe(0);
  });
});
