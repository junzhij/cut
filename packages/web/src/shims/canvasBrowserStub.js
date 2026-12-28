/**
 * Browser stub for the Node-only `canvas` package consumed by linkedom.
 */
class BrowserCanvasStub {
  constructor(width, height) {
    this.width = width;
    this.height = height;
  }
  getContext() {
    return null;
  }
  toDataURL() {
    return "";
  }
}

export function createCanvas(width, height) {
  return new BrowserCanvasStub(width, height);
}

export default { createCanvas };
