// editor.js - Fixed deletion from middle & robust diff + traversal

// ====== CONFIG & INIT ======
const USER_ID = 'user-' + Math.random().toString(36).substr(2, 9);
const USER_COLOR = '#' + Math.floor(Math.random() * 16777215).toString(16);
document.getElementById('userId').textContent = USER_ID;

let showDebug = false;
const debugLog = [];
let isUpdating = false;
let previousText = '';
let previousCursor = 0;

// ====== DEBUG HELPERS ======
function addDebugLog(msg) {
  debugLog.unshift(`[${new Date().toLocaleTimeString()}] ${msg}`);
  if (debugLog.length > 200) debugLog.pop();
}
function updateDebug() {
  const debugDiv = document.getElementById('debug');
  const debugLogDiv = document.getElementById('debugLog');
  debugDiv.style.display = showDebug ? 'block' : 'none';
  if (!showDebug) return;
  debugLogDiv.innerHTML = debugLog
    .slice(0, 20)
    .map((l) => `<div class="debug-entry">${escapeHtml(l)}</div>`)
    .join('');
}
function toggleDebug() { showDebug = !showDebug; updateDebug(); }
function escapeHtml(text) { const d = document.createElement('div'); d.textContent = text; return d.innerHTML; }

// ====== CRDT CORE ======
class CharNode {
  constructor(id, char, afterId, userId) {
    this.id = id;
    this.char = char;
    this.afterId = afterId;
    this.deleted = false;
    this.userId = userId;
  }
}

class CRDTDocument {
  constructor() {
    this.chars = new Map();       // id -> CharNode
    this.pendingOps = [];         // local ops not yet acknowledged
    this.lastSyncedIndex = 0;
    this.clock = 0;
  }

  insert(position, char) {
    // position is 0-based index in visible text where char should appear
    const afterId = this.getIdAtPosition(position - 1); // null means START
    this.clock++;
    const id = `${USER_ID}-${this.clock}-${Date.now()}`;
    const node = new CharNode(id, char, afterId, USER_ID);
    this.chars.set(id, node);

    const op = { type: 'insert', id, char, afterId, userId: USER_ID, clock: this.clock };
    this.pendingOps.push(op);
    addDebugLog(`LOCAL INSERT "${char}" at pos ${position} after ${afterId || 'START'} (id ${id.substr(0,12)}...)`);
    return op;
  }

  delete(position) {
    // delete the visible character at index `position`
    const id = this.getIdAtPosition(position);
    if (!id) {
      addDebugLog(`LOCAL DELETE: nothing at pos ${position}`);
      return null;
    }

    const node = this.chars.get(id);
    if (!node || node.deleted) {
      addDebugLog(`LOCAL DELETE: node missing or already deleted for id ${id}`);
      return null;
    }

    node.deleted = true;
    const op = { type: 'delete', id, userId: USER_ID };
    this.pendingOps.push(op);
    addDebugLog(`LOCAL DELETE id=${id.substr(0,12)} at pos ${position}`);
    return op;
  }

  getIdAtPosition(position) {
    // Return id of visible char at index `position`
    // If position < 0 -> null (meaning START)
    // If position >= last -> last id (useful for appends)
    const visible = this.getVisibleChars();
    if (position < 0) return null;
    if (visible.length === 0) return null;
    if (position >= visible.length) return visible[visible.length - 1].id;
    return visible[position]?.id || null;
  }

  getVisibleChars() {
    const arr = Array.from(this.chars.values()).filter(n => !n.deleted);
    return this.sortByLinks(arr);
  }

  sortByLinks(chars) {
    // Build map: afterId -> [nodes]
    const byAfter = new Map();
    for (const c of chars) {
      const key = c.afterId || 'START';
      if (!byAfter.has(key)) byAfter.set(key, []);
      byAfter.get(key).push(c);
    }

    // Sort each child list deterministically by id
    for (const arr of byAfter.values()) {
      arr.sort((a, b) => a.id.localeCompare(b.id));
    }

    const result = [];
    const visited = new Set();

    // Deterministic depth-first traversal visiting all children of each node
    function traverse(current) {
      const children = byAfter.get(current) || [];
      for (const ch of children) {
        if (visited.has(ch.id)) continue;
        visited.add(ch.id);
        result.push(ch);
        traverse(ch.id);
      }
    }

    traverse('START');
    return result;
  }

  getText() {
    return this.getVisibleChars().map(n => n.char).join('');
  }

  applyOperation(op) {
    if (op.type === 'insert') {
      if (!this.chars.has(op.id)) {
        const node = new CharNode(op.id, op.char, op.afterId, op.userId);
        this.chars.set(op.id, node);
        addDebugLog(`REMOTE INSERT "${op.char}" from ${op.userId} (id ${op.id.substr(0,12)})`);
      }
    } else if (op.type === 'delete') {
      const node = this.chars.get(op.id);
      if (node && !node.deleted) {
        node.deleted = true;
        addDebugLog(`REMOTE DELETE id=${op.id.substr(0,12)} from ${op.userId}`);
      }
    }
  }

  applyRemoteOperations(ops) {
    // Avoid applying ops that match local pending ops (by id)
    ops.forEach(op => {
      const isPending = this.pendingOps.some(p => p.id === op.id);
      if (!isPending) this.applyOperation(op);
      else addDebugLog(`SKIP remote op (already pending) id=${op.id.substr(0,12)}`);
    });
  }
}

// ====== INITIALIZE DOC & UI ======
const doc = new CRDTDocument();
const editor = document.getElementById('editor');

function updateStats() {
  const text = doc.getText();
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  document.getElementById('charCount').textContent = text.length;
  document.getElementById('wordCount').textContent = words;
  document.getElementById('nodeCount').textContent = doc.chars.size;
  document.getElementById('pendingCount').textContent = doc.pendingOps.length;
}

// ====== ROBUST DIFF (prefix/suffix) ======
function findDiff(prev, curr) {
  // returns { start, removed, added }
  const prevLen = prev.length;
  const currLen = curr.length;
  let start = 0;

  while (start < prevLen && start < currLen && prev[start] === curr[start]) {
    start++;
  }

  let endPrev = prevLen - 1;
  let endCurr = currLen - 1;
  while (endPrev >= start && endCurr >= start && prev[endPrev] === curr[endCurr]) {
    endPrev--;
    endCurr--;
  }

  const removed = endPrev >= start ? prev.slice(start, endPrev + 1) : '';
  const added = endCurr >= start ? curr.slice(start, endCurr + 1) : '';

  return { start, removed, added };
}

// ====== INPUT HANDLER: use diff and apply ops in order ======
editor.addEventListener('input', () => {
  if (isUpdating) return;

  const currentText = editor.value;
  if (currentText === previousText) return;

  const diff = findDiff(previousText, currentText);
  const { start, removed, added } = diff;

  addDebugLog(`DIFF start=${start} removed="${removed}" added="${added}"`);

  // First handle deletions (remove count = removed.length)
  if (removed && removed.length > 0) {
    // delete repeatedly at position `start` for each removed char
    for (let i = 0; i < removed.length; i++) {
      doc.delete(start); // always delete the character currently at `start`
    }
    addDebugLog(`APPLY LOCAL DELETE count=${removed.length} at ${start}`);
  }

  // Then handle insertions (insert each char sequentially)
  if (added && added.length > 0) {
    for (let i = 0; i < added.length; i++) {
      doc.insert(start + i, added[i]);
    }
    addDebugLog(`APPLY LOCAL INSERT "${added}" at ${start}`);
  }

  // Update previousText to the current editor content (local changes reflected)
  previousText = currentText;
  previousCursor = editor.selectionStart;

  updateStats();
  // attempt immediate sync
  syncNow();
});

// ====== RENDER: map doc -> editor safely ======
function render() {
  if (isUpdating) return;
  const text = doc.getText();
  if (editor.value !== text) {
    isUpdating = true;
    // Try to keep cursor logically close: save offset from end, then restore similarly
    const oldCursor = editor.selectionStart;
    const oldLen = editor.value.length;
    const offsetFromEnd = oldLen - oldCursor;

    editor.value = text;

    // compute new cursor = newLen - offsetFromEnd (clamped)
    const newLen = text.length;
    let newCursor = Math.max(0, Math.min(newLen, newLen - offsetFromEnd));
    // if we had inserted locally recently, prefer previousCursor
    if (previousCursor <= newLen) newCursor = previousCursor;

    editor.setSelectionRange(newCursor, newCursor);
    previousCursor = newCursor;
    previousText = text;
    isUpdating = false;
  }
  updateStats();
  updateDebug();
}

// ====== SYNC WITH SIMPLE POLLING SERVER ======
async function syncWithServer() {
  const statusEl = document.getElementById('status');
  try {
    statusEl.textContent = 'Syncing...';
    statusEl.className = 'status syncing';

    // send pending ops snapshot
    const opsToSend = [...doc.pendingOps];
    if (opsToSend.length > 0) {
      await fetch('http://localhost:3000/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ops: opsToSend }),
      });
      // remove only the exact ops we sent
      doc.pendingOps = doc.pendingOps.filter(op => !opsToSend.includes(op));
    }

    // fetch remote ops since last index
    const res = await fetch(`http://localhost:3000/sync?since=${doc.lastSyncedIndex}`);
    const data = await res.json();
    if (data.operations && data.operations.length) {
      addDebugLog(`RECEIVED ${data.operations.length} remote ops`);
      doc.applyRemoteOperations(data.operations);
      doc.lastSyncedIndex = data.currentIndex;
      render();
    }

    statusEl.textContent = '✓ Synced';
    statusEl.className = 'status';
  } catch (err) {
    console.error('sync error', err);
    statusEl.textContent = '✗ Sync failed - will retry';
    statusEl.className = 'status error';
  }
}

function syncNow() { syncWithServer(); }

setInterval(syncWithServer, 1000);
syncWithServer();

// ====== BUTTONS & UTIL ======
function insertSampleText() {
  const samples = [
    'Hello from ' + USER_ID + '!\n',
    'The quick brown fox jumps over the lazy dog.\n',
    'CRDT = Conflict-free Replicated Data Type\n',
    'This text editor uses a linked-list CRDT.\n'
  ];
  const sample = samples[Math.floor(Math.random() * samples.length)];
  const position = editor.selectionStart;
  const before = editor.value.slice(0, position);
  const after = editor.value.slice(position);
  // apply to UI, then dispatch input to trigger diff+ops
  isUpdating = true;
  editor.value = before + sample + after;
  isUpdating = false;
  editor.dispatchEvent(new Event('input'));
}

function clearEditor() {
  if (!confirm('Clear the editor? This will delete all text.')) return;
  // delete until no visible chars
  while (doc.getVisibleChars().length > 0) {
    doc.delete(0);
  }
  previousText = '';
  render();
  syncNow();
}

async function resetServer() {
  if (!confirm('Reset server? This will clear all text for everyone.')) return;
  await fetch('http://localhost:3000/reset', { method: 'POST' });
  doc.chars.clear();
  doc.pendingOps = [];
  doc.lastSyncedIndex = 0;
  doc.clock = 0;
  previousText = '';
  render();
  syncWithServer();
}

window.addEventListener('load', () => {
  editor.focus();
  previousText = editor.value || '';
  updateStats();
  updateDebug();
});
