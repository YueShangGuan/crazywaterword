// The appstore OAuth callback only accepts a device that is online on the
// subscription channel. Wire fields and timing follow YYB-Go-Enhanced v0.3.23
// (709c4df), internal/qr/appstore_device.go and appstore_subscription.go.
import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import tls from 'node:tls';
import { abortError, throwIfAborted } from './http.mjs';

export const APPSTORE_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0 CefView/1.0 (Windows; en-us) YYBAppClient/5.10.7600.6722 Safari/537.36';
export const APPSTORE_REFERER = 'https://open.weixin.qq.com/';
export const APPSTORE_QIMEI36 = '40c13e04ccc4ffd286e095a9300015718618';

const HOST = 'yybadaccessuse.3g.qq.com';
const PATH = '/pcyyb/subscribe';
const WEBSOCKET_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME_BYTES = 1 << 20;
const genericFailure = '微信设备连接失败，请稍后重试';

function timeoutError() {
  const error = Error('微信设备连接超时，请稍后重试');
  error.name = 'TimeoutError';
  return error;
}

function safeError(error) {
  if (error?.name === 'AbortError') return abortError();
  if (error?.name === 'TimeoutError') return timeoutError();
  const message = typeof error?.message === 'string' ? error.message : '';
  return Error(message.startsWith('微信设备') ? message : genericFailure);
}

function newGuid() {
  const bytes = randomBytes(16);
  bytes[6] = bytes[6] & 0x0f | 0x40;
  bytes[8] = bytes[8] & 0x3f | 0x80;
  return bytes.toString('hex');
}

function encodeFrame(opcode, value) {
  const body = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
  const mask = randomBytes(4);
  let head;
  if (body.length < 126) head = Buffer.from([0x80 | opcode, 0x80 | body.length]);
  else if (body.length <= 0xffff) {
    head = Buffer.alloc(4);
    head[0] = 0x80 | opcode; head[1] = 0xfe; head.writeUInt16BE(body.length, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode; head[1] = 0xff; head.writeBigUInt64BE(BigInt(body.length), 2);
  }
  const masked = Buffer.allocUnsafe(body.length);
  for (let index = 0; index < body.length; index++) masked[index] = body[index] ^ mask[index & 3];
  return Buffer.concat([head, mask, masked]);
}

function frameReader(onFrame, onError) {
  let pending = Buffer.alloc(0);
  return chunk => {
    pending = pending.length ? Buffer.concat([pending, chunk]) : Buffer.from(chunk);
    for (;;) {
      if (pending.length < 2) return;
      const opcode = pending[0] & 0x0f, masked = (pending[1] & 0x80) !== 0;
      let length = pending[1] & 0x7f, offset = 2;
      if (length === 126) {
        if (pending.length < 4) return;
        length = pending.readUInt16BE(2); offset = 4;
      } else if (length === 127) {
        if (pending.length < 10) return;
        const size = pending.readBigUInt64BE(2);
        if (size > BigInt(MAX_FRAME_BYTES)) return onError();
        length = Number(size); offset = 10;
      }
      if (length > MAX_FRAME_BYTES) return onError();
      if (masked) {
        if (pending.length < offset + 4) return;
        offset += 4;
      }
      if (pending.length < offset + length) return;
      let payload = pending.subarray(offset, offset + length);
      if (masked) {
        const mask = pending.subarray(offset - 4, offset);
        payload = Buffer.from(payload);
        for (let index = 0; index < payload.length; index++) payload[index] ^= mask[index & 3];
      }
      pending = pending.subarray(offset + length);
      onFrame(opcode, payload);
      if (!pending.length) return;
    }
  };
}

// Same public client attributes the reference sends after each heartbeat.
function attributeFrame(guid, qimei36, now) {
  const ts = Math.floor(now() / 1000) || 1;
  return JSON.stringify({
    attr: {
      env_info: {
        abox_version: '5.10.1399.1196', androws_version: '5.10.7600.6722', architecture: 'x64',
        architecture_machine: 'x64', client_type: 0, cpu_core_number: 8, cpu_model: 'Intel(R) Core(TM) i7 CPU',
        cpu_vendor: 'GenuineIntel', directx_version: '', graphics_model: '', graphics_vendor: '', guid,
        hyperv_env_state: 0, hyperv_fix_reboot_state: -2, hyperv_state: 0, image_version: '5.10.7600.2878',
        is_auto_pre_download: 1, is_open_market: 1, is_support_hyperv: 1, locale: 'zh-CN', login_openid: '',
        login_type: '', main_version: '5.10.76.60', max_disk_size: 0, media_channel: '2100100012', oem_type: 0,
        physical_cpu_core_number: 8, physical_memory: 16, qimei: qimei36, region: 'CN',
        system_version: '10.0.26300', vt_state: 1, yyb_install_time: ts, yyb_open_time: ts,
      },
      ext_info: { cmd_attr: '{"window_status":"1"}' }, installed_game_list: [], running_game_list: [],
    },
    guid, type: 5,
  });
}

function waitForEvent(emitter, event, signal) {
  return new Promise((resolve, reject) => {
    const failure = reason => reason?.name === 'TimeoutError' ? timeoutError() : abortError();
    if (signal?.aborted) { reject(failure(signal.reason)); return; }
    const cleanup = () => {
      emitter.off(event, onEvent); emitter.off('failure', onFailure); signal?.removeEventListener('abort', onAbort);
    };
    const onEvent = value => { cleanup(); resolve(value); };
    const onFailure = error => { cleanup(); reject(error); };
    const onAbort = () => { cleanup(); reject(failure(signal.reason)); };
    emitter.once(event, onEvent); emitter.once('failure', onFailure);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function handshakeIsValid(head, key) {
  const lines = head.split('\r\n');
  if (!/^HTTP\/1\.[01] 101(?: |$)/.test(lines[0])) return false;
  const expected = createHash('sha1').update(key + WEBSOCKET_GUID).digest('base64');
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(':');
    if (colon < 0 || line.slice(0, colon).trim().toLowerCase() !== 'sec-websocket-accept') continue;
    return line.slice(colon + 1).trim().toLowerCase() === expected.toLowerCase();
  }
  return false;
}

function defaultConnect() {
  return tls.connect({ host: HOST, port: 443, servername: HOST, ALPNProtocols: ['http/1.1'] });
}

function openSubscription({ guid, qimei36, connect, signal, timeoutMs, pingIntervalMs, pongTimeoutMs, now }) {
  const emitter = new EventEmitter();
  const closed = new Promise(resolve => { emitter.once('closed', resolve); });
  let socket = null, dead = false, detachAbort = () => {};
  let heartbeatTimer = null, handshakeDone = false, handshakeKey = '', headerBytes = Buffer.alloc(0);

  function terminate(error) {
    if (dead) return;
    dead = true;
    detachAbort();
    clearTimeout(heartbeatTimer); heartbeatTimer = null;
    try { socket?.destroy(); } catch { /* The connection is already gone. */ }
    emitter.emit('failure', safeError(error));
    emitter.emit('closed');
  }

  const readFrames = frameReader((opcode, payload) => {
    if (opcode === 0x9) {
      try { socket.write(encodeFrame(0xA, payload)); } catch { terminate(Error(genericFailure)); }
    } else if (opcode === 0xA) {
      emitter.emit('pong');
    } else if (opcode === 0x1) {
      let message = null;
      try { message = JSON.parse(payload.toString('utf8')); } catch { /* Ignore unrelated pushes. */ }
      if (message && typeof message === 'object' && Number.isInteger(message.Ret)) {
        if (message.Ret === 0) emitter.emit('registered');
        else terminate(Error('微信设备登记被拒绝，请稍后重试'));
      }
    } else if (opcode === 0x8) {
      terminate(Error('微信设备连接已中断，请稍后重试'));
    }
  }, () => terminate(Error(genericFailure)));

  function onData(chunk) {
    if (dead) return;
    try {
      if (handshakeDone) { readFrames(chunk); return; }
      headerBytes = headerBytes.length ? Buffer.concat([headerBytes, chunk]) : Buffer.from(chunk);
      if (headerBytes.length > 16384) { terminate(Error(genericFailure)); return; }
      const end = headerBytes.indexOf('\r\n\r\n');
      if (end < 0) return;
      const head = headerBytes.subarray(0, end).toString('latin1');
      const rest = headerBytes.subarray(end + 4);
      headerBytes = Buffer.alloc(0);
      if (!handshakeIsValid(head, handshakeKey)) { terminate(Error(genericFailure)); return; }
      handshakeDone = true;
      emitter.emit('handshake');
      if (rest.length) readFrames(rest);
    } catch {
      terminate(Error(genericFailure));
    }
  }

  function heartbeat() {
    socket.write(encodeFrame(0x9, JSON.stringify({ guid, type: 2 })));
    socket.write(encodeFrame(0x1, attributeFrame(guid, qimei36, now)));
  }

  function scheduleHeartbeat() {
    if (dead) return;
    heartbeatTimer = setTimeout(async () => {
      heartbeatTimer = null;
      if (dead) return;
      try {
        heartbeat();
        await waitForEvent(emitter, 'pong', AbortSignal.any([signal, AbortSignal.timeout(pongTimeoutMs)]));
        scheduleHeartbeat();
      } catch (error) { terminate(error); }
    }, pingIntervalMs);
    heartbeatTimer.unref?.();
  }

  async function start() {
    throwIfAborted(signal);
    const onAbort = () => terminate(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    detachAbort = () => signal.removeEventListener('abort', onAbort);
    try {
      socket = connect();
      if (!socket || typeof socket.on !== 'function' || typeof socket.write !== 'function') throw Error(genericFailure);
      socket.on('error', () => terminate(Error(genericFailure)));
      socket.on('close', () => terminate(Error('微信设备连接已中断，请稍后重试')));
      socket.on('data', onData);
      socket.once(socket.encrypted ? 'secureConnect' : 'connect', () => emitter.emit('connected'));
      await waitForEvent(emitter, 'connected', AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]));
      handshakeKey = randomBytes(16).toString('base64');
      socket.write('GET ' + PATH + ' HTTP/1.1\r\nHost: ' + HOST + '\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
        + 'Sec-WebSocket-Key: ' + handshakeKey + '\r\nSec-WebSocket-Version: 13\r\nUser-Agent: ' + APPSTORE_USER_AGENT + '\r\n\r\n');
      await waitForEvent(emitter, 'handshake', AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]));
      socket.write(encodeFrame(0x1, JSON.stringify({ guid, type: 1, qimei36 })));
      await waitForEvent(emitter, 'registered', AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]));
      heartbeat();
      await waitForEvent(emitter, 'pong', AbortSignal.any([signal, AbortSignal.timeout(pongTimeoutMs)]));
      scheduleHeartbeat();
      return { closed, close() { terminate(abortError()); } };
    } catch (error) {
      const failure = safeError(error);
      terminate(failure);
      throw failure;
    }
  }

  return start();
}

// Registers a fresh appstore device before the QR is created and keeps its
// subscription online (re-registering after drops) until the scan session ends.
export async function createAppstoreDevice({
  signal, now = Date.now, connect = defaultConnect, timeoutMs = 15000, pingIntervalMs = 300000,
  pongTimeoutMs = 15000, retryDelayMs = 300, reconnectDelayMs = 1000,
} = {}) {
  throwIfAborted(signal);
  for (const value of [timeoutMs, pingIntervalMs, pongTimeoutMs, retryDelayMs, reconnectDelayMs]) {
    if (!Number.isFinite(value) || value <= 0) throw Error('微信设备登记参数无效');
  }
  const guid = newGuid(), qimei36 = APPSTORE_QIMEI36;
  const controller = new AbortController();
  let closed = false, connected = false, everReady = false, current = null, reconnectWait = reconnectDelayMs;
  const waiters = new Set();
  let settleReady, settleFailed;
  const firstReady = new Promise((resolve, reject) => { settleReady = resolve; settleFailed = reject; });
  firstReady.catch(() => { /* Only the returned promise reports startup failure. */ });

  function onExternalAbort() { close(); }
  function close() {
    if (closed) return;
    closed = true; connected = false;
    controller.abort(abortError());
    current?.close(); current = null;
    signal?.removeEventListener('abort', onExternalAbort);
    if (!everReady) settleFailed(abortError());
    for (const waiter of waiters) waiter.reject(abortError());
    waiters.clear();
  }
  signal?.addEventListener('abort', onExternalAbort, { once: true });

  function markConnected() {
    connected = true; everReady = true; reconnectWait = reconnectDelayMs;
    settleReady();
    for (const waiter of waiters) waiter.resolve();
    waiters.clear();
  }

  (async () => {
    let attempts = 0;
    while (!closed) {
      let subscription;
      try {
        subscription = await openSubscription({ guid, qimei36, connect, signal: controller.signal, timeoutMs,
          pingIntervalMs, pongTimeoutMs, now });
      } catch (error) {
        if (closed) return;
        if (!everReady && ++attempts >= 2) { closed = true; settleFailed(safeError(error)); return; }
        try { await delay(everReady ? reconnectWait : retryDelayMs, undefined, { signal: controller.signal }); }
        catch { return; }
        if (everReady) reconnectWait = Math.min(reconnectWait * 2, 30000);
        continue;
      }
      if (closed) { subscription.close(); return; }
      current = subscription;
      markConnected();
      await subscription.closed;
      if (current === subscription) current = null;
      connected = false;
      if (closed) return;
      try { await delay(reconnectWait, undefined, { signal: controller.signal }); } catch { return; }
      reconnectWait = Math.min(reconnectWait * 2, 30000);
    }
  })().catch(error => {
    if (!closed) { closed = true; settleFailed(safeError(error)); }
  });

  await firstReady;
  if (closed) throw abortError();
  return {
    guid, qimei36,
    // Wait for the current or next registered subscription before a callback.
    ensure() {
      if (closed) return Promise.reject(abortError());
      if (connected) return Promise.resolve();
      return new Promise((resolve, reject) => { waiters.add({ resolve, reject }); });
    },
    close() { close(); signal?.removeEventListener('abort', onExternalAbort); },
  };
}
