import assert from 'node:assert/strict';
import net from 'node:net';
import { createHash } from 'node:crypto';
import { createAppstoreDevice, APPSTORE_USER_AGENT, APPSTORE_QIMEI36 } from '../src/wechat/appstore-device.mjs';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let passed = 0;
async function test(name, work) { await work(); passed++; console.log('通过：' + name); }

function encodeFrame(opcode, value) {
  const body = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
  let head;
  if (body.length < 126) head = Buffer.from([0x80 | opcode, body.length]);
  else if (body.length <= 0xffff) {
    head = Buffer.alloc(4); head[0] = 0x80 | opcode; head[1] = 126; head.writeUInt16BE(body.length, 2);
  } else {
    head = Buffer.alloc(10); head[0] = 0x80 | opcode; head[1] = 127; head.writeBigUInt64BE(BigInt(body.length), 2);
  }
  return Buffer.concat([head, body]);
}

function frameReader(onFrame) {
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
        length = Number(pending.readBigUInt64BE(2)); offset = 10;
      }
      let mask = null;
      if (masked) {
        if (pending.length < offset + 4) return;
        mask = pending.subarray(offset, offset + 4); offset += 4;
      }
      if (pending.length < offset + length) return;
      let payload = Buffer.from(pending.subarray(offset, offset + length));
      if (mask) for (let index = 0; index < payload.length; index++) payload[index] ^= mask[index & 3];
      pending = pending.subarray(offset + length);
      onFrame(opcode, payload);
      if (!pending.length) return;
    }
  };
}

function startServer(handler) {
  const sockets = new Set();
  const records = { connections: 0, heads: [] };
  return new Promise((resolve, reject) => {
    const server = net.createServer(socket => {
      records.connections++; sockets.add(socket);
      socket.on('error', () => {});
      socket.on('close', () => sockets.delete(socket));
      let pending = Buffer.alloc(0), upgraded = false;
      const api = {
        socket,
        sendFrame(opcode, value) { try { socket.write(encodeFrame(opcode, value)); } catch { /* closed */ } },
        sendText(value) { api.sendFrame(1, typeof value === 'string' ? value : JSON.stringify(value)); },
        destroy() { socket.destroy(); },
        onFrame: null,
      };
      const feed = frameReader((opcode, payload) => api.onFrame?.(opcode, payload));
      socket.on('data', chunk => {
        pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
        if (!upgraded) {
          const end = pending.indexOf('\r\n\r\n');
          if (end < 0) return;
          const head = pending.subarray(0, end).toString('latin1');
          pending = pending.subarray(end + 4);
          const key = /^sec-websocket-key:\s*(.+)$/mi.exec(head)?.[1].trim();
          if (!key) { socket.destroy(); return; }
          records.heads.push(head);
          const accept = createHash('sha1').update(key + WS_GUID).digest('base64');
          socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
          upgraded = true;
          handler(api);
        }
        if (pending.length) feed(pending);
        pending = Buffer.alloc(0);
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port, records,
      close() { for (const socket of sockets) socket.destroy(); return new Promise(done => server.close(done)); },
    }));
  });
}

await test('设备先登记再心跳，使用官方客户端标识，关闭后不再重连', async () => {
  const registers = [], pings = [], attributes = [];
  const server = await startServer(api => {
    api.onFrame = (opcode, payload) => {
      if (opcode === 1) {
        const message = JSON.parse(payload.toString('utf8'));
        if (message.type === 1) { registers.push(message); api.sendText({ Ret: 0, Msg: 'ok' }); }
        else if (message.type === 5) attributes.push(message);
      } else if (opcode === 9) {
        pings.push(JSON.parse(payload.toString('utf8')));
        api.sendFrame(0xA, Buffer.from('pong'));
      }
    };
  });
  try {
    const device = await createAppstoreDevice({ connect: () => net.connect(server.port, '127.0.0.1'),
      timeoutMs: 1000, pingIntervalMs: 30, pongTimeoutMs: 500, retryDelayMs: 10, reconnectDelayMs: 20 });
    assert.match(device.guid, /^[0-9a-f]{32}$/);
    assert.equal(device.qimei36, APPSTORE_QIMEI36);
    await device.ensure();
    assert.deepEqual(registers[0], { guid: device.guid, type: 1, qimei36: device.qimei36 });
    for (let i = 0; i < 200 && pings.length < 2; i++) await sleep(10);
    assert(pings.length >= 2, '未收到后续心跳');
    assert(pings.every(ping => ping.guid === device.guid && ping.type === 2));
    assert(attributes.length >= 1 && attributes.every(attribute => attribute.guid === device.guid && attribute.type === 5));
    assert.equal(server.records.connections, 1);
    assert(server.records.heads[0].startsWith('GET /pcyyb/subscribe HTTP/1.1\r\n'));
    assert(server.records.heads[0].includes('User-Agent: ' + APPSTORE_USER_AGENT));
    assert(server.records.heads[0].includes('Sec-WebSocket-Version: 13'));
    device.close();
    await sleep(120);
    assert.equal(server.records.connections, 1, '关闭后不应再建立连接');
  } finally { await server.close(); }
});

await test('设备登记被拒绝时重试一次并返回固定错误，不回显上游消息', async () => {
  let attempts = 0;
  const server = await startServer(api => {
    api.onFrame = (opcode, payload) => {
      if (opcode !== 1) return;
      const message = JSON.parse(payload.toString('utf8'));
      if (message.type !== 1) return;
      attempts++;
      api.sendText({ Ret: 7, Msg: 'fixture-secret-upstream' });
    };
  });
  try {
    await assert.rejects(createAppstoreDevice({ connect: () => net.connect(server.port, '127.0.0.1'),
      timeoutMs: 500, retryDelayMs: 10, reconnectDelayMs: 20, pingIntervalMs: 1000, pongTimeoutMs: 200 }),
    error => /登记被拒绝/.test(error.message) && !/fixture-secret/.test(error.message));
    assert.equal(attempts, 2);
    assert.equal(server.records.connections, 2);
  } finally { await server.close(); }
});

await test('订阅中断后用同一设备重新登记，ensure 等待重连就绪', async () => {
  const registers = [], sockets = [];
  const server = await startServer(api => {
    sockets.push(api);
    api.onFrame = (opcode, payload) => {
      if (opcode === 1) {
        const message = JSON.parse(payload.toString('utf8'));
        if (message.type === 1) { registers.push(message); api.sendText({ Ret: 0, Msg: 'ok' }); }
      } else if (opcode === 9) {
        api.sendFrame(0xA, Buffer.from('pong'));
      }
    };
  });
  try {
    const device = await createAppstoreDevice({ connect: () => net.connect(server.port, '127.0.0.1'),
      timeoutMs: 1000, pingIntervalMs: 5000, pongTimeoutMs: 500, retryDelayMs: 10, reconnectDelayMs: 200 });
    assert.equal(registers.length, 1);
    sockets[0].destroy();
    await sleep(20);
    let ready = false;
    const waiting = device.ensure().then(() => { ready = true; });
    await sleep(20);
    assert.equal(ready, false, 'ensure 不应在断线期间直接完成');
    await waiting;
    assert.equal(server.records.connections, 2);
    assert.equal(registers.length, 2);
    assert(registers.every(message => message.guid === device.guid && message.qimei36 === device.qimei36));
    device.close();
    const count = server.records.connections;
    await sleep(300);
    assert.equal(server.records.connections, count, '主动关闭后不应继续重连');
  } finally { await server.close(); }
});

await test('在登记完成前取消会释放连接并中止等待', async () => {
  let held;
  const server = await startServer(api => { held = api; });
  try {
    const controller = new AbortController();
    const pending = createAppstoreDevice({ signal: controller.signal, connect: () => net.connect(server.port, '127.0.0.1'),
      timeoutMs: 1000, retryDelayMs: 10, reconnectDelayMs: 20 });
    for (let i = 0; i < 200 && !held; i++) await sleep(5);
    assert(held, '模拟服务未收到连接');
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    await sleep(20);
    assert.equal(held.socket.destroyed, true);
    assert.equal(server.records.connections, 1);
  } finally { await server.close(); }
});

console.log(`微信应用宝设备登记专项 ${passed}/${passed} 通过（本机回环服务，不连接微信）`);
