const express = require('express');
const cors = require('cors');
const app = express();

app.use(cors());
app.use(express.json());
app.use(express.static('public'));

// Store all character operations
let operations = [];

// Get operations since index
app.get('/sync', (req, res) => {
  const since = parseInt(req.query.since) || 0;
  const newOps = operations.slice(since);

  res.json({
    operations: newOps,
    currentIndex: operations.length
  });
});

// Add new operations
app.post('/sync', (req, res) => {
  const { ops } = req.body;

  ops.forEach(op => {
    operations.push(op);
  });

  res.json({
    success: true,
    currentIndex: operations.length
  });
});

// Reset for testing
app.post('/reset', (req, res) => {
  operations = [];
  res.json({ success: true });
});

const PORT = 3000;
app.listen(PORT, () => {
  console.log(`CRDT Text Editor running on http://localhost:${PORT}`);
  console.log(`Open multiple browser windows to test collaboration!`);
});

// Generate unique user ID and color
const USER_ID = 'user-' + Math.random().toString(36).substr(2, 9);
const USER_COLOR = '#' + Math.floor(Math.random()*16777215).toString(16);
document.getElementById('userId').textContent = USER_ID;

// Debug flag
let showDebug = false;
const debugLog = [];

function addDebugLog(message) {
  debugLog.unshift(`[${new Date().toLocaleTimeString()}] ${message}`);
  if (debugLog.length > 20) debugLog.pop();
}

// CRDT Character Node
class CharNode {
  constructor(id, char, afterId, userId) {
    this.id = id;
    this.char = char;
    this.afterId = afterId;
    this.deleted = false;
    this.userId = userId;
  }
}

// CRDT Text Document
class CRDTDocument {
  constructor() {
    this.chars = new Map();
    this.pendingOps = [];
    this.lastSyncedIndex = 0;
    this.clock = 0;
  }

  insert(position, char) {
    const afterId = this.getIdAtPosition(position - 1);
    
    this.clock++;
    const id = `${USER_ID}-${this.clock}-${Date.now()}`;
    
    const node = new CharNode(id, char, afterId, USER_ID);
    this.chars.set(id, node);
    
    const op = {
      type: 'insert',
      id: id,
      char: char,
      afterId: afterId,
      userId: USER_ID,
      clock: this.clock
    };
    
    this.pendingOps.push(op);
    addDebugLog(`INSERT "${char}" at pos ${position} (after ${afterId ? afterId.substr(0, 15) + '...' : 'START'})`);
    
    return op;
  }

  delete(position) {
    const id = this.getIdAtPosition(position);
    if (!id) return null;
    
    const node = this.chars.get(id);
    if (!node || node.deleted) return null;
    
    node.deleted = true;
    
    const op = {
      type: 'delete',
      id: id,
      userId: USER_ID
    };
    
    this.pendingOps.push(op);
    addDebugLog(`DELETE char at pos ${position} (id: ${id.substr(0, 15)}...)`);
    
    return op;
  }

  getIdAtPosition(position) {
    if (position < 0) return null;
    
    const visible = this.getVisibleChars();
    if (position >= visible.length) return visible[visible.length - 1]?.id || null;
    
    return visible[position]?.id || null;
  }

  getVisibleChars() {
    const chars = Array.from(this.chars.values())
      .filter(node => !node.deleted);
    
    return this.sortByLinks(chars);
  }

  sortByLinks(chars) {
    const result = [];
    const byAfterId = new Map();
    
    chars.forEach(char => {
      const key = char.afterId || 'START';
      if (!byAfterId.has(key)) {
        byAfterId.set(key, []);
      }
      byAfterId.get(key).push(char);
    });
    
    let current = 'START';
    const visited = new Set();
    
    while (byAfterId.has(current)) {
      const nexts = byAfterId.get(current);
      nexts.sort((a, b) => a.id.localeCompare(b.id));
      
      for (const char of nexts) {
        if (!visited.has(char.id)) {
          result.push(char);
          visited.add(char.id);
          current = char.id;
          break;
        }
      }
      
      if (nexts.every(n => visited.has(n.id))) {
        break;
      }
    }
    
    return result;
  }

  getText() {
    return this.getVisibleChars()
      .map(node => node.char)
      .join('');
  }

  applyOperation(op) {
    if (op.type === 'insert') {
      if (!this.chars.has(op.id)) {
        const node = new CharNode(op.id, op.char, op.afterId, op.userId);
        this.chars.set(op.id, node);
        addDebugLog(`REMOTE INSERT "${op.char}" from ${op.userId.substr(0, 10)}`);
      }
    } else if (op.type === 'delete') {
      const node = this.chars.get(op.id);
      if (node) {
        node.deleted = true;
        addDebugLog(`REMOTE DELETE from ${op.userId.substr(0, 10)}`);
      }
    }
  }

  applyRemoteOperations(ops) {
    ops.forEach(op => {
      const isPending = this.pendingOps.some(
        pending => pending.id === op.id
      );
      
      if (!isPending) {
        this.applyOperation(op);
      }
    });
  }
}

// Initialize
const doc = new CRDTDocument();
const editor = document.getElementById('editor');

let isUpdating = false;
let previousText = '';
let previousCursorPosition = 0;

// Handle text input
editor.addEventListener('input', (e) => {
  if (isUpdating) return;
  
  const currentText = editor.value;
  const currentCursor = editor.selectionStart;
  
  if (currentText === previousText) return;
  
  // Handle inserts
  if (currentText.length > previousText.length) {
    const insertedChar = currentText.charAt(currentCursor - 1);
    doc.insert(currentCursor - 1, insertedChar);
  } 
  // Handle deletes
  else if (currentText.length < previousText.length) {
    doc.delete(currentCursor);
  }
  
  previousText = currentText;
  previousCursorPosition = currentCursor;
  
  syncNow();
  updateStats();
});

function render() {
  if (isUpdating) return;
  
  const text = doc.getText();
  
  if (editor.value !== text) {
    isUpdating = true;
    const cursorPosition = editor.selectionStart;
    editor.value = text;
    editor.setSelectionRange(cursorPosition, cursorPosition);
    previousText = text;
    previousCursorPosition = cursorPosition;
    isUpdating = false;
  }
  
  updateStats();
  updateDebug();
}

function updateStats() {
  const text = doc.getText();
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  
  document.getElementById('charCount').textContent = text.length;
  document.getElementById('wordCount').textContent = words;
  document.getElementById('nodeCount').textContent = doc.chars.size;
  document.getElementById('pendingCount').textContent = doc.pendingOps.length;
}

function updateDebug() {
  const debugDiv = document.getElementById('debug');
  const debugLogDiv = document.getElementById('debugLog');
  
  debugDiv.style.display = showDebug ? 'block' : 'none';
  
  if (showDebug) {
    debugLogDiv.innerHTML = debugLog
      .map(log => `<div class="debug-entry">${escapeHtml(log)}</div>`)
      .join('');
  }
}

async function syncWithServer() {
  const status = document.getElementById('status');
  
  try {
    status.textContent = 'Syncing...';
    status.className = 'status syncing';
    
    const opsToSend = [...doc.pendingOps];
    
    if (opsToSend.length > 0) {
      await fetch('http://localhost:3000/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ops: opsToSend })
      });
      
      doc.pendingOps = doc.pendingOps.filter(
        op => !opsToSend.includes(op)
      );
    }
    
    const response = await fetch(
      `http://localhost:3000/sync?since=${doc.lastSyncedIndex}`
    );
    const data = await response.json();
    
    if (data.operations.length > 0) {
      doc.applyRemoteOperations(data.operations);
      doc.lastSyncedIndex = data.currentIndex;
      render();
    }
    
    status.textContent = `✓ Synced`;
    status.className = 'status';
    
  } catch (error) {
    console.error('Sync error:', error);
    status.textContent = '✗ Sync failed - will retry';
    status.className = 'status error';
  }
}

function syncNow() {
  syncWithServer();
}

setInterval(syncWithServer, 1000);
syncWithServer();

function insertSampleText() {
  const samples = [
    'Hello from ' + USER_ID + '!\n',
    'The quick brown fox jumps over the lazy dog.\n',
    'CRDT = Conflict-free Replicated Data Type\n',
    'This text editor uses a linked-list CRDT.\n'
  ];
  
  const sample = samples[Math.floor(Math.random() * samples.length)];
  const position = editor.selectionStart;
  
  const before = editor.value.substring(0, position);
  const after = editor.value.substring(position);
  
  editor.value = before + sample + after;
  editor.dispatchEvent(new Event('input'));
}

function clearEditor() {
  if (confirm('Clear the editor? This will delete all text.')) {
    const text = doc.getText();
    for (let i = 0; i < text.length; i++) {
      doc.delete(0);
    }
    syncNow();
    render();
  }
}

async function resetServer() {
  if (confirm('Reset server? This will clear all text for everyone.')) {
    await fetch('http://localhost:3000/reset', { method: 'POST' });
    doc.chars.clear();
    doc.pendingOps = [];
    doc.lastSyncedIndex = 0;
    doc.clock = 0;
    previousText = '';
    previousCursorPosition = 0;
    render();
    syncWithServer();
  }
}

function toggleDebug() {
  showDebug = !showDebug;
  updateDebug();
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

window.addEventListener('load', () => {
  editor.focus();
  updateStats();
});