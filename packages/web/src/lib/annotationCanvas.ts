import type { DrawStroke } from "@cut/shared";

async function loadImage(url: string): Promise<HTMLImageElement | null> {
  try {
    const res = await fetch(url, { credentials: "same-origin" });
    if (!res.ok) return null;
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    try {
      return await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error("Image decode failed"));
        img.src = objUrl;
      });
    } finally {
      URL.revokeObjectURL(objUrl);
    }
  } catch {
    return null;
  }
}

export async function renderAnnotatedFramePng(options: {
  projectId: string;
  compositionPath: string;
  time: number;
  strokes: DrawStroke[];
  compWidth: number;
  compHeight: number;
}): Promise<string> {
  const { projectId, compositionPath, time, strokes, compWidth, compHeight } = options;
  const safeComp = compositionPath.replace(/^\/+/, "") || "index.html";
  const thumbUrl = `/api/projects/${encodeURIComponent(projectId)}/thumbnail/${safeComp}?t=${encodeURIComponent(time.toFixed(3))}&format=png&output=source`;

  const baseImage = await loadImage(thumbUrl);

  const width = Math.max(1, Math.round(baseImage?.naturalWidth || compWidth || 1280));
  const height = Math.max(1, Math.round(baseImage?.naturalHeight || compHeight || 720));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("2D canvas context unavailable");
  }

  if (baseImage) {
    ctx.drawImage(baseImage, 0, 0, width, height);
  } else {
    ctx.fillStyle = "#0a0a0a";
    ctx.fillRect(0, 0, width, height);
  }

  const sx = compWidth > 0 ? width / compWidth : 1;
  const sy = compHeight > 0 ? height / compHeight : 1;

  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  for (const stroke of strokes) {
    if (stroke.points.length === 0) continue;
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = Math.max(2, stroke.width * ((sx + sy) / 2));

    ctx.beginPath();
    const first = stroke.points[0]!;
    ctx.moveTo(first.x * sx, first.y * sy);
    if (stroke.points.length === 1) {
      ctx.lineTo(first.x * sx + 0.5, first.y * sy + 0.5);
    } else {
      for (let i = 1; i < stroke.points.length; i += 1) {
        const pt = stroke.points[i]!;
        ctx.lineTo(pt.x * sx, pt.y * sy);
      }
    }
    ctx.stroke();
  }

  return canvas.toDataURL("image/png");
}
