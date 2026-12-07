import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const requireFromServer = Module.createRequire(path.join(rootDir, 'server', 'package.json'));
const esbuild = requireFromServer('esbuild');

/**
 * 使用项目中已有的 esbuild 在内存中即时编译加载 TypeScript 源码模块，零额外测试依赖且不污染 dist。
 */
function loadTsModule(relPath) {
  const absPath = path.join(rootDir, relPath);
  const result = esbuild.buildSync({
    entryPoints: [absPath],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    write: false,
  });
  const code = result.outputFiles[0].text;
  const mod = new Module(absPath);
  mod.filename = absPath;
  mod.paths = Module._nodeModulePaths(path.dirname(absPath));
  mod._compile(code, absPath);
  return mod.exports;
}

const { MindMapStore } = loadTsModule('server/src/store.ts');
const transcriptMod = loadTsModule('server/src/transcript.ts');
const treeMod = loadTsModule('web/src/utils/tree.ts');
const exportMod = loadTsModule('web/src/utils/export.ts');

function withTempDir(fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-mindmap-test-'));
  try {
    return fn(tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test('MindMapStore: 支持同一批次先 add 子节点、后 add 父节点且不误降级为 root', () => {
  withTempDir((tmpDir) => {
    const store = new MindMapStore(tmpDir);
    const doc = store.applyOperations('conv-order', [
      { op: 'add', id: 'leaf-1', parentId: 'branch-1', label: '后置父级的子节点' },
      { op: 'add', id: 'branch-1', parentId: 'root', label: '后定义的父节点' },
    ]);

    const leaf = doc.nodes.find((n) => n.id === 'leaf-1');
    const branch = doc.nodes.find((n) => n.id === 'branch-1');
    assert.ok(leaf);
    assert.ok(branch);
    assert.equal(leaf.parentId, 'branch-1');
    assert.equal(branch.parentId, 'root');
  });
});

test('MindMapStore: 自动检测并打破多节点孤立环，确保全部节点从 root 可达', () => {
  withTempDir((tmpDir) => {
    const store = new MindMapStore(tmpDir);
    const doc = store.rebuildMap('conv-cycle', '环路恢复测试', [
      { id: 'root', parentId: null, label: '总主题' },
      { id: 'cycle-a', parentId: 'cycle-b', label: '环节点 A' },
      { id: 'cycle-b', parentId: 'cycle-a', label: '环节点 B' },
      { id: 'child-c', parentId: 'cycle-b', label: '环下子节点 C' },
    ]);

    const childrenMap = treeMod.buildChildrenMap(doc.nodes);
    const reachableCount = 1 + treeMod.countDescendants(childrenMap, 'root');
    assert.equal(reachableCount, 4, '破环后所有 4 个节点均应从 root 可达');

    // 验证通过 add 覆盖已有节点 parentId 时同样拦截成环请求
    const afterAddCycle = store.applyOperations('conv-cycle', [
      { op: 'add', id: 'p1', parentId: 'root', label: '父节点' },
      { op: 'add', id: 'c1', parentId: 'p1', label: '子节点' },
      { op: 'add', id: 'p1', parentId: 'c1', label: '试图反向挂载成环' },
    ]);
    const p1 = afterAddCycle.nodes.find((n) => n.id === 'p1');
    assert.equal(p1.parentId, 'root');
  });
});

test('MindMapStore: locked 与 editedBy=user 防覆盖保护、快照上限及 Undo/Redo', () => {
  withTempDir((tmpDir) => {
    const store = new MindMapStore(tmpDir);
    let doc = store.applyOperations('conv-protect', [
      { op: 'add', id: 'n1', parentId: 'root', label: '初始标题', summary: '初始摘要' },
      { op: 'add', id: 'n2', parentId: 'root', label: '锁定节点' },
    ]);

    // 模拟用户手动修改 n1 并锁定 n2
    doc.nodes = doc.nodes.map((n) => {
      if (n.id === 'n1') return { ...n, label: '用户手改标题', starred: true, editedBy: 'user' };
      if (n.id === 'n2') return { ...n, label: '用户锁定节点', locked: true, editedBy: 'user' };
      return n;
    });
    store.saveMap(doc);

    // AI 尝试覆盖标题并在 rebuild 中遗漏锁定节点 n2
    const rebuilt = store.rebuildMap('conv-protect', '重整后标题', [
      { id: 'root', parentId: null, label: '重整后标题' },
      { id: 'n1', parentId: 'root', label: 'AI试图覆盖', starred: false },
    ]);
    const n1 = rebuilt.nodes.find((n) => n.id === 'n1');
    const n2 = rebuilt.nodes.find((n) => n.id === 'n2');
    assert.equal(n1.label, '用户手改标题');
    assert.equal(n1.starred, true);
    assert.ok(n2, '被 AI 遗漏的 locked 节点应自动挂载保留');

    // 连续触发 7 次 rebuild，验证历史快照自动裁剪至 5 份
    for (let i = 0; i < 6; i += 1) {
      store.rebuildMap('conv-protect', `重整_${i}`, [
        { id: 'root', parentId: null, label: `重整_${i}` },
      ]);
    }
    assert.equal(store.listSnapshots('conv-protect').length, 5);

    // 验证 Undo / Redo 正常回退与前进
    const beforeUndoTitle = store.getMap('conv-protect').title;
    const undoRes = store.undo('conv-protect');
    assert.equal(undoRes.changed, true);
    assert.notEqual(undoRes.document.title, beforeUndoTitle);
    const redoRes = store.redo('conv-protect');
    assert.equal(redoRes.changed, true);
    assert.equal(redoRes.document.title, beforeUndoTitle);
  });
});

test('MindMapStore: baseVersion 并发保存合并保留后台新增节点且尊重显式删除', () => {
  withTempDir((tmpDir) => {
    const store = new MindMapStore(tmpDir);
    const v1 = store.applyOperations('conv-race', [
      { op: 'add', id: 'n-keep', parentId: 'root', label: '节点1' },
      { op: 'add', id: 'n-del', parentId: 'root', label: '待删节点' },
    ]);

    // 后台 AI 并发增量写入了新节点 n-ai-new（版本升至 v1.version + 1）
    store.applyOperations('conv-race', [
      { op: 'add', id: 'n-ai-new', parentId: 'root', label: '后台AI新节点' },
    ]);

    // 前端仍持有旧快照 v1：修改了 n-keep 并显式删除了 n-del
    const clientEdited = {
      ...v1,
      nodes: v1.nodes
        .filter((n) => n.id !== 'n-del')
        .map((n) => (n.id === 'n-keep' ? { ...n, starred: true, editedBy: 'user' } : n)),
    };
    const merged = store.saveMap(clientEdited, {
      baseVersion: v1.version,
      deletedNodeIds: ['n-del'],
    });

    const ids = new Set(merged.nodes.map((n) => n.id));
    assert.equal(ids.has('n-ai-new'), true, '后台并发新增的 AI 节点应被保留');
    assert.equal(ids.has('n-del'), false, '前端显式删除的节点不应被复活');
    assert.equal(merged.nodes.find((n) => n.id === 'n-keep').starred, true);
  });
});

test('transcript: 拦截路径穿越并在日志追加后自动刷新缓存', () => {
  withTempDir((tmpDir) => {
    const prevEnv = process.env.CHAT_MINDMAP_BRAIN_DIR;
    process.env.CHAT_MINDMAP_BRAIN_DIR = tmpDir;
    try {
      assert.equal(transcriptMod.resolveSafeLogsDir('../escape', tmpDir), null);
      assert.equal(transcriptMod.resolveSafeLogsDir('..', tmpDir), null);
      assert.equal(transcriptMod.resolveSafeLogsDir('sub/dir', tmpDir), null);
      assert.equal(transcriptMod.findTranscriptPath('../../Windows'), null);

      const convId = 'valid-conv-001';
      const logsDir = transcriptMod.resolveSafeLogsDir(convId, tmpDir);
      assert.ok(logsDir);
      fs.mkdirSync(logsDir, { recursive: true });
      const logFile = path.join(logsDir, 'transcript_full.jsonl');

      const line1 = JSON.stringify({
        type: 'USER_INPUT',
        content: '<USER_REQUEST>\n第一轮提问\n</USER_REQUEST>',
      });
      const line2 = JSON.stringify({
        type: 'PLANNER_RESPONSE',
        response: '第一轮回答',
      });
      fs.writeFileSync(logFile, `${line1}\n${line2}\n`, 'utf8');

      assert.equal(transcriptMod.getTranscriptMeta(convId).totalTurns, 1);
      const res1 = transcriptMod.getTurnDetails(convId, [1]);
      assert.equal(res1.turns.length, 1);
      assert.equal(res1.turns[0].userMessage, '第一轮提问');
      assert.equal(res1.turns[0].assistantMessage, '第一轮回答');

      // 追加第二轮对话，验证基于文件 size/mtimeMs 的缓存能感知变化
      const line3 = JSON.stringify({
        type: 'USER_INPUT',
        content: '<USER_REQUEST>第二轮追问</USER_REQUEST>',
      });
      fs.appendFileSync(logFile, `${line3}\n`, 'utf8');
      assert.equal(transcriptMod.getTranscriptMeta(convId).totalTurns, 2);
      assert.equal(transcriptMod.parseTranscriptTurns(convId).length, 2);
    } finally {
      if (prevEnv === undefined) {
        delete process.env.CHAT_MINDMAP_BRAIN_DIR;
      } else {
        process.env.CHAT_MINDMAP_BRAIN_DIR = prevEnv;
      }
    }
  });
});

test('web utils: countDescendants 防环安全终止 & resolveCssVars 支持含括号 rgba 回退值', () => {
  const cyclicNodes = [
    { id: 'a', parentId: 'b', label: 'A', status: 'question', createdAt: '', updatedAt: '' },
    { id: 'b', parentId: 'a', label: 'B', status: 'question', createdAt: '', updatedAt: '' },
  ];
  const childrenMap = treeMod.buildChildrenMap(cyclicNodes);
  assert.equal(treeMod.countDescendants(childrenMap, 'a'), 1);

  const fakeRootStyle = {
    getPropertyValue(name) {
      if (name === '--mm-accent') return 'var(--mm-ring, #38bdf8)';
      return '';
    },
  };
  assert.equal(
    exportMod.resolveCssVars('var(--mm-status-bg, rgba(59, 130, 246, 0.14))', fakeRootStyle),
    'rgba(59, 130, 246, 0.14)',
  );
  assert.equal(exportMod.resolveCssVars('var(--mm-accent)', fakeRootStyle), '#38bdf8');
});
