import { Fragment, useMemo, type ReactNode } from 'react';

interface MarkdownTextProps {
  text: string;
  onOpenLink?: (url: string) => void;
}

const MAX_INLINE_DEPTH = 4;

// 行内优先级：行内代码 -> 链接 -> 加粗 -> 删除线 -> 斜体（不匹配裸下划线以保护标识符）
const INLINE_TOKEN_RE =
  /(`[^`\n]+`)|(\[[^\]]+\]\([^)\s]+\))|(\*\*[\s\S]+?\*\*)|(~~[\s\S]+?~~)|(\*[^*\n]+\*)/;

const TABLE_SEP_RE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/;
const UL_ITEM_RE = /^\s*[-*+]\s+(.+)$/;
const OL_ITEM_RE = /^\s*\d+[.)]\s+(.+)$/;
const HEADING_RE = /^(#{1,6})\s+(.+)$/;
const HR_RE = /^\s*(?:---+|===+|\*\*\*+|___+)\s*$/;
const FENCE_RE = /^\s*```([a-zA-Z0-9_-]*)\s*$/;

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

/**
 * 递归解析行内 Markdown（支持 `**`code`**` 等组合嵌套，并有深度上限保护）。
 */
function renderInline(
  input: string,
  onOpenLink?: (url: string) => void,
  depth = 0,
  keyPrefix = 'in',
): ReactNode[] {
  if (!input) return [];
  if (depth > MAX_INLINE_DEPTH) return [input];

  const nodes: ReactNode[] = [];
  let rest = input;
  let idx = 0;

  while (rest.length > 0) {
    const match = INLINE_TOKEN_RE.exec(rest);
    if (!match || match.index === undefined) {
      nodes.push(rest);
      break;
    }

    if (match.index > 0) {
      nodes.push(rest.slice(0, match.index));
    }

    const token = match[0];
    const key = `${keyPrefix}-${idx++}`;

    if (match[1]) {
      // 行内代码内部不再二次解析
      nodes.push(
        <code key={key} className="md-code-inline">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (match[2]) {
      const linkMatch = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token);
      if (linkMatch) {
        const label = linkMatch[1];
        const url = linkMatch[2];
        if (url.startsWith('file://')) {
          nodes.push(
            <code key={key} className="md-file-ref" title={url}>
              {label}
            </code>,
          );
        } else if (url.startsWith('http://') || url.startsWith('https://')) {
          nodes.push(
            onOpenLink ? (
              <button
                key={key}
                type="button"
                className="md-link"
                title={url}
                onClick={() => onOpenLink(url)}
              >
                {renderInline(label, onOpenLink, depth + 1, key)}
              </button>
            ) : (
              <span key={key} className="md-link" title={url}>
                {renderInline(label, onOpenLink, depth + 1, key)}
              </span>
            ),
          );
        } else {
          nodes.push(
            <span key={key} className="md-link" title={url}>
              {renderInline(label, onOpenLink, depth + 1, key)}
            </span>,
          );
        }
      } else {
        nodes.push(token);
      }
    } else if (match[3]) {
      const inner = token.slice(2, -2);
      nodes.push(
        <strong key={key}>
          {renderInline(inner, onOpenLink, depth + 1, key)}
        </strong>,
      );
    } else if (match[4]) {
      const inner = token.slice(2, -2);
      nodes.push(
        <del key={key}>
          {renderInline(inner, onOpenLink, depth + 1, key)}
        </del>,
      );
    } else if (match[5]) {
      const inner = token.slice(1, -1);
      nodes.push(
        <em key={key}>
          {renderInline(inner, onOpenLink, depth + 1, key)}
        </em>,
      );
    }

    rest = rest.slice(match.index + token.length);
  }

  return nodes;
}

/**
 * 块级 Markdown 状态机解析，支持代码块、标题、分割线、引用、表格、列表与段落。
 */
function renderBlocks(
  text: string,
  onOpenLink?: (url: string) => void,
  blockPrefix = 'b',
): ReactNode[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let blockIdx = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 跳过空行
    if (!line.trim()) {
      i++;
      continue;
    }

    const key = `${blockPrefix}-${blockIdx++}`;

    // 1. 围栏代码块
    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch) {
      const lang = fenceMatch[1] || '';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // 消耗闭合 ```
      blocks.push(
        <div key={key} className="md-code-block">
          {lang && <div className="md-code-lang">{lang}</div>}
          <pre>
            <code>{codeLines.join('\n')}</code>
          </pre>
        </div>,
      );
      continue;
    }

    // 2. 水平分割线
    if (HR_RE.test(line)) {
      blocks.push(<hr key={key} className="md-hr" />);
      i++;
      continue;
    }

    // 3. 标题
    const headingMatch = HEADING_RE.exec(line.trim());
    if (headingMatch) {
      const level = Math.min(headingMatch[1].length, 4);
      const cls = `md-h${level}`;
      blocks.push(
        <div key={key} className={cls}>
          {renderInline(headingMatch[2], onOpenLink, 0, key)}
        </div>,
      );
      i++;
      continue;
    }

    // 4. 引用块（连续 > 开头行，内部递归块级解析）
    if (/^\s*>/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      blocks.push(
        <blockquote key={key} className="md-quote">
          {renderBlocks(quoteLines.join('\n'), onOpenLink, `${key}-q`)}
        </blockquote>,
      );
      continue;
    }

    // 5. Markdown 表格
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      TABLE_SEP_RE.test(lines[i + 1])
    ) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      blocks.push(
        <div key={key} className="md-table-wrap">
          <table className="md-table">
            <thead>
              <tr>
                {headers.map((h, colIdx) => (
                  <th key={`${key}-th-${colIdx}`}>
                    {renderInline(h, onOpenLink, 0, `${key}-th-${colIdx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            {rows.length > 0 && (
              <tbody>
                {rows.map((row, rIdx) => (
                  <tr key={`${key}-tr-${rIdx}`}>
                    {headers.map((_, colIdx) => (
                      <td key={`${key}-td-${rIdx}-${colIdx}`}>
                        {renderInline(
                          row[colIdx] ?? '',
                          onOpenLink,
                          0,
                          `${key}-td-${rIdx}-${colIdx}`,
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            )}
          </table>
        </div>,
      );
      continue;
    }

    // 6. 无序列表
    if (UL_ITEM_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = UL_ITEM_RE.exec(lines[i]);
        if (!m) break;
        items.push(m[1]);
        i++;
      }
      blocks.push(
        <ul key={key} className="md-ul">
          {items.map((itemText, itemIdx) => (
            <li key={`${key}-li-${itemIdx}`}>
              {renderInline(itemText, onOpenLink, 0, `${key}-li-${itemIdx}`)}
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    // 7. 有序列表
    if (OL_ITEM_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = OL_ITEM_RE.exec(lines[i]);
        if (!m) break;
        items.push(m[1]);
        i++;
      }
      blocks.push(
        <ol key={key} className="md-ol">
          {items.map((itemText, itemIdx) => (
            <li key={`${key}-li-${itemIdx}`}>
              {renderInline(itemText, onOpenLink, 0, `${key}-li-${itemIdx}`)}
            </li>
          ))}
        </ol>,
      );
      continue;
    }

    // 8. 普通段落：收集连续普通行，直到遇到空行或特殊块起点
    const paraLines: string[] = [];
    while (i < lines.length) {
      const curr = lines[i];
      if (!curr.trim()) break;
      if (
        FENCE_RE.test(curr) ||
        HR_RE.test(curr) ||
        HEADING_RE.test(curr.trim()) ||
        /^\s*>/.test(curr) ||
        UL_ITEM_RE.test(curr) ||
        OL_ITEM_RE.test(curr) ||
        (curr.includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(curr);
      i++;
    }

    if (paraLines.length > 0) {
      blocks.push(
        <p key={key} className="md-p">
          {paraLines.map((pLine, lIdx) => (
            <Fragment key={`${key}-pl-${lIdx}`}>
              {lIdx > 0 && <br />}
              {renderInline(pLine, onOpenLink, 0, `${key}-pl-${lIdx}`)}
            </Fragment>
          ))}
        </p>,
      );
    } else {
      // 兜底推进，避免极端字符导致死循环
      i++;
    }
  }

  return blocks;
}

/**
 * 零外部依赖的轻量级 Markdown 渲染组件，纯 React 元素渲染，避免 XSS 风险。
 */
export default function MarkdownText({ text, onOpenLink }: MarkdownTextProps) {
  const rendered = useMemo(() => renderBlocks(text, onOpenLink), [text, onOpenLink]);
  return <div className="md-root">{rendered}</div>;
}
