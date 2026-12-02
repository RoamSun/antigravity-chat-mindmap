import type { MindMapDocument, MindMapNode } from '../types';
import { buildChildrenMap } from './tree';

const STATUS_ICON: Record<MindMapNode['status'], string> = {
  question: '❓',
  conclusion: '✅',
  issue: '⚠️',
};

function sanitizeFilename(name: string): string {
  return (name || 'mindmap').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function buildMarkdownOutline(doc: MindMapDocument): string {
  const childrenMap = buildChildrenMap(doc.nodes);
  const root = doc.nodes.find((n) => n.id === 'root') ?? doc.nodes[0];
  if (!root) return `# ${doc.title}\n`;

  const lines: string[] = [`# ${doc.title}`, ''];
  if (root.summary) {
    lines.push(`> ${root.summary}`, '');
  }

  const visited = new Set<string>([root.id]);

  function walk(parentId: string, depth: number): void {
    const children = childrenMap.get(parentId) ?? [];
    for (const child of children) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      const indent = '  '.repeat(depth);
      const star = child.starred ? ' ⭐' : '';
      const icon = STATUS_ICON[child.status] ?? '';
      const summaryPart = child.summary ? ` — ${child.summary}` : '';
      lines.push(`${indent}- ${icon} **${child.label}**${star}${summaryPart}`);
      walk(child.id, depth + 1);
    }
  }

  walk(root.id, 0);
  return `${lines.join('\n')}\n`;
}

export function exportMarkdown(doc: MindMapDocument): void {
  const md = buildMarkdownOutline(doc);
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  triggerDownload(blob, `${sanitizeFilename(doc.title)}.md`);
}

function serializeMindMapSvg(svgEl: SVGSVGElement, bgColor: string): {
  svgString: string;
  width: number;
  height: number;
} {
  const contentGroup = svgEl.querySelector('g[data-mm-content="true"]') as SVGGElement | null;
  const bbox = contentGroup ? contentGroup.getBBox() : svgEl.getBBox();
  const pad = 40;
  const x = Math.floor(bbox.x - pad);
  const y = Math.floor(bbox.y - pad);
  const width = Math.max(400, Math.ceil(bbox.width + pad * 2));
  const height = Math.max(260, Math.ceil(bbox.height + pad * 2));

  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('viewBox', `${x} ${y} ${width} ${height}`);
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));

  // Reset transform on viewport group so full tree is framed cleanly
  const viewportG = clone.querySelector('g[data-mm-viewport="true"]');
  if (viewportG) {
    viewportG.removeAttribute('transform');
  }

  // Insert solid background rect
  const bgRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  bgRect.setAttribute('x', String(x));
  bgRect.setAttribute('y', String(y));
  bgRect.setAttribute('width', String(width));
  bgRect.setAttribute('height', String(height));
  bgRect.setAttribute('fill', bgColor);
  clone.insertBefore(bgRect, clone.firstChild);

  const serializer = new XMLSerializer();
  const svgString = `<?xml version="1.0" encoding="UTF-8"?>\n${serializer.serializeToString(clone)}`;
  return { svgString, width, height };
}

export function exportSvg(svgEl: SVGSVGElement | null, title: string): boolean {
  if (!svgEl) return false;
  const bgColor =
    getComputedStyle(document.body).backgroundColor || '#111827';
  const { svgString } = serializeMindMapSvg(svgEl, bgColor);
  const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
  triggerDownload(blob, `${sanitizeFilename(title)}.svg`);
  return true;
}

export async function exportPng(svgEl: SVGSVGElement | null, title: string): Promise<boolean> {
  if (!svgEl) return false;
  const bgColor =
    getComputedStyle(document.body).backgroundColor || '#111827';
  const { svgString, width, height } = serializeMindMapSvg(svgEl, bgColor);

  const scale = 2;
  const svgBlob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = reject;
      image.src = url;
    });

    const canvas = document.createElement('canvas');
    canvas.width = width * scale;
    canvas.height = height * scale;
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;

    ctx.scale(scale, scale);
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    const pngBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/png'),
    );
    if (!pngBlob) return false;
    triggerDownload(pngBlob, `${sanitizeFilename(title)}.png`);
    return true;
  } finally {
    URL.revokeObjectURL(url);
  }
}
