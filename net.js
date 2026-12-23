// WebRTC replacement for server.js. HostSocket and PhoneSocket look like a WebSocket to the
// game pages, so the game code is almost identical to the WebSocket version.
const PREFIX = 'snowgame-', MAX_PLAYERS = 8, GRACE_MS = 20000, SILENCE_MS = 6000, CONNECT_MS = 15000;

// ---- TV side: does the jobs server.js used to do (slots, player limit, rejoining) ----
class HostSocket {
  constructor() {
    this.readyState = 1;
    this.players = new Map();          // id -> {id, slot, name, token, conn, timer}
    this.nextId = 1;
    this.onroom = this.onproblem = () => {};
    let saved = null; try { saved = sessionStorage.getItem('sb-room'); } catch {}
    this.open(saved || HostSocket.newCode(), saved ? 4 : 0);
    addEventListener('pagehide', () => this.peer.destroy());
  }
  static newCode() {
    const abc = 'BCDFGHJKLMNPQRSTVWXZ';  // no vowels, so no accidental words
    return Array.from(crypto.getRandomValues(new Uint32Array(5)), n => abc[n % abc.length]).join('');
  }
  close() {                            // leave the room for good
    this.closed = true; this.readyState = 3; this.onmessage = null; this.peer.destroy();
  }
  open(code, retries) {
    if (this.closed) return;           // a retry that was still waiting
    const peer = this.peer = new Peer(PREFIX + code, window.PEER_OPTIONS);
    peer.on('open', () => { try { sessionStorage.setItem('sb-room', code); } catch {} this.onroom(code); });
    peer.on('connection', c => this.accept(c));
    peer.on('disconnected', () => {      // introduction service dropped; running games are unaffected
      if (!peer.destroyed) setTimeout(() => { if (!peer.destroyed && peer.disconnected) peer.reconnect(); }, 3000);
    });
    peer.on('error', e => {
      console.warn('PeerJS:', e.type, e.message);
      if (e.type === 'unavailable-id') {  // code still reserved by the page before a refresh, or taken
        peer.destroy();
        setTimeout(() => this.open(retries > 0 ? code : HostSocket.newCode(), retries - 1), retries > 0 ? 1500 : 0);
      } else if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(e.type)) {
        this.onproblem("Can't reach the introduction service. New phones can't join right now.");
        if (!peer.open && !peer.destroyed && !peer.disconnected) { peer.destroy(); setTimeout(() => this.open(code, retries), 4000); }
      } else if (e.type === 'browser-incompatible') this.onproblem("This browser doesn't support WebRTC.");
    });
  }
  emit(m) { this.onmessage && this.onmessage({ data: JSON.stringify(m) }); }
  accept(conn) {
    let me = null, seen = Date.now(), gone = false;
    const drop = () => {
      if (gone) return; gone = true; clearInterval(watch); conn.close();
      if (!me || me.conn !== conn) return;
      const p = me; p.conn = null; this.emit({ t: 'off', id: p.id });
      p.timer = setTimeout(() => { this.players.delete(p.id); this.emit({ t: 'leave', id: p.id }); }, GRACE_MS);
    };
    const watch = setInterval(() => { if (Date.now() - seen > (conn.open ? SILENCE_MS : CONNECT_MS * 2)) drop(); }, 1000);
    conn.on('close', drop); conn.on('error', drop);
    conn.on('data', m => {
      if (gone || !m || typeof m !== 'object') return;
      seen = Date.now();
      if (m.t === '_ping') { conn.send({ t: '_pong', at: m.at }); return; }
      if (m.t === 'join') me = this.join(conn, m) || me;
      else if (me && me.conn === conn) this.emit({ t: 'm', id: me.id, m });
    });
  }
  join(conn, m) {
    const token = String(m.token || '').slice(0, 64); if (!token) return null;
    const name = String(m.name || '').replace(/\s+/g, ' ').trim().slice(0, 12) || 'Player';
    let p = [...this.players.values()].find(x => x.token === token);
    if (p) {
      clearTimeout(p.timer);
      if (p.conn && p.conn !== conn) { const old = p.conn; p.conn = null; old.send({ t: 'replaced' }); setTimeout(() => old.close(), 300); }
    } else {
      const used = new Set([...this.players.values()].map(x => x.slot));
      const slot = [...Array(MAX_PLAYERS).keys()].find(i => !used.has(i));
      if (slot === undefined) { conn.send({ t: 'full' }); return null; }
      p = { id: this.nextId++, slot, token }; this.players.set(p.id, p);
    }
    p.conn = conn; p.name = name;
    conn.send({ t: 'joined', slot: p.slot, tv: true });
    this.emit({ t: 'join', id: p.id, slot: p.slot, name });
    return p;
  }
  send(text) {
    const m = JSON.parse(text);
    if (m.t === 'to') { const c = this.players.get(m.id)?.conn; if (c && c.open) c.send(m.m); }
    else if (m.t === 'all') for (const p of this.players.values()) if (p.conn && p.conn.open) p.conn.send(m.m);
  }
}

// ---- Phone side ----
class PhoneSocket {
  constructor(room) {
    this.readyState = 0; this.reason = ''; this.onstats = () => {};
    this.peer = new Peer(window.PEER_OPTIONS);
    this.timer = setTimeout(() => this.fail(this.introduced
      ? "Found the game, but this network blocks the connection. Join the same Wi-Fi as the TV."
      : "Can't reach the introduction service. Check this phone's internet."), CONNECT_MS);
    this.peer.on('open', () => {
      this.introduced = true;
      const c = this.conn = this.peer.connect(PREFIX + room, { reliable: true, serialization: 'json' });
      c.on('open', () => {
        clearTimeout(this.timer); this.readyState = 1; this.seen = Date.now(); this.onopen && this.onopen();
        this.beat = setInterval(() => {
          if (Date.now() - this.seen > SILENCE_MS) return this.fail('Connection lost. Reconnecting...');
          if (c.open) c.send({ t: '_ping', at: performance.now() });
        }, 1000);
      });
      c.on('data', m => {
        this.seen = Date.now();
        if (m.t === '_pong') this.stats(performance.now() - m.at);
        else this.onmessage && this.onmessage({ data: JSON.stringify(m) });
      });
      c.on('close', () => this.fail('Connection lost. Reconnecting...'));
      c.on('error', () => this.fail('Connection lost. Reconnecting...'));
    });
    this.peer.on('error', e => {
      if (e.type === 'peer-unavailable') this.fail(`No game found with code ${room}. Is it still open on the TV?`);
      else if (e.type === 'browser-incompatible') this.fail("This browser doesn't support WebRTC.");
      else if (this.readyState !== 1) this.fail("Can't reach the introduction service. Trying again...");
    });
  }
  async stats(ms) {
    this.ms = this.ms ? this.ms * .7 + ms * .3 : ms;
    let how = '';
    try {
      const all = await this.conn.peerConnection.getStats(); let pair;
      all.forEach(r => { if (r.type === 'transport' && r.selectedCandidatePairId) pair = all.get(r.selectedCandidatePairId); });
      if (!pair) all.forEach(r => { if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') pair = r; });
      if (pair) how = [pair.localCandidateId, pair.remoteCandidateId].some(i => all.get(i)?.candidateType === 'relay') ? 'through a relay' : 'directly';
    } catch {}
    this.onstats(`Connected ${how || 'by WebRTC'}, ${Math.round(this.ms)} ms`);
  }
  send(text) { if (this.conn && this.conn.open) this.conn.send(JSON.parse(text)); }
  fail(reason) { this.reason = reason; this.close(); }
  close() {
    if (this.readyState === 3) return; this.readyState = 3;
    clearTimeout(this.timer); clearInterval(this.beat);
    this.peer.destroy(); this.onclose && this.onclose();
  }
}
