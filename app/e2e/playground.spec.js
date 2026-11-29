import { expect, test } from "@playwright/test";

test("the playground opens every example in a shareable tab", async ({ page }) => {
  await page.goto("/playground");
  await expect(page.getByRole("heading", { name: "Playground", exact: true })).toBeVisible();

  const tabs = page.getByRole("tablist", { name: "Playgrounds" });
  await expect(tabs.getByRole("tab")).toHaveCount(8);
  await expect(tabs.getByRole("tab", { name: "Composer" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("heading", { name: "Draft", exact: true })).toBeVisible();

  for (const [name, id, heading] of [
    ["Threads", "threads", "Soften grain in the highlights"],
    ["Thread stack", "thread-stack", "Stack settings"],
    ["Streaming code", "streaming-code", "Streaming code block"],
    ["Pasted text", "pasted-text", "Detection debug"],
    ["Toasts", "toasts", "Toasts"],
    ["Fill upload", "fill-upload", "Fill upload drag and drop"],
    ["Canvas controls", "canvas-controls", "Canvas controls"],
  ]) {
    const tab = tabs.getByRole("tab", { name, exact: true });
    await tab.click();
    await expect(page).toHaveURL(new RegExp(`/playground\\?tab=${id}$`));
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tabpanel")).toHaveCount(1);
    await expect(page.getByRole("tabpanel", { name }).getByRole("heading", { name: heading, exact: true })).toBeVisible();
  }

  await page.reload();
  await expect(tabs.getByRole("tab", { name: "Canvas controls" })).toHaveAttribute("aria-selected", "true");
  await page.goBack();
  await expect(page.getByRole("tabpanel", { name: "Fill upload" })).toBeVisible();
  await page.goForward();
  await expect(page.getByRole("tabpanel", { name: "Canvas controls" })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 740 });
  const canvasTab = tabs.getByRole("tab", { name: "Canvas controls" });
  await canvasTab.press("ArrowLeft");
  await expect(page.getByRole("tabpanel", { name: "Fill upload" })).toBeVisible();

  await page.goto("/?playground=agent-chat");
  await expect(page).toHaveURL(/\/playground$/);
  await expect(page.getByRole("tabpanel", { name: "Composer" })).toBeVisible();
});

test("the thread stack limits visible layers while paging through every thread", async ({ page }) => {
  await page.goto("/playground?tab=thread-stack");
  const stack = page.locator("#agent-chat-thread-stack");
  const cards = stack.locator(":scope > fig-ai-thread");
  const visibleCards = stack.locator(":scope > fig-ai-thread:visible");
  const frontTitle = stack.locator(":scope > fig-ai-thread:not([data-behind]) > fig-header > h3");
  const next = stack.getByRole("button", { name: "Next thread" });
  const previous = stack.getByRole("button", { name: "Previous thread" });
  const settings = page.getByRole("complementary", { name: "Stack settings" });
  const maxVisible = settings.getByRole("slider", { name: "Max visible" });
  const scale = settings.getByRole("slider", { name: "Scale step" });
  const fade = settings.getByRole("slider", { name: "Fade step" });
  const collapse = settings.getByRole("switch", { name: "Collapsed content" });

  await expect(cards).toHaveCount(6);
  const titles = await cards.locator(":scope > fig-header > h3").allTextContents();
  await expect(settings).toBeVisible();
  await expect(visibleCards).toHaveCount(4);
  await expect(stack).toHaveAttribute("scale-step", "0.03");
  await expect(stack).toHaveAttribute("fade-step", "0.1");
  await maxVisible.press("Home");
  await maxVisible.press("ArrowRight");
  await maxVisible.press("ArrowRight");
  await scale.press("ArrowRight");
  await scale.press("ArrowRight");
  await fade.press("Shift+ArrowRight");

  await expect(visibleCards).toHaveCount(3);
  expect(await visibleCards.evaluateAll((nodes) => nodes.map((node) => {
    const style = getComputedStyle(node);
    const scale = style.transform === "none" ? 1 : new DOMMatrix(style.transform).a;
    return [scale, Number(style.opacity)];
  }))).toEqual([[1, 1], [0.95, 0.8], [0.9025, 0.6]]);

  const front = stack.locator(":scope > fig-ai-thread:not([data-behind])");
  const frontHeader = front.locator(":scope > fig-header");
  const frontContent = front.locator(":scope > fig-content");
  await expect(collapse).toBeChecked();
  await expect(frontContent).toBeHidden();
  await expect(frontHeader).toHaveAttribute("borderless");
  await expect(frontHeader).toHaveCSS("box-shadow", "none");
  expect((await front.boundingBox()).height).toBe((await frontHeader.boundingBox()).height);
  await collapse.press("Space");
  await expect(collapse).not.toBeChecked();
  await expect(frontContent).toBeVisible();
  await expect(frontHeader).not.toHaveAttribute("borderless");

  await settings.getByRole("switch", { name: "Animated" }).click();
  await maxVisible.press("Home");
  await expect(visibleCards).toHaveCount(1);
  for (const title of [...titles.slice(1), titles[0]]) {
    await next.press("Enter");
    await expect(frontTitle).toHaveText(title);
    await expect(visibleCards).toHaveCount(1);
    await expect(next).toBeFocused();
  }
  await previous.click();
  await expect(frontTitle).toHaveText(titles.at(-1));

  await page.getByRole("tab", { name: "Threads", exact: true }).click();
  const threads = page.getByRole("tabpanel", { name: "Threads", exact: true });
  await expect(threads.getByRole("article")).toHaveCount(6);
  await expect(threads.getByRole("button", { name: "Next thread" })).toHaveCount(0);
  await expect(settings).toHaveCount(0);
});

test("each rear card shrinks and exposes less space at a higher scale step", async ({ page }) => {
  await page.goto("/playground?tab=thread-stack");
  const stack = page.locator("#agent-chat-thread-stack");
  const scale = page.getByRole("slider", { name: "Scale step" });
  const measure = () => stack.evaluate((element) => {
    const cards = [...element.querySelectorAll(":scope > fig-ai-thread")];
    const boxes = cards.map((card) => card.getBoundingClientRect());
    const peeks = [...element.shadowRoot.querySelectorAll("[part=peek]")];
    return boxes.map((box, depth) => ({
      width: box.width,
      gap: depth === 0 ? 0 : boxes[depth - 1].top - box.top,
      target: depth === 0 ? 0 : peeks[depth - 1].getBoundingClientRect().height,
    }));
  });

  await page.getByRole("slider", { name: "Max visible" }).press("End");
  await scale.press("Home");
  await expect(stack).toHaveAttribute("scale-step", "0");
  const unscaled = await measure();
  await scale.press("Shift+ArrowRight");
  await scale.press("Shift+ArrowRight");
  await scale.press("ArrowRight");
  await expect(stack).toHaveAttribute("scale-step", "0.21");
  const scaled = await measure();

  expect(scaled).toHaveLength(6);
  expect(scaled[0].width).toBe(unscaled[0].width);
  for (let depth = 1; depth < scaled.length; depth++) {
    const { width, gap, target } = scaled[depth];
    expect(width / scaled[depth - 1].width).toBeCloseTo(0.79, 3);
    expect(gap).toBeGreaterThan(0);
    expect(gap).toBeLessThan(unscaled[depth].gap);
    expect(Math.abs(target - gap)).toBeLessThan(0.05);
  }
});

test("the object stack accepts mixed element types and can be controlled from outside", async ({ page }) => {
  await page.goto("/playground?tab=thread-stack");
  await expect(page.getByRole("tabpanel", { name: "Thread stack" })).toBeVisible();
  await page.evaluate(async () => {
    await customElements.whenDefined("fig-object-stack");
    const stack = document.createElement("fig-object-stack");
    stack.id = "mixed-object-stack";
    stack.setAttribute("max-visible", "2");
    stack.innerHTML = `
      <article aria-label="Card">Card <strong>content</strong></article>
      <dialog open aria-label="Dialog">Dialog content</dialog>
      <p aria-label="Message">Message content</p>
    `;

    const next = document.createElement("button");
    next.textContent = "Next object";
    next.addEventListener("click", () => stack.next());
    document.querySelector("main").append(next, stack);
  });

  const stack = page.locator("#mixed-object-stack");
  const cards = stack.locator(":scope > [data-stack-item]");
  const front = stack.locator(":scope > [data-stack-item]:not([data-behind])");
  await expect(cards).toHaveCount(3);
  await expect(front).toHaveText("Card content");
  await expect(stack.locator("strong")).not.toHaveAttribute("data-stack-item");

  await stack.getByRole("button", { name: "Bring Dialog to front" }).click();
  await expect(front).toHaveText("Dialog content");
  await expect(front).not.toHaveAttribute("inert");

  await page.getByRole("button", { name: "Next object" }).click();
  await expect(front).toHaveText("Message content");
  await page.getByRole("button", { name: "Next object" }).click();
  await expect(front).toHaveText("Card content");
  expect(await stack.evaluate((element) => element.previous().localName)).toBe("p");
  await expect(front).toHaveText("Message content");
  expect(await stack.evaluate((element) => ({
    selected: element.select(1)?.localName,
    index: element.selectedIndex,
    active: element.activeItem?.localName,
  }))).toEqual({ selected: "dialog", index: 1, active: "dialog" });
});

test("animated selection handles a hidden incoming card, reversal, and reduced motion", async ({ page }) => {
  await page.goto("/playground?tab=thread-stack");
  await page.getByRole("slider", { name: "Max visible" }).press("Home");
  const stack = page.locator("#agent-chat-thread-stack");
  const animated = page.getByRole("switch", { name: "Animated" });
  await expect(stack).toHaveAttribute("max-visible", "1");
  await expect(animated).toBeChecked();
  await animated.click();
  await expect(animated).not.toBeChecked();
  expect(await stack.evaluate((element) => {
    element.next();
    return element.getAnimations({ subtree: true }).filter((animation) => animation.effect?.target?.matches("fig-ai-thread")).length;
  })).toBe(0);

  await animated.press("Space");
  await expect(stack).toHaveAttribute("animated");
  const motion = await stack.evaluate((element) => {
    const outgoing = element.activeItem;
    const incoming = element.next();
    const entering = incoming.getAnimations()[0];
    const exiting = outgoing.getAnimations()[0];
    for (const animation of [entering, exiting]) {
      animation.pause();
      animation.currentTime = 85;
    }
    const exitTransform = getComputedStyle(outgoing).transform;
    const enterTransform = getComputedStyle(incoming).transform;
    const exitingWasVisible = getComputedStyle(outgoing).display !== "none";
    const reversed = element.previous();
    return {
      exitY: new DOMMatrix(exitTransform).f,
      enterY: new DOMMatrix(enterTransform).f,
      exitingWasVisible,
      reversedFromCurrentPose: reversed === outgoing &&
        reversed.getAnimations()[0].effect.getKeyframes()[0].transform === exitTransform,
    };
  });
  expect(motion.exitY).toBeGreaterThan(0);
  expect(motion.enterY).toBeLessThan(0);
  expect(motion.exitingWasVisible).toBe(true);
  expect(motion.reversedFromCurrentPose).toBe(true);

  await animated.click();
  await expect(stack).not.toHaveAttribute("animated");
  await expect(stack.locator(":scope > [data-stack-exiting]")).toHaveCount(0);
  await expect(stack.locator(":scope > fig-ai-thread:visible")).toHaveCount(1);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await animated.click();
  expect(await stack.evaluate((element) => {
    const item = element.next();
    return item.getAnimations()[0].effect.getKeyframes().map(({ opacity, transform }) => [opacity, transform ?? null]);
  })).toEqual([["0", null], ["1", null]]);
});
