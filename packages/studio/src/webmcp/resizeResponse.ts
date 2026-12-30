import { isHtmlElement } from "@cut/core/runtime/dom-realm";
import { findSelectionElement } from "../components/editor/previewSelection";
import { previewGestureStart } from "../player/lib/previewElements";
import { handleLookup } from "./handles";

/**
 * How far an element's centre moves when it is resized to `next`, in composition px.
 *
 * Whether a resize keeps the left edge, the right edge or the centre depends on the element's
 * insets, margins and parent layout. The frame's runtime measures that for a drag, so a preview of
 * `studio_transform` can ask it instead of guessing. Null when the frame cannot answer.
 */
export async function readResizeCenterShift(
  iframe: HTMLIFrameElement | null,
  handle: string,
  next: { width: number; height: number },
): Promise<{ x: number; y: number } | null> {
  const lookup = iframe && handleLookup(handle);
  if (!lookup) return null;
  const found = await findSelectionElement(iframe, lookup.target, lookup.path);
  if (!found || isHtmlElement(found)) return null;
  const start = (await previewGestureStart(iframe, [found.handle]))?.elements[0];
  if (!start?.grow) return null;
  const { a, b, c, d } = start.grow;
  const dw = next.width - start.layout.width;
  const dh = next.height - start.layout.height;
  return { x: a * dw + c * dh, y: b * dw + d * dh };
}
