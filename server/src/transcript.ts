import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TranscriptMeta, TurnDetail } from './types.js';

interface TranscriptEntry {
  step_index?: number;
  source?: string;
  type?: string;
  status?: string;
  created_at?: string;
  content?: string;
  response?: string;
  text?: string;
  message?: string;
  tool_calls?: unknown[];
}

const MAX_CACHED_TRANSCRIPTS = 16;

interface CachedMeta {
  filePath: string;
  mtimeMs: number;
  size: number;
  totalTurns: number;
}

interface CachedTurns {
  filePath: string;
  mtimeMs: number;
  size: number;
  turns: TurnDetail[];
}

const metaCache = new Map<string, CachedMeta>();
const turnsCache = new Map<string, CachedTurns>();

function getBrainRoot(): string {
  return (
    process.env.CHAT_MINDMAP_BRAIN_DIR ||
    path.join(os.homedir(), '.gemini', 'antigravity', 'brain')
  );
}

/**
 * 校验 conversationId 合法性并解析日志目录，防止路径穿越越出 brain 根目录。
 */
export function resolveSafeLogsDir(
  conversationId: string,
  brainRoot = getBrainRoot(),
): string | null {
  const trimmed = (conversationId || '').trim();
  if (
    !trimmed ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.includes('..') ||
    !/^[a-zA-Z0-9._-]+$/.test(trimmed)
  ) {
    return null;
  }
  const rootResolved = path.resolve(brainRoot);
  const convDir = path.resolve(rootResolved, trimmed);
  const rootPrefix = rootResolved.endsWith(path.sep) ? rootResolved : `${rootResolved}${path.sep}`;
  if (!convDir.startsWith(rootPrefix)) {
    return null;
  }
  return path.join(convDir, '.system_generated', 'logs');
}

function cleanUserMessage(raw: string): string {
  let text = raw;
  const reqMatch = text.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  if (reqMatch) {
    text = reqMatch[1];
  } else {
    text = text
      .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')
      .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, '')
      .replace(/<USER_REQUEST>/g, '')
      .replace(/<\/USER_REQUEST>/g, '');
  }
  const cleaned = text.trim();
  if (!cleaned && /uploaded \d+ image/i.test(raw)) {
    return '[上传图片]';
  }
  return cleaned;
}

function extractAssistantText(entry: TranscriptEntry): string {
  const candidates = [entry.response, entry.content, entry.text, entry.message];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().length > 0) {
      return c.trim();
    }
  }
  return '';
}

export function findTranscriptPath(conversationId: string): string | null {
  const logsDir = resolveSafeLogsDir(conversationId);
  if (!logsDir) return null;
  const fullPath = path.join(logsDir, 'transcript_full.jsonl');
  if (fs.existsSync(fullPath)) return fullPath;
  const compactPath = path.join(logsDir, 'transcript.jsonl');
  if (fs.existsSync(compactPath)) return compactPath;
  return null;
}

/**
 * 统计轮次元数据时优先选择体积更小的 transcript.jsonl，回退 transcript_full.jsonl。
 */
function findMetaTranscriptPath(conversationId: string): string | null {
  const logsDir = resolveSafeLogsDir(conversationId);
  if (!logsDir) return null;
  const compactPath = path.join(logsDir, 'transcript.jsonl');
  if (fs.existsSync(compactPath)) return compactPath;
  const fullPath = path.join(logsDir, 'transcript_full.jsonl');
  if (fs.existsSync(fullPath)) return fullPath;
  return null;
}

export function findLatestConversationId(): string | null {
  const brainRoot = getBrainRoot();
  if (!fs.existsSync(brainRoot)) return null;

  let latestId: string | null = null;
  let latestMtime = 0;

  try {
    for (const entry of fs.readdirSync(brainRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const logsDir = resolveSafeLogsDir(entry.name, brainRoot);
      if (!logsDir) continue;
      const fullPath = path.join(logsDir, 'transcript_full.jsonl');
      const compactPath = path.join(logsDir, 'transcript.jsonl');
      let entryLatestMtime = 0;
      for (const candidate of [fullPath, compactPath]) {
        try {
          if (fs.existsSync(candidate)) {
            const stat = fs.statSync(candidate);
            if (stat.mtimeMs > entryLatestMtime) {
              entryLatestMtime = stat.mtimeMs;
            }
          }
        } catch {
          // 忽略不可读文件
        }
      }
      if (entryLatestMtime > latestMtime) {
        latestMtime = entryLatestMtime;
        latestId = entry.name;
      }
    }
  } catch {
    return null;
  }

  return latestId;
}

export function parseTranscriptTurns(conversationId: string): TurnDetail[] {
  const filePath = findTranscriptPath(conversationId);
  if (!filePath) return [];

  let stat: fs.Stats | null = null;
  try {
    stat = fs.statSync(filePath);
    const cached = turnsCache.get(conversationId);
    if (
      cached &&
      cached.filePath === filePath &&
      cached.mtimeMs === stat.mtimeMs &&
      cached.size === stat.size
    ) {
      return cached.turns;
    }
  } catch {
    return [];
  }

  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch {
    return [];
  }

  const lines = raw.split(/\r?\n/);
  const turns: TurnDetail[] = [];
  let currentTurn: {
    turnIndex: number;
    userMessage: string;
    assistantParts: string[];
    createdAt?: string;
  } | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let entry: TranscriptEntry;
    try {
      entry = JSON.parse(trimmed) as TranscriptEntry;
    } catch {
      continue;
    }

    if (entry.type === 'USER_INPUT') {
      if (currentTurn) {
        turns.push({
          turnIndex: currentTurn.turnIndex,
          userMessage: currentTurn.userMessage,
          assistantMessage: currentTurn.assistantParts.join('\n\n').trim(),
          createdAt: currentTurn.createdAt,
        });
      }
      const userText = cleanUserMessage(entry.content || entry.text || '');
      currentTurn = {
        turnIndex: turns.length + 1,
        userMessage: userText,
        assistantParts: [],
        createdAt: entry.created_at,
      };
    } else if (entry.type === 'PLANNER_RESPONSE' && currentTurn) {
      const assistantText = extractAssistantText(entry);
      if (assistantText) {
        currentTurn.assistantParts.push(assistantText);
      }
    }
  }

  if (currentTurn) {
    turns.push({
      turnIndex: currentTurn.turnIndex,
      userMessage: currentTurn.userMessage,
      assistantMessage: currentTurn.assistantParts.join('\n\n').trim(),
      createdAt: currentTurn.createdAt,
    });
  }

  if (stat) {
    if (turnsCache.size >= MAX_CACHED_TRANSCRIPTS && !turnsCache.has(conversationId)) {
      const oldestKey = turnsCache.keys().next().value;
      if (oldestKey !== undefined) {
        turnsCache.delete(oldestKey);
      }
    }
    turnsCache.set(conversationId, {
      filePath,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      turns,
    });
  }

  return turns;
}

export function getTranscriptMeta(conversationId: string): TranscriptMeta {
  const filePath = findMetaTranscriptPath(conversationId);
  if (!filePath) {
    return { transcriptFound: false, totalTurns: 0 };
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
    const cached = metaCache.get(conversationId);
    if (
      cached &&
      cached.filePath === filePath &&
      cached.mtimeMs === stat.mtimeMs &&
      cached.size === stat.size
    ) {
      return {
        transcriptFound: true,
        totalTurns: cached.totalTurns,
      };
    }
  } catch {
    return { transcriptFound: false, totalTurns: 0 };
  }

  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch {
    return { transcriptFound: false, totalTurns: 0 };
  }

  let totalTurns = 0;
  for (const line of raw.split(/\r?\n/)) {
    if (!line || !line.includes('"USER_INPUT"')) continue;
    try {
      const entry = JSON.parse(line.trim()) as TranscriptEntry;
      if (entry.type === 'USER_INPUT') {
        totalTurns += 1;
      }
    } catch {
      // 忽略损坏行
    }
  }

  metaCache.set(conversationId, {
    filePath,
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    totalTurns,
  });

  return {
    transcriptFound: true,
    totalTurns,
  };
}

export function getTurnDetails(
  conversationId: string,
  turnRefs?: number[],
): { turns: TurnDetail[]; totalTurns: number; transcriptFound: boolean } {
  const transcriptPath = findTranscriptPath(conversationId);
  if (!transcriptPath) {
    return { turns: [], totalTurns: 0, transcriptFound: false };
  }
  const allTurns = parseTranscriptTurns(conversationId);
  if (!turnRefs || turnRefs.length === 0) {
    // Return latest turn as fallback preview if none specified
    return {
      turns: allTurns.slice(-1),
      totalTurns: allTurns.length,
      transcriptFound: true,
    };
  }

  const wanted = new Set<number>(turnRefs.map((n) => Math.max(1, Math.floor(n))));
  const matched = allTurns.filter((t) => wanted.has(t.turnIndex));
  return {
    turns: matched,
    totalTurns: allTurns.length,
    transcriptFound: true,
  };
}
