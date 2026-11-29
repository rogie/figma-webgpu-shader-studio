import { figDefineCustomElement } from "@rogieking/figui3/extended-runtime.js";

const HTMLElement = globalThis.HTMLElement ?? class {};
const STACK_MOTION_DURATION = 250;
const STACK_MOTION_EASING = "cubic-bezier(0.23, 1, 0.32, 1)";
const FULL_CARD_CLIP = "inset(-1rem)";

function readStep(value, fallback) {
  const step = Number(value);
  return value?.trim() && step >= 0 && step <= 1 ? step : fallback;
}

function peekLength(near, far) {
  return `calc(${near} * var(--stack-peek-near) + ${far} * var(--stack-peek-far))`;
}

function stackLayers(count, scaleStep) {
  const ratio = Math.max(0.01, 1 - scaleStep);
  const layers = [{ scale: 1, offset: "0px", peek: "0px" }];
  let nearOffset = 0;
  let farOffset = 0;

  for (let depth = 1; depth < count; depth++) {
    const scale = ratio ** depth;
    const far = (depth - 1) / Math.max(1, count - 2);
    const near = 1 - far;
    // Add only the rendered peek to the distance from the front card.
    nearOffset += near * scale;
    farOffset += far * scale;
    layers.push({ scale, offset: peekLength(nearOffset, farOffset), peek: peekLength(near, far) });
  }
  return layers;
}

function setLayerGeometry(element, layer) {
  element.style.setProperty("--stack-scale", layer?.scale ?? "");
  element.style.setProperty("--stack-offset", layer?.offset ?? "");
  element.style.setProperty("--stack-unscaled-peek", layer?.peek ?? "");
}

function readVisiblePoses(items) {
  const poses = new Map();
  for (const item of items) {
    const style = item.ownerDocument.defaultView.getComputedStyle(item);
    if (style.display === "none") continue;
    poses.set(item, {
      transform: style.transform,
      opacity: style.opacity,
      clipPath: style.clipPath === "none" ? FULL_CARD_CLIP : style.clipPath,
    });
  }
  return poses;
}

/**
 * Stacks direct element children, starting with the first in front.
 * @attr {"stack"|"grid"} layout - Stack by default, or show every item in a grid.
 * @attr {number} scale-step - Fraction of the previous layer's scale to subtract (0–1, default 0.03, at least 1% retained per layer).
 * @attr {number} fade-step - Opacity reduction per layer (0–1, default 0.10, minimum opacity 0.35).
 * @attr {number} max-visible - Positive whole number of visible items, including the front. Defaults to all.
 * @attr {boolean} animated - Animate selection changes. Omit it or use "false" for instant selection.
 * @fires change - Selection changed. Detail contains the selected index and item.
 */
class FigObjectStack extends HTMLElement {
  #slot;
  #items = [];
  #activeItem = null;
  #peekButtons = new Map();
  #inertItems = new Set();
  #animations = new Map();
  #motionPreference;
  #handleSlotChange = () => this.#sync();
  #handleMotionPreference = () => this.#stopAnimations();

  static get observedAttributes() {
    return ["layout", "scale-step", "fade-step", "max-visible", "animated"];
  }

  constructor() {
    super();
    const root = this.attachShadow({ mode: "open" });
    this.#slot = this.ownerDocument.createElement("slot");
    root.append(this.#slot);
  }

  get layout() {
    return this.getAttribute("layout") === "grid" ? "grid" : "stack";
  }

  set layout(value) {
    this.setAttribute("layout", value === "grid" ? "grid" : "stack");
  }

  get animated() {
    return this.hasAttribute("animated") && this.getAttribute("animated") !== "false";
  }

  set animated(value) {
    this.toggleAttribute("animated", Boolean(value) && value !== "false");
  }

  get activeItem() {
    return this.#activeItem;
  }

  get selectedIndex() {
    return this.#items.indexOf(this.#activeItem);
  }

  /** Show the next item in DOM order, wrapping to the first. */
  next() {
    return this.#move(1);
  }

  /** Show the previous item in DOM order, wrapping to the last. */
  previous() {
    return this.#move(-1);
  }

  /** Show the item at a zero-based index and return that element, or null. */
  select(index) {
    this.#sync();
    return Number.isInteger(index) ? this.#selectItem(this.#items[index]) : null;
  }

  connectedCallback() {
    this.#motionPreference = this.ownerDocument.defaultView?.matchMedia("(prefers-reduced-motion: reduce)");
    this.#motionPreference?.addEventListener("change", this.#handleMotionPreference);
    this.#slot.addEventListener("slotchange", this.#handleSlotChange);
    this.#sync();
  }

  disconnectedCallback() {
    this.#motionPreference?.removeEventListener("change", this.#handleMotionPreference);
    this.#stopAnimations();
    this.#slot.removeEventListener("slotchange", this.#handleSlotChange);
    this.#clearStack();
    this.#items = [];
  }

  attributeChangedCallback(name, oldValue, newValue) {
    if (oldValue === newValue || !this.isConnected) return;
    this.#stopAnimations();
    if (name !== "animated") this.#sync();
  }

  #move(offset) {
    this.#sync();
    const count = this.#items.length;
    return count ? this.#selectItem(this.#items[(this.selectedIndex + offset + count) % count]) : null;
  }

  #sync() {
    const items = this.#slot.assignedElements().filter((item) =>
      !item.matches("template, script, style, link")
    );
    for (const item of this.#items) {
      if (!items.includes(item)) this.#resetItem(item);
    }
    this.#items = items;
    if (!items.includes(this.#activeItem)) this.#activeItem = items[0] ?? null;

    if (!this.isConnected || this.layout === "grid" || !items.length) {
      this.#clearStack();
      return;
    }

    const limit = Number(this.getAttribute("max-visible"));
    const visibleCount = Number.isInteger(limit) && limit > 0 ? Math.min(limit, items.length) : items.length;
    const frontIndex = this.selectedIndex;
    const layers = stackLayers(visibleCount, readStep(this.getAttribute("scale-step"), 0.03));
    this.style.setProperty("--stack-count", visibleCount);
    this.style.setProperty("--stack-offset", layers.at(-1).offset);
    this.style.setProperty("--stack-fade-step", readStep(this.getAttribute("fade-step"), 0.10));

    items.forEach((item, index) => {
      const depth = (index - frontIndex + items.length) % items.length;
      const hidden = depth >= visibleCount;
      item.style.setProperty("--stack-depth", depth);
      setLayerGeometry(item, layers[depth]);
      item.setAttribute("data-stack-item", "");
      item.toggleAttribute("data-behind", depth > 0);
      item.toggleAttribute("data-stack-hidden", hidden);
      this.#setInert(item, depth > 0);
      if (depth > 0 && !hidden) this.#syncPeekButton(item, index, depth, layers[depth]);
      else this.#removePeekButton(item);
    });
  }

  #clearStack() {
    this.style.removeProperty("--stack-count");
    this.style.removeProperty("--stack-offset");
    this.style.removeProperty("--stack-fade-step");
    for (const item of this.#items) this.#resetItem(item);
  }

  #resetItem(item) {
    this.#stopAnimation(item);
    item.style.removeProperty("--stack-depth");
    setLayerGeometry(item);
    item.removeAttribute("data-stack-item");
    item.removeAttribute("data-behind");
    item.removeAttribute("data-stack-hidden");
    this.#setInert(item, false);
    this.#removePeekButton(item);
  }

  #setInert(item, inert) {
    if (inert && !item.hasAttribute("inert")) {
      item.setAttribute("inert", "");
      this.#inertItems.add(item);
    } else if (!inert && this.#inertItems.delete(item)) {
      item.removeAttribute("inert");
    }
  }

  #syncPeekButton(item, index, depth, layer) {
    let button = this.#peekButtons.get(item);
    if (!button) {
      button = this.ownerDocument.createElement("button");
      button.type = "button";
      button.setAttribute("part", "peek");
      button.addEventListener("click", () => this.#selectItem(item, true));
      this.#peekButtons.set(item, button);
      this.shadowRoot.append(button);
    }
    const root = item.getRootNode();
    const labelledBy = (item.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean)
      .map((id) => root.getElementById(id)?.textContent.trim()).filter(Boolean).join(" ");
    const label = item.getAttribute("aria-label") || labelledBy || `item ${index + 1}`;
    button.setAttribute("aria-label", `Bring ${label} to front`);
    button.style.setProperty("--stack-depth", depth);
    setLayerGeometry(button, layer);
  }

  #removePeekButton(item) {
    this.#peekButtons.get(item)?.remove();
    this.#peekButtons.delete(item);
  }

  #playAnimation(item, keyframes, { duration = STACK_MOTION_DURATION, easing = STACK_MOTION_EASING } = {}) {
    const animation = item.animate(keyframes, { duration, easing, fill: "both" });
    this.#animations.set(item, animation);
    animation.onfinish = animation.oncancel = () => this.#stopAnimation(item);
  }

  #stopAnimation(item) {
    const animation = this.#animations.get(item);
    if (!animation) return;
    animation.onfinish = animation.oncancel = null;
    animation.cancel();
    this.#animations.delete(item);
    item.removeAttribute("data-stack-exiting");
  }

  #stopAnimations() {
    for (const item of this.#animations.keys()) this.#stopAnimation(item);
  }

  #animateSelection(before, outgoing) {
    const incoming = this.#activeItem;
    const after = readVisiblePoses(this.#items);
    const frontZ = Number(this.ownerDocument.defaultView.getComputedStyle(incoming).zIndex);
    for (const [item, target] of after) {
      if (item === outgoing) continue;
      const start = before.get(item) ?? (item === incoming
        ? { transform: "translateY(calc(-1 * var(--spacer-4))) scale(0.96)", opacity: 0, clipPath: "inset(-1rem -1rem 85% -1rem)" }
        : { ...target, opacity: 0 });
      if (start.transform !== target.transform || start.opacity !== target.opacity || start.clipPath !== target.clipPath) {
        this.#playAnimation(item, [start, target]);
      }
    }

    for (const [item, start] of before) {
      const target = after.get(item);
      if (item === outgoing) {
        // Drop the old front card, then bring it back quietly if its new edge is visible.
        item.setAttribute("data-stack-exiting", "");
        const zIndex = frontZ + 2;
        const frames = [
          { ...start, zIndex, offset: 0, easing: STACK_MOTION_EASING },
          { transform: "translateY(var(--spacer-4)) scale(0.97)", clipPath: start.clipPath, opacity: 0, zIndex, offset: 0.72 },
        ];
        if (target) {
          const rearZ = Number(this.ownerDocument.defaultView.getComputedStyle(item).zIndex);
          frames.push(
            { ...target, opacity: 0, zIndex: rearZ, offset: 0.73, easing: STACK_MOTION_EASING },
            { ...target, zIndex: rearZ, offset: 1 },
          );
        } else {
          frames[1].offset = 1;
        }
        this.#playAnimation(item, frames, { easing: "linear" });
      } else if (!target) {
        item.setAttribute("data-stack-exiting", "");
        this.#playAnimation(item, [start, { ...start, opacity: 0 }]);
      }
    }
  }

  #selectItem(item, focusItem = false) {
    if (!item || item === this.#activeItem) return item ?? null;
    const outgoing = this.#activeItem;
    const animate = this.animated && this.isConnected && this.layout === "stack" && typeof item.animate === "function";
    const reducedMotion = this.#motionPreference?.matches;
    const before = animate && !reducedMotion ? readVisiblePoses(this.#items) : null;
    this.#stopAnimations();
    this.#activeItem = item;
    this.#sync();

    if (before) this.#animateSelection(before, outgoing);
    else if (animate) {
      const { opacity } = this.ownerDocument.defaultView.getComputedStyle(item);
      this.#playAnimation(item, [{ opacity: 0 }, { opacity }], { duration: 125 });
    }

    if (focusItem) {
      if (!item.hasAttribute("tabindex")) {
        item.setAttribute("tabindex", "-1");
        item.addEventListener("blur", () => item.removeAttribute("tabindex"), { once: true });
      }
      item.focus({ preventScroll: true });
    }

    this.dispatchEvent(new CustomEvent("change", {
      bubbles: true,
      composed: true,
      detail: { index: this.selectedIndex, item },
    }));
    return item;
  }
}

figDefineCustomElement("fig-object-stack", FigObjectStack);
