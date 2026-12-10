/* Standalone replacement for claude.ai's `room` capability, backed by the WebSocket server (/ws).
   Gives the game the same API: lobby + named rooms, presence, events. db/user are unavailable
   (the game falls back to localStorage for saves). */
(function () {
  'use strict';
  const url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
  let ws = null, myId = null, open = false, tries = 0;
  const rooms = new Map();            // name -> Room state
  const connCbs = new Set();
  const queue = [];

  function sendRaw(o) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); else queue.push(o);
  }
  function fire(set, ...a) { set.forEach(f => { try { f(...a); } catch (e) { console.error(e); } }); }
  function setOpen(v) { if (open !== v) { open = v; fire(connCbs, v); rooms.forEach(r => fire(r.conn, v)); } }

  function connect() {
    ws = new WebSocket(url);
    ws.onopen = () => {
      tries = 0;
      rooms.forEach(r => { if (r.wanted) ws.send(JSON.stringify({ t: 'join', room: r.name, presence: r.pres })); });
      while (queue.length) ws.send(JSON.stringify(queue.shift()));
    };
    ws.onmessage = ev => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.t === 'hello') { myId = m.id; setOpen(true); return; }
      const r = rooms.get(m.room); if (!r) return;
      if (m.t === 'joined') { r.joined = true; }
      else if (m.t === 'full') { r.wanted = false; if (r.fail) { r.fail({ code: 'full', message: 'Room is full' }); r.fail = null; } }
      else if (m.t === 'peers') {
        r.list = m.peers.map(p => ({ peer: p.peer, seq: p.seq, by: null, isMe: p.peer === myId, sameTab: p.peer === myId, kind: 'viewer', guest: false, presence: p.presence || {}, updatedAt: Date.now() }));
        if (r.ok) { r.ok(r.api); r.ok = null; r.fail = null; }
        fire(r.peersCbs, r.list.slice());
      } else if (m.t === 'ev') {
        const h = r.handlers.get(m.topic);
        if (h) fire(h, { topic: m.topic, data: m.data, peer: m.from, by: null, isMe: m.from === myId, sameTab: m.from === myId, kind: 'viewer', guest: false });
      }
    };
    ws.onclose = () => {
      setOpen(false);
      rooms.forEach(r => { r.joined = false; });
      setTimeout(connect, Math.min(8000, 500 * Math.pow(1.6, tries++)));
    };
    ws.onerror = () => { try { ws.close(); } catch (e) { /* ignore */ } };
  }

  function makeRoom(name) {
    let r = rooms.get(name);
    if (r) return r;
    r = { name, wanted: false, joined: false, pres: {}, list: [], peersCbs: new Set(), handlers: new Map(), conn: new Set(), ok: null, fail: null };
    const api = {
      get connected() { return open && r.joined; },
      peers: () => r.list.slice(),
      onPeers(fn, errFn) { r.peersCbs.add(fn); try { fn(r.list.slice()); } catch (e) { /* ignore */ } return () => r.peersCbs.delete(fn); },
      onConnection(fn) { r.conn.add(fn); return () => r.conn.delete(fn); },
      presence(patch) {
        for (const k of Object.keys(patch || {})) { if (patch[k] === null) delete r.pres[k]; else r.pres[k] = patch[k]; }
        sendRaw({ t: 'pres', room: name, patch });
        return Promise.resolve();
      },
      emit(topic, data) { sendRaw({ t: 'emit', room: name, topic, data }); return Promise.resolve(); },
      on(topic, fn) {
        let s = r.handlers.get(topic); if (!s) r.handlers.set(topic, s = new Set());
        s.add(fn); return () => s.delete(fn);
      },
      leave() {
        r.wanted = false; r.joined = false; r.list = [];
        sendRaw({ t: 'leave', room: name });
        rooms.delete(name);
        return Promise.resolve();
      }
    };
    r.api = api;
    rooms.set(name, r);
    return r;
  }

  function joinRoom(name) {
    const r = makeRoom(name);
    return new Promise((ok, fail) => {
      r.ok = ok; r.fail = fail; r.wanted = true;
      sendRaw({ t: 'join', room: name, presence: r.pres });
    });
  }

  // The lobby is the unnamed room '' that every visitor shares.
  let lobbyApi = null;
  function lobby() {
    if (lobbyApi) return lobbyApi;
    const r = makeRoom('');
    r.wanted = true;
    sendRaw({ t: 'join', room: '', presence: {} });
    const base = r.api;
    lobbyApi = Object.assign({}, base, {
      connected: () => open && r.joined,
      join: name => joinRoom(String(name)),
      onConnection(fn) { connCbs.add(fn); return () => connCbs.delete(fn); }
    });
    return lobbyApi;
  }

  window.claude = {
    use: async name => (name === 'room' ? lobby() : null)
  };
  connect();
})();
