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

function getBrainRoot(): string {
  return path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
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
  const logsDir = path.join(getBrainRoot(), conversationId, '.system_generated', 'logs');
  const fullPath = path.join(logsDir, 'transcript_full.jsonl');
  if (fs.existsSync(fullPath)) return fullPath;
  const compactPath = path.join(logsDir, 'transcript.jsonl');
  if (fs.existsSync(compactPath)) return compactPath;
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
      const logsDir = path.join(brainRoot, entry.name, '.system_generated', 'logs');
      const compactPath = path.join(logsDir, 'transcript.jsonl');
      const fullPath = path.join(logsDir, 'transcript_full.jsonl');
      const target = fs.existsSync(compactPath)
        ? compactPath
        : fs.existsSync(fullPath)
          ? fullPath
          : null;
      if (!target) continue;
      try {
        const stat = fs.statSync(target);
        if (stat.mtimeMs > latestMtime) {
          latestMtime = stat.mtimeMs;
          latestId = entry.name;
        }
      } catch {
        // ignore unreadable dir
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

  return turns;
}

export function getTranscriptMeta(conversationId: string): TranscriptMeta {
  const filePath = findTranscriptPath(conversationId);
  if (!filePath) {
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
      // ignore malformed line
    }
  }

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
