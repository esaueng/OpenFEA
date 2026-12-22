import { describe, expect, test } from "vitest";
import { createProjectTabs } from "./projectTabs";
import { fakeLocks } from "./testSupport";

describe("which tab has a project open", () => {
  test("is known to the other tabs until it is left", async () => {
    const locks = fakeLocks();
    const [first, second] = [createProjectTabs("first", locks), createProjectTabs("second", locks)];
    first.showOpen("bracket");
    first.showOpen("bracket");
    expect(await first.isOpenElsewhere("bracket")).toBe(false);
    expect(await second.isOpenElsewhere("bracket")).toBe(true);
    expect(await second.isOpenElsewhere("beam")).toBe(false);
    first.showOpen("beam");
    await Promise.resolve();
    expect(await second.isOpenElsewhere("bracket")).toBe(false);
    expect(await second.isOpenElsewhere("beam")).toBe(true);
    // Without an id, any project of another tab counts.
    expect([await first.isOpenElsewhere(), await second.isOpenElsewhere()]).toEqual([false, true]);
    first.showOpen(null);
    await Promise.resolve();
    expect(await second.isOpenElsewhere("beam")).toBe(false);
  });

  test("counts as open where the browser cannot tell", async () => {
    expect(await createProjectTabs("page", null).isOpenElsewhere("bracket")).toBe(true);
    const refusing = { ...fakeLocks(), query: () => Promise.reject(new Error("Not allowed in this frame.")) };
    expect(await createProjectTabs("page", refusing).isOpenElsewhere("bracket")).toBe(true);
  });
});
