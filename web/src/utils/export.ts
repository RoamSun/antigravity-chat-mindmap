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

/**
 * 按括号平衡扫描替换单个字符串中的 var(--name, fallback) 表达式，支持 rgba(...) 等含括号的回退值。
 */
function replaceCssVarsOnce(input: string, rootStyle: CSSStyleDeclaration): string {
  let result = '';
  let i = 0;
  while (i < input.length) {
    const start = input.indexOf('var(', i);
    if (start === -1) {
      result += input.slice(i);
      break;
    }
    result += input.slice(i, start);

    let depth = 1;
    let cursor = start + 4;
    let commaIndex = -1;
    while (cursor < input.length && depth > 0) {
      const ch = input[cursor];
      if (ch === '(') {
        depth += 1;
      } else if (ch === ')') {
        depth -= 1;
      } else if (ch === ',' && depth === 1 && commaIndex === -1) {
        commaIndex = cursor;
      }
      if (depth > 0) {
        cursor += 1;
      }
    }

    if (depth !== 0) {
      // 未闭合括号，原样保留剩余文本
      result += input.slice(start);
      break;
    }

    const rawName =
      commaIndex === -1
        ? input.slice(start + 4, cursor).trim()
        : input.slice(start + 4, commaIndex).trim();
    const rawFallback =
      commaIndex === -1 ? '' : input.slice(commaIndex + 1, cursor).trim();

    if (rawName.startsWith('--')) {
      const resolved = rootStyle.getPropertyValue(rawName).trim();
      result += resolved || rawFallback;
    } else {
      result += input.slice(start, cursor + 1);
    }

    i = cursor + 1;
  }
  return result;
}

/**
 * 递归解析属性中的 CSS 变量引用，确保导出的独立 SVG / PNG 脱离页面后保留当前主题配色。
 */
export function resolveCssVars(input: string, rootStyle: CSSStyleDeclaration): string {
  let out = input;
  for (let i = 0; i < 5; i += 1) {
    if (!out.includes('var(')) break;
    const next = replaceCssVarsOnce(out, rootStyle);
    if (next === out) break;
    out = next;
  }
  return out;
}

function isTransparentColor(color: string): boolean {
  const norm = color.trim().toLowerCase();
  if (!norm || norm === 'transparent') return true;
  const rgbaMatch = /^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)$/.exec(norm);
  if (rgbaMatch && Number(rgbaMatch[1]) === 0) return true;
  return false;
}

function getExportBackgroundColor(): string {
  const rootStyle = getComputedStyle(document.documentElement);
  const bodyBg = getComputedStyle(document.body).backgroundColor || '';
  if (!isTransparentColor(bodyBg)) {
    return bodyBg;
  }
  const tokenBg = resolveCssVars('var(--mm-bg)', rootStyle).trim();
  if (!isTransparentColor(tokenBg)) {
    return tokenBg;
  }
  return document.documentElement.getAttribute('data-theme') === 'light'
    ? '#ffffff'
    : '#0f172a';
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 隔离 iframe 中 clipboard API 受限时回退到 execCommand
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export async function copyMarkdownToClipboard(doc: MindMapDocument): Promise<boolean> {
  return copyTextToClipboard(buildMarkdownOutline(doc));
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

  // 清除导出时不需要的临时交互预览元素
  for (const ignored of clone.querySelectorAll('[data-mm-export-ignore="true"]')) {
    ignored.remove();
  }

  // 重置视口变换，保证导出完整导图树
  const viewportG = clone.querySelector('g[data-mm-viewport="true"]');
  if (viewportG) {
    viewportG.removeAttribute('transform');
  }

  // 内联字体并解析所有 CSS 变量为真实色值
  const rootStyle = getComputedStyle(document.documentElement);
  const bodyFont = getComputedStyle(document.body).fontFamily || 'system-ui, sans-serif';
  clone.style.fontFamily = bodyFont;

  const colorAttrs = ['fill', 'stroke', 'color', 'stop-color', 'style'] as const;
  const allElements = [clone, ...Array.from(clone.querySelectorAll('*'))];
  for (const el of allElements) {
    el.classList?.remove('canvas-node-pulse');
    for (const attr of colorAttrs) {
      const val = el.getAttribute(attr);
      if (val && val.includes('var(')) {
        el.setAttribute(attr, resolveCssVars(val, rootStyle));
      }
    }
  }

  // 在最底层插入纯色背景
  const bgRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  bgRect.setAttribute('x', String(x));
  bgRect.setAttribute('y', String(y));
  bgRect.setAttribute('width', String(width));
  bgRect.setAttribute('height', String(height));
  bgRect.setAttribute('fill', resolveCssVars(bgColor, rootStyle));
  clone.insertBefore(bgRect, clone.firstChild);

  const serializer = new XMLSerializer();
  const svgString = `<?xml version="1.0" encoding="UTF-8"?>\n${serializer.serializeToString(clone)}`;
  return { svgString, width, height };
}

export function buildSvgContent(svgEl: SVGSVGElement | null): string | null {
  if (!svgEl) return null;
  const bgColor = getExportBackgroundColor();
  const { svgString } = serializeMindMapSvg(svgEl, bgColor);
  return svgString;
}

export async function buildPngBase64(svgEl: SVGSVGElement | null): Promise<string | null> {
  if (!svgEl) return null;
  const bgColor = getExportBackgroundColor();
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
    if (!ctx) return null;

    ctx.scale(scale, scale);
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    const dataUrl = canvas.toDataURL('image/png');
    return dataUrl.replace(/^data:image\/png;base64,/i, '');
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function exportSvg(svgEl: SVGSVGElement | null, title: string): boolean {
  if (!svgEl) return false;
  const bgColor = getExportBackgroundColor();
  const { svgString } = serializeMindMapSvg(svgEl, bgColor);
  const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
  triggerDownload(blob, `${sanitizeFilename(title)}.svg`);
  return true;
}

export async function exportPng(svgEl: SVGSVGElement | null, title: string): Promise<boolean> {
  if (!svgEl) return false;
  const bgColor = getExportBackgroundColor();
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
