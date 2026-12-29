import { useEffect, type RefObject } from "react";
import { useStudioLocale } from "./studioLocale";
import { translateStudioText } from "./studioZhDictionary";

const TRANSLATABLE_ATTRS = ["aria-label", "title", "placeholder", "label"] as const;
type TranslatableAttr = (typeof TRANSLATABLE_ATTRS)[number];

const SKIP_CLOSEST_SELECTOR =
  "code, pre, kbd, script, style, svg *, .cm-editor, .xterm, [contenteditable]:not([contenteditable='false']), [data-no-studio-translate='true'], [data-cut-web-ui='true']";

const origTextMap = new WeakMap<Text, string>();
const appliedTextMap = new WeakMap<Text, string>();
const trackedTextNodes = new Set<Text>();

const origAttrMap = new WeakMap<Element, Partial<Record<TranslatableAttr, string>>>();
const appliedAttrMap = new WeakMap<Element, Partial<Record<TranslatableAttr, string>>>();
const trackedElements = new Set<Element>();

function pruneDisconnectedTracked(): void {
  for (const node of trackedTextNodes) {
    if (!node.isConnected) {
      trackedTextNodes.delete(node);
    }
  }
  for (const el of trackedElements) {
    if (!el.isConnected) {
      trackedElements.delete(el);
    }
  }
}

function shouldSkipElement(el: Element | null): boolean {
  if (!el) return true;
  if (el.tagName === "SCRIPT" || el.tagName === "STYLE") return true;
  return Boolean(el.closest(SKIP_CLOSEST_SELECTOR));
}

function shouldSkipTextNode(node: Text): boolean {
  const parent = node.parentElement;
  if (!parent) return true;
  if (
    parent.tagName === "INPUT" ||
    parent.tagName === "TEXTAREA" ||
    parent.tagName === "SVG" ||
    Boolean(parent.closest("svg")) ||
    (parent.tagName === "OPTION" && parent.closest("[data-no-studio-translate='true']"))
  ) {
    return true;
  }
  return Boolean(parent.closest(SKIP_CLOSEST_SELECTOR));
}

function translateContextualText(raw: string, el: Element | null): string {
  if (el) {
    const trimmed = raw.trim();
    if (trimmed === "Weight" && el.classList.contains("hf-fx-ruler-name")) {
      return raw.replace(trimmed, "厚重度");
    }
    if (el.classList.contains("hf-fx-term-cap")) {
      if (trimmed === "In") return raw.replace(trimmed, "输入");
      if (trimmed === "Out") return raw.replace(trimmed, "输出");
    }
    if (el.classList.contains("hf-fx-eq-name")) {
      if (trimmed === "Bass") return raw.replace(trimmed, "低音");
      if (trimmed === "Warmth") return raw.replace(trimmed, "温暖度");
    }
    if (el.classList.contains("hf-fx-add-group-label")) {
      if (trimmed === "Tone") return raw.replace(trimmed, "音色");
      if (trimmed === "Time") return raw.replace(trimmed, "时间与空间");
    }
    if (trimmed === "Tone" && Boolean(el.closest(".hf-fx-eq-module"))) {
      return raw.replace(trimmed, "音色均衡");
    }
    if (Boolean(el.closest(".hf-fx-section, .hf-fx-add-menu, [data-fx-node]"))) {
      if (trimmed === "Warmth") return raw.replace(trimmed, "模拟暖声");
      if (trimmed === "Saturation") return raw.replace(trimmed, "饱和染色");
    }
    if (Boolean(el.closest('[data-flat-effects-section="true"]'))) {
      if (trimmed === "Radius") return raw.replace(trimmed, "半径");
      if (trimmed === "Blocks" && Boolean(el.closest('[data-flat-effect-editor="ascii"], select'))) {
        return raw.replace(trimmed, "方块");
      }
    }
    if (trimmed === "Master" && el.getAttribute("data-color-curve-tab") === "master") {
      return raw.replace(trimmed, "主通道");
    }
    if (trimmed === "Editing" && Boolean(el.closest('[data-flat-panel-body="true"]'))) {
      return raw.replace(trimmed, "编辑中");
    }
    if (
      trimmed === "inset" &&
      el.tagName === "OPTION" &&
      Boolean(el.parentElement?.querySelector('option[value="groove"], option[value="ridge"]'))
    ) {
      return raw.replace(trimmed, "内凹");
    }
  }
  return translateStudioText(raw);
}

function applyToTextNode(node: Text): void {
  if (shouldSkipTextNode(node)) return;
  const current = node.nodeValue ?? "";
  if (!current.trim()) return;

  // If we already wrote this exact translated string, nothing changed.
  if (appliedTextMap.get(node) === current) return;

  // Otherwise, React or initial mount provided fresh English text.
  const translated = translateContextualText(current, node.parentElement);
  if (translated !== current) {
    origTextMap.set(node, current);
    appliedTextMap.set(node, translated);
    trackedTextNodes.add(node);
    node.nodeValue = translated;
  }
}

function applyToElementAttrs(el: Element): void {
  if (shouldSkipElement(el)) return;
  for (const attr of TRANSLATABLE_ATTRS) {
    if (attr === "label" && el.tagName !== "OPTGROUP") continue;
    const val = el.getAttribute(attr);
    if (!val || !val.trim()) continue;
    const applied = appliedAttrMap.get(el);
    if (applied?.[attr] === val) continue;

    const translated = translateContextualText(val, el);
    if (translated !== val) {
      const orig = origAttrMap.get(el) ?? {};
      orig[attr] = val;
      origAttrMap.set(el, orig);

      const nextApplied = applied ?? {};
      nextApplied[attr] = translated;
      appliedAttrMap.set(el, nextApplied);
      trackedElements.add(el);

      el.setAttribute(attr, translated);
    }
  }
}

function translateSubtree(root: Node): void {
  if (root.nodeType === Node.TEXT_NODE) {
    applyToTextNode(root as Text);
    return;
  }
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  const el = root as Element;
  if (el.closest(SKIP_CLOSEST_SELECTOR)) return;

  applyToElementAttrs(el);

  const walker = document.createTreeWalker(
    el,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
  );
  let cur: Node | null = walker.nextNode();
  while (cur) {
    if (cur.nodeType === Node.TEXT_NODE) {
      applyToTextNode(cur as Text);
    } else if (cur.nodeType === Node.ELEMENT_NODE) {
      applyToElementAttrs(cur as Element);
    }
    cur = walker.nextNode();
  }
}

function restoreAllTracked(): void {
  for (const node of trackedTextNodes) {
    if (!node.isConnected) {
      trackedTextNodes.delete(node);
      continue;
    }
    const orig = origTextMap.get(node);
    const applied = appliedTextMap.get(node);
    if (orig !== undefined && node.nodeValue === applied) {
      node.nodeValue = orig;
    }
    appliedTextMap.delete(node);
  }
  trackedTextNodes.clear();

  for (const el of trackedElements) {
    if (!el.isConnected) {
      trackedElements.delete(el);
      continue;
    }
    const orig = origAttrMap.get(el);
    const applied = appliedAttrMap.get(el);
    if (orig && applied) {
      for (const attr of TRANSLATABLE_ATTRS) {
        if (orig[attr] !== undefined && el.getAttribute(attr) === applied[attr]) {
          el.setAttribute(attr, orig[attr]!);
        }
      }
    }
    appliedAttrMap.delete(el);
  }
  trackedElements.clear();
}

function isStudioPortalNode(node: Node): node is Element {
  if (node.nodeType !== Node.ELEMENT_NODE) return false;
  const el = node as Element;
  if (el.id === "root") return false;
  if (el.hasAttribute("data-cut-web-ui") || el.closest("[data-cut-web-ui='true']")) return false;
  if (el.tagName === "SCRIPT" || el.tagName === "STYLE" || el.tagName === "LINK") return false;
  return true;
}

/**
 * Lossless scoped Chinese UI bridge for internalized @cut/studio components and portals.
 * Active only when StudioLocale === "zh-CN"; restores exact original English text when toggled back to "en".
 */
export function StudioLocaleBridge({ rootRef }: { rootRef: RefObject<HTMLDivElement | null> }) {
  const locale = useStudioLocale();

  useEffect(() => {
    if (locale !== "zh-CN") {
      restoreAllTracked();
      return;
    }

    const rootEl = rootRef.current;
    if (!rootEl) return;

    const pendingRoots = new Set<Node>();
    const portalObservers = new Map<Element, MutationObserver>();
    let rafId: number | null = null;
    let isFlushing = false;
    let flushCount = 0;

    const flush = () => {
      rafId = null;
      isFlushing = true;
      try {
        for (const node of pendingRoots) {
          if (node.isConnected) {
            translateSubtree(node);
          }
        }
        pendingRoots.clear();
        flushCount += 1;
        if (flushCount % 25 === 0 || trackedTextNodes.size > 1500 || trackedElements.size > 1500) {
          pruneDisconnectedTracked();
        }
      } finally {
        isFlushing = false;
      }
    };

    const schedule = (node: Node) => {
      pendingRoots.add(node);
      if (rafId === null) {
        rafId = window.requestAnimationFrame(flush);
      }
    };

    const handleScopedMutations = (mutations: MutationRecord[]) => {
      if (isFlushing) return;
      for (const m of mutations) {
        if (m.type === "characterData" || m.type === "attributes") {
          schedule(m.target);
        } else if (m.type === "childList") {
          for (const added of m.addedNodes) {
            schedule(added);
          }
        }
      }
    };

    const observeOptions: MutationObserverInit = {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: [...TRANSLATABLE_ATTRS],
    };

    const handlePortalMutations = (mutations: MutationRecord[]) => {
      if (isFlushing) return;
      isFlushing = true;
      try {
        for (const m of mutations) {
          if (m.type === "characterData" || m.type === "attributes") {
            translateSubtree(m.target);
          } else if (m.type === "childList") {
            for (const added of m.addedNodes) {
              if (added.isConnected) translateSubtree(added);
            }
          }
        }
      } finally {
        isFlushing = false;
      }
    };

    const attachPortalObserver = (portal: Element) => {
      if (portalObservers.has(portal)) return;
      const obs = new MutationObserver(handlePortalMutations);
      obs.observe(portal, observeOptions);
      portalObservers.set(portal, obs);
    };

    const detachPortalObserver = (portal: Element) => {
      const obs = portalObservers.get(portal);
      if (obs) {
        obs.disconnect();
        portalObservers.delete(portal);
      }
    };

    // Immediate initial pass for Studio subtree and any existing Studio portals on document.body
    isFlushing = true;
    try {
      translateSubtree(rootEl);
      for (const child of Array.from(document.body.children)) {
        if (isStudioPortalNode(child)) {
          translateSubtree(child);
          attachPortalObserver(child);
        }
      }
    } finally {
      isFlushing = false;
    }

    const studioObserver = new MutationObserver(handleScopedMutations);
    studioObserver.observe(rootEl, observeOptions);

    // Watch ONLY direct children of document.body so #root chat streaming / xterm / CodeMirror
    // mutations never wake up this observer.
    const bodyChildObserver = new MutationObserver((mutations) => {
      if (isFlushing) return;
      for (const m of mutations) {
        for (const removed of m.removedNodes) {
          if (removed.nodeType === Node.ELEMENT_NODE) {
            detachPortalObserver(removed as Element);
          }
        }
        for (const added of m.addedNodes) {
          if (isStudioPortalNode(added)) {
            isFlushing = true;
            try {
              translateSubtree(added);
            } finally {
              isFlushing = false;
            }
            attachPortalObserver(added);
          }
        }
      }
    });

    bodyChildObserver.observe(document.body, {
      childList: true,
      subtree: false,
    });

    return () => {
      studioObserver.disconnect();
      bodyChildObserver.disconnect();
      for (const obs of portalObservers.values()) {
        obs.disconnect();
      }
      portalObservers.clear();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      pendingRoots.clear();
      pruneDisconnectedTracked();
    };
  }, [locale, rootRef]);

  return null;
}
