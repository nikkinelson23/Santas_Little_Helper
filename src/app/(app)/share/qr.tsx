"use client";
/** QR code drawn locally (no third-party QR service ever sees the link). */
import qrcode from "qrcode-generator";
import { useMemo } from "react";

export function qrSvg(url: string, { dark = "#234638", light = "#FFFFFF", margin = 2 } = {}): string {
  const qr = qrcode(0, "M"); // auto version, medium error correction (survives a small logo or a crease)
  qr.addData(url, "Byte");
  qr.make();
  const n = qr.getModuleCount(), size = n + margin * 2;
  let path = "";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) path += `M${c + margin} ${r + margin}h1v1h-1z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="${light}"/><path d="${path}" fill="${dark}"/></svg>`;
}

export function QrCode({ url, label }: { url: string; label: string }) {
  const svg = useMemo(() => qrSvg(url), [url]);
  return <div role="img" aria-label={`QR code for ${label}`} style={{ width: "100%", aspectRatio: "1" }} dangerouslySetInnerHTML={{ __html: svg }} />;
}

/** PNG for texting or printing. */
export async function qrPng(url: string, px = 1024): Promise<Blob> {
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(qrSvg(url))}`;
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = px;
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, 0, 0, px, px);
  return new Promise((res) => canvas.toBlob((b) => res(b!), "image/png"));
}
