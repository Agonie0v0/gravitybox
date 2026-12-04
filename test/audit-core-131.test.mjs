import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireProcessLease } from '../dist/process-lock.js';

test('Core-P2-3: acquireProcessLease 在 remainingMs > 0 路径同样受 MAX_RECLAIM_RECURSION_DEPTH=2 限制', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'gb-reclaim-depth-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const lockPath = join(dir, 'target.lock');
  const deadPid = 999_999_999;

  // 1) 三层死 .reclaim 链在 timeoutMs > 0 下必须于 depth=2 被拦截，绝不继续生成第 3 层 .reclaim
  await writeFile(lockPath, JSON.stringify({ pid: deadPid, nonce: 'dead-0' }));
  await writeFile(`${lockPath}.reclaim`, JSON.stringify({ pid: deadPid, nonce: 'dead-1' }));
  await writeFile(`${lockPath}.reclaim.reclaim`, JSON.stringify({ pid: deadPid, nonce: 'dead-2' }));
  await writeFile(`${lockPath}.reclaim.reclaim.reclaim`, JSON.stringify({ pid: deadPid, nonce: 'dead-3' }));

  const startedAt = Date.now();
  await assert.rejects(
    () => acquireProcessLease(lockPath, 1500, 'LOCK_DEPTH_BUSY'),
    /LOCK_DEPTH_BUSY/
  );
  assert.ok(Date.now() - startedAt < 1000, '命中递归深度上限时应立即报错中止，而非退避耗尽整个 timeoutMs');
  assert.equal(
    existsSync(`${lockPath}.reclaim.reclaim.reclaim.reclaim`),
    false,
    '绝不能突破 MAX_RECLAIM_RECURSION_DEPTH 创建更深层 .reclaim 文件'
  );

  // 2) 允许深度（主锁 + 1 层死 .reclaim）在 timeoutMs > 0 下仍可正常回收并获取租约
  const cleanLockPath = join(dir, 'recoverable.lock');
  await writeFile(cleanLockPath, JSON.stringify({ pid: deadPid, nonce: 'dead-a' }));
  await writeFile(`${cleanLockPath}.reclaim`, JSON.stringify({ pid: deadPid, nonce: 'dead-b' }));
  const lease = await acquireProcessLease(cleanLockPath, 1000, 'LOCK_BUSY');
  await lease.release();
});
