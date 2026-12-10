'use strict';
/* Strike Arena room server.
   Serves public/ and a WebSocket at /ws that mimics claude.ai's "room" capability:
   a lobby everyone shares plus named rooms, each with presence (per-player state) and events. */
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const app = express();
app.disable('x-powered-by');
app.get('/healthz', (req, res) => res.type('text/plain').send('ok'));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'], maxAge: '5m' }));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 });

const ROOM_RE = /^[a-z0-9_.-]{0,48}$/;
const TOPIC_RE = /^[a-z][a-z0-9_.-]{0,47}$/;
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const MAX_IN_ROOM = { '': 1000 };           // lobby
const MAX_IN_NAMED = 16;                    // game caps matches at 10; spare room for joiners that bounce
const MAX_ROOMS_PER_CLIENT = 4;

let seqN = 0;
const rooms = new Map();                    // name -> Map(id -> client)
const dirty = new Set();

function getRoom(name) { let r = rooms.get(name); if (!r) { r = new Map(); rooms.set(name, r); } return r; }
function safeSend(ws, obj) { if (ws.readyState === 1) { try { ws.send(JSON.stringify(obj)); } catch (e) { /* ignore */ } } }

function snapshot(name) {
  const r = rooms.get(name); if (!r) return [];
  return [...r.values()].map(c => ({ peer: c.id, seq: c.seqs.get(name), presence: c.pres.get(name) || {} }));
}
function flush() {
  for (const name of dirty) {
    const r = rooms.get(name); if (!r) continue;
    const msg = { t: 'peers', room: name, peers: snapshot(name) };
    for (const c of r.values()) safeSend(c.ws, msg);
  }
  dirty.clear();
}
setInterval(flush, 50);

function leave(c, name) {
  const r = rooms.get(name);
  if (r) { r.delete(c.id); if (!r.size) rooms.delete(name); else dirty.add(name); }
  c.joined.delete(name); c.pres.delete(name); c.seqs.delete(name);
}

function mergePresence(cur, patch) {
  const next = Object.assign({}, cur);
  for (const k of Object.keys(patch)) {
    if (!KEY_RE.test(k)) continue;
    if (patch[k] === null) delete next[k]; else next[k] = patch[k];
  }
  return Buffer.byteLength(JSON.stringify(next)) <= 4096 ? next : cur;
}

wss.on('connection', ws => {
  const c = { id: crypto.randomBytes(6).toString('hex'), ws, joined: new Set(), seqs: new Map(), pres: new Map(), tokens: 600, last: Date.now(), };
  safeSend(ws, { t: 'hello', id: c.id });

  ws.on('message', raw => {
    const now = Date.now();
    c.tokens = Math.min(600, c.tokens + (now - c.last) * 0.3); c.last = now;   // ~120 msgs/s sustained
    if (--c.tokens < 0) return;
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m !== 'object' || typeof m.room !== 'string' || !ROOM_RE.test(m.room)) return;
    const name = m.room;

    if (m.t === 'join') {
      if (!c.joined.has(name)) {
        if (c.joined.size >= MAX_ROOMS_PER_CLIENT + 1) return;
        const r = getRoom(name);
        if (r.size >= (name === '' ? MAX_IN_ROOM[''] : MAX_IN_NAMED)) { safeSend(ws, { t: 'full', room: name }); return; }
        r.set(c.id, c); c.joined.add(name); c.seqs.set(name, ++seqN);
      }
      if (m.presence && typeof m.presence === 'object' && !Array.isArray(m.presence)) c.pres.set(name, mergePresence({}, m.presence));
      safeSend(ws, { t: 'joined', room: name });
      dirty.add(name);
    } else if (m.t === 'leave') {
      if (c.joined.has(name)) leave(c, name);
    } else if (m.t === 'pres') {
      if (!c.joined.has(name) || !m.patch || typeof m.patch !== 'object' || Array.isArray(m.patch)) return;
      c.pres.set(name, mergePresence(c.pres.get(name) || {}, m.patch));
      dirty.add(name);
    } else if (m.t === 'emit') {
      if (!c.joined.has(name) || typeof m.topic !== 'string' || !TOPIC_RE.test(m.topic)) return;
      if (m.data !== undefined && Buffer.byteLength(JSON.stringify(m.data)) > 4096) return;
      const r = rooms.get(name); if (!r) return;
      const msg = { t: 'ev', room: name, topic: m.topic, data: m.data, from: c.id };
      for (const o of r.values()) safeSend(o.ws, msg);
    }
  });

  ws.on('close', () => { for (const name of [...c.joined]) leave(c, name); });
  ws.on('error', () => { try { ws.terminate(); } catch (e) { /* ignore */ } });
});

// heartbeat: drop dead sockets
const hb = setInterval(() => {
  wss.clients.forEach(ws => { if (ws.isAlive === false) return ws.terminate(); ws.isAlive = false; try { ws.ping(); } catch (e) { /* ignore */ } });
}, 30000);
wss.on('connection', ws => { ws.isAlive = true; ws.on('pong', () => { ws.isAlive = true; }); });
wss.on('close', () => clearInterval(hb));

server.listen(PORT, () => console.log('Strike Arena listening on :' + PORT));
