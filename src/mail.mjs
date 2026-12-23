import { exactAutomationId } from './automation-policy.mjs';

const ES_READ = 1, ES_NEW = 2;
const CLAIM_BATCH_SIZE = 100;
const DELETE_BATCH_SIZE = 100;
const DELETE_AFTER_SECONDS = 48 * 60 * 60;
const needsAction = mail => mail.status === ES_NEW || (!!mail.attachment && !mail.got);
const paused = () => ({ taskKey: 'mail', label: '邮件附件', skipped: true, reason: '邮件领取已暂停' });
const serverNow = client => Math.floor((Date.now() + (client.serverClockOffsetMs || 0)) / 1000);

// 只清理已读、已领或没有附件，并且发送时间已满 48 小时的邮件。
export function deletableMailIds(mails, nowSeconds) {
  const ids = [];
  for (const [id, mail] of mails) {
    if (mail.status !== ES_READ) continue;
    if (mail.attachment && mail.got !== true) continue;
    const sendTime = mail.sendTime;
    if (!Number.isSafeInteger(sendTime) || sendTime <= 0) continue;
    if (nowSeconds - sendTime < DELETE_AFTER_SECONDS) continue;
    ids.push(id);
  }
  return ids;
}

// 邮箱按页返回；第一页没有附件不代表整个邮箱已领完。
export async function readMailbox(client, enabled = () => true) {
  const mails = new Map();
  let expected = 0;
  for (let pageNo = 0; ; pageNo++) {
    if (!enabled()) return null;
    const reply = await client.request('EmailBoxRequest', { pageNo }, 'EmailBoxResponse');
    if (!Array.isArray(reply?.email)) throw Error('邮箱列表未完整返回');
    const total = reply.total ?? (reply.email.length === 0 ? 0 : NaN);
    if (!Number.isSafeInteger(total) || total < 0) throw Error('邮箱总数未确认');
    expected = Math.max(expected, total);
    const before = mails.size;
    for (const mail of reply.email) {
      const id = exactAutomationId(mail.emailId);
      if (!id || mails.has(id)) throw Error('邮箱分页存在缺失或重复标识，稍后重新同步');
      mails.set(id, mail);
    }
    if (mails.size > expected) throw Error('邮箱总数与列表不一致，稍后重新同步');
    if (mails.size === expected) return mails;
    if (mails.size === before) throw Error('邮箱后续页未完整返回');
    // 每页至少新增一封才符合 total；允许的页数随 total 增长，不再使用固定的 100 页上限。
    if (pageNo + 1 >= expected) throw Error('邮箱分页超过检查上限，未读取完整邮箱');
  }
}

async function sendMailClaim(client, ids, { enabled, beforeSend }) {
  if (ids.length <= CLAIM_BATCH_SIZE) {
    try {
      await client.sendWatch('QuickGotReadEmailRequest', { all: true }, { window: 400, beforeSend });
      return { sentBatches: 1, error: null };
    } catch (error) {
      if (error.notSent || error.prompt && error.request === 'QuickGotReadEmailRequest') throw error;
      return { sentBatches: 0, error };
    }
  }
  let sentBatches = 0;
  let error = null;
  for (let offset = 0; offset < ids.length; offset += CLAIM_BATCH_SIZE) {
    if (!enabled()) return sentBatches ? { sentBatches, error: null } : null;
    const batch = ids.slice(offset, offset + CLAIM_BATCH_SIZE);
    try {
      // 超过单批上限时只提交本次读取到的明确编号，避免一件奖都领不到。
      await client.sendWatch('QuickGotReadEmailRequest', { emailId: batch, all: false }, { window: 400, beforeSend });
      sentBatches++;
    } catch (cause) {
      if (!sentBatches && (cause.notSent || cause.prompt && cause.request === 'QuickGotReadEmailRequest')) throw cause;
      // 已有批次发出后不能把整次领取当成未发送，后面仍只读核对已发出的编号。
      error = cause;
      break;
    }
  }
  return { sentBatches, error };
}

async function cleanupMailbox(client, mails, enabled, excludeIds = null) {
  // 本轮刚领取的邮件先留给本次回读和后续核对，下一次检查仍符合条件时再清理。
  const ids = deletableMailIds(mails, serverNow(client)).filter(id => !excludeIds?.has(id));
  if (!ids.length) return null;
  const attempted = [];
  let sendError = null;
  for (let offset = 0; offset < ids.length; offset += DELETE_BATCH_SIZE) {
    if (!enabled()) break;
    const batch = ids.slice(offset, offset + DELETE_BATCH_SIZE);
    try {
      await client.sendWatch('DeleteEmailRequest', { emailId: batch }, { window: 400 });
      attempted.push(...batch);
    } catch (error) {
      sendError = error;
      break;
    }
  }
  const pending = ids.length - attempted.length;
  if (!attempted.length) {
    return { ok: !sendError, status: sendError ? 'unknown' : 'paused', deleted: 0, pending, error: sendError?.message };
  }
  try {
    const after = await readMailbox(client);
    const remaining = attempted.filter(id => after.has(id));
    const deleted = attempted.length - remaining.length;
    if (remaining.length || sendError) {
      return { ok: false, status: 'unknown', deleted, pending,
        error: (remaining.length ? `清理后仍有 ${remaining.length} 封旧邮件` : '删除请求异常')
          + (sendError ? '；' + sendError.message : '') };
    }
    return { ok: pending === 0, status: pending ? 'partial' : 'confirmed', deleted, pending };
  } catch (error) {
    return { ok: false, status: 'unknown', deleted: 0, pending,
      error: error.message + (sendError ? '；' + sendError.message : '') };
  }
}

async function tryCleanup(client, mails, enabled, excludeIds = null) {
  try { return await cleanupMailbox(client, mails, enabled, excludeIds); }
  catch (error) { return { ok: false, status: 'unknown', deleted: 0, pending: 0, error: error.message }; }
}

function withCleanup(result, cleanup) {
  if (!cleanup) return result;
  if (cleanup.deleted > 0) result.label += '；清理旧邮件 ' + cleanup.deleted + ' 封';
  if (!cleanup.ok && cleanup.status === 'unknown') result.label += '；旧邮件清理待确认';
  result.cleanup = cleanup;
  return result;
}

export async function claimMail(client, { enabled = () => true, beforeSend } = {}) {
  const before = await readMailbox(client, enabled);
  if (!before || !enabled()) return paused();
  const targets = [...before].filter(([, mail]) => needsAction(mail));
  if (!targets.length) {
    const cleanup = await tryCleanup(client, before, enabled);
    return withCleanup({ taskKey: 'mail', label: '邮件附件', skipped: true, status: 'empty',
      reason: '当前没有未读邮件或未领邮件附件', scanned: before.size }, cleanup);
  }
  if (!enabled()) return paused();
  let sendError = null;
  const sent = await sendMailClaim(client, targets.map(([id]) => id), { enabled, beforeSend });
  if (!sent) return paused();
  sendError = sent.error;
  // 已发送后，即使用户暂停也核对结果；不重发，不以未收到报错代替领取成功。
  let after;
  try {
    after = await readMailbox(client);
    const confirmed = targets.filter(([id, mail]) => {
      const current = after.get(id);
      return current && (!mail.attachment || mail.got || current.got === true)
        && (mail.status !== ES_NEW || current.status === ES_READ);
    });
    if (confirmed.length !== targets.length) throw Error('重新读取邮箱后仅确认 ' + confirmed.length + '/' + targets.length + ' 封，未重复提交');
  } catch (error) {
    return { taskKey: 'mail', label: '邮件领取结果待确认', ok: false, status: 'unknown', sent: true, error: error.message + (sendError ? '；发送结果：' + sendError.message : '') };
  }
  const attachments = targets.filter(([, mail]) => mail.attachment && !mail.got).length;
  const cleanup = await tryCleanup(client, after, enabled, new Set(targets.map(([id]) => id)));
  return withCleanup({ taskKey: 'mail', label: '邮件已确认处理 ' + targets.length + ' 封（附件 ' + attachments + ' 封）', ok: true, status: 'confirmed', sent: true, processed: targets.length, attachments, scanned: before.size }, cleanup);
}
