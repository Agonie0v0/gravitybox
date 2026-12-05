import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

import { acquireProcessLease } from '../dist/process-lock.js';
import { AccountsManager } from '../dist/accounts.js';
import { UsageLedger } from '../dist/usage-ledger.js';
import { executeRemotePricingSync } from '../dist/usage-pricing.js';
import { revalueLedger } from '../dist/usage-revalue.js';
import { DictionaryFeedManager } from '../dist/dictionary-feed.js';
import { executeMoves } from '../dist/maintenance-journal.js';
import { applyPopoverGeometry } from '../runtime/hud-popover.js';
import { HudInstance } from '../runtime/hud-instance.js';

test('1-01: 陈旧锁无法删除时必须遵守 deadline 超时返回，不得无限循环绕过期限', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gb-101-'));
  const lockedDir = join(dir, 'ro-lock-dir');
  await mkdir(lockedDir, { recursive: true });
  const lockPath = join(lockedDir, 'backend.lock');
  // 写入一个肯定不存在的 PID 作为陈旧锁
  await writeFile(lockPath, JSON.stringify({ pid: 99999999, nonce: 'stale-nonce' }));
  // 将目录设为只读（无写权限无法 unlink 陈旧锁也无法创建 .reclaim，或保留 .reclaim 场景）
  if (process.platform === 'win32') {
    await execFileAsync('icacls', [lockedDir, '/deny', '*S-1-1-0:(WD,AD,DC)']);
    await execFileAsync('icacls', [lockPath, '/deny', '*S-1-1-0:(D)']);
  } else {
    await chmod(lockedDir, 0o555);
  }
  try {
    const start = Date.now();
    await assert.rejects(
      () => acquireProcessLease(lockPath, 120, 'lock timeout'),
      /lock timeout|EACCES|EPERM/i,
    );
    const elapsed = Date.now() - start;
    assert.ok(elapsed < 1000, `陈旧锁删除失败应在 deadline 附近结束，实际耗时 ${elapsed}ms`);
  } finally {
    if (process.platform === 'win32') {
      await execFileAsync('icacls', [lockPath, '/remove:d', '*S-1-1-0']).catch(() => {});
      await execFileAsync('icacls', [lockedDir, '/remove:d', '*S-1-1-0']).catch(() => {});
    } else {
      await chmod(lockedDir, 0o755).catch(() => {});
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test('3-01: probeLiveLanguageServer 在 identityOnly=true 时跳过配额 RPC，仅手动模式零配额轮询', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gb-301-'));
  try {
    const manager = new AccountsManager(dir);
    await manager.init();
    const calls = [];
    manager.probeLiveOnceOverride = async (_target, _fetchImpl, options) => {
      calls.push({ forceRefresh: Boolean(options.forceRefresh), identityOnly: Boolean(options.identityOnly) });
      return {
        email: 'user@example.invalid',
        name: 'User',
        tier: 'PRO',
        models: [],
        groups: [],
        quota: null,
        observedAt: Date.now(),
      };
    };

    const res1 = await manager.probeLiveLanguageServer(globalThis.fetch, { identityOnly: true });
    assert.equal(res1?.email, 'user@example.invalid');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].identityOnly, true);
    assert.equal(calls[0].forceRefresh, false);

    // 模拟 30s 缓存过期后再次身份探测：仍为 identityOnly
    manager.identityProbeCache = null;
    await manager.probeLiveLanguageServer(globalThis.fetch, { identityOnly: true });
    assert.equal(calls.length, 2);
    assert.equal(calls[1].identityOnly, true);

    // 手动强刷：identityOnly=false 且 forceRefresh=true
    await manager.probeLiveLanguageServer(globalThis.fetch, { forceRefresh: true });
    assert.equal(calls.length, 3);
    assert.equal(calls[2].identityOnly, false);
    assert.equal(calls[2].forceRefresh, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('3-02: SSH 分页回执的 incomplete 标记在 SQLite 写入与读回后完整保留且保持 user_version=2', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gb-302-'));
  try {
    const ledger = new UsageLedger(dir);
    await ledger.save([], {
      receipts: [
        {
          source_id: 'ssh:host-a:traj-1',
          environment_id: 'ssh:host-a',
          cursor_offset: 10,
          step_offset: 20,
          last_modified_sec: 1700000000,
          step_count: 50,
          committed_at: 1700000001,
          incomplete: true,
        },
        {
          source_id: 'ssh:host-a:traj-2',
          environment_id: 'ssh:host-a',
          cursor_offset: 30,
          step_offset: 40,
          last_modified_sec: 1700000010,
          step_count: 40,
          committed_at: 1700000011,
        },
      ],
    });

    const loaded = await ledger.receipts();
    assert.equal(loaded['ssh:host-a:traj-1']?.incomplete, true, 'incomplete=true 必须持久化并读回');
    assert.equal(loaded['ssh:host-a:traj-2']?.incomplete, undefined, '完整回执不应带 incomplete');

    const db = new DatabaseSync(ledger.path);
    try {
      const ver = Number(db.prepare('PRAGMA user_version').get()?.user_version);
      assert.equal(ver, 2, 'SQLite user_version 必须保持 2');
    } finally {
      db.close();
    }
    await ledger.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('4-01 & 4-02: 拒绝无日期版本定价表覆盖，且默认官方源拒绝重定向至非白名单域名', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gb-401-'));
  const origFetch = globalThis.fetch;
  try {
    // 4-01: 无版本 pricing-feed 必须被拒绝
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          schema: 1,
          prices: { 'gemini-2.5-pro': { input: 1.25, output: 10, cachedInput: 0.125 } },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );

    const state = {
      lastRemoteSyncAt: 0,
      lastSyncSuccess: false,
      lastCheckAt: 0,
      lastCheckSuccess: false,
      nextAutoSyncAt: 0,
      lastSyncError: null,
      lastSyncedSourceUrl: '',
      lastSyncedVersion: '2026-11-13',
    };
    const res1 = await executeRemotePricingSync({
      candidateUrls: ['https://raw.githubusercontent.com/Enzoo404/gravitybox/main/assets/pricing-feed.json'],
      remotePricingCachePath: join(dir, 'pricing-cache.json'),
      pricingSyncStatePath: join(dir, 'pricing-state.json'),
      state,
      now: Date.now(),
      force: true,
    });
    assert.equal(res1.synced, false, '缺少有效日期版本的定价表不得覆盖同步');

    // 4-02: 官方定价源 302 跳转至第三方域必须被拒绝
    globalThis.fetch = async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'https://evil.example.invalid/pricing-feed.json' },
      });
    const res2 = await executeRemotePricingSync({
      candidateUrls: ['https://raw.githubusercontent.com/Enzoo404/gravitybox/main/assets/pricing-feed.json'],
      remotePricingCachePath: join(dir, 'pricing-cache.json'),
      pricingSyncStatePath: join(dir, 'pricing-state.json'),
      state,
      now: Date.now(),
      force: true,
    });
    assert.equal(res2.synced, false, '官方定价源重定向至第三方域必须被拒绝');
  } finally {
    globalThis.fetch = origFetch;
    await rm(dir, { recursive: true, force: true });
  }
});

test('4-03: 重估 apply 阶段若 candidate.sqlite 的 rate_locks 被篡改，必须拒绝应用并回滚', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gb-403-'));
  try {
    const ledger = new UsageLedger(dir);
    await ledger.save([
      {
        event_key: 'ev-1',
        trajectory_id: 't1',
        generation_index: 0,
        model: 'gemini-2.5-pro',
        timestamp_seconds: 1700000000,
        input_tokens: 1000,
        output_tokens: 500,
        cached_tokens: 0,
        total_tokens: 1500,
        environment_id: 'local',
      },
    ]);
    await ledger.close();

    const prices = { 'gemini-2.5-pro': { model: 'gemini-2.5-pro', input: 2.0, output: 8.0, cached: 0.2 } };
    const mainDb = new DatabaseSync(ledger.path);
    try {
      const preview = revalueLedger(mainDb, ledger.path, { action: 'preview', prices, mode: 'force_all' });
      assert.ok(preview.candidateFeesDigest, 'preview receipt 应记录 candidateFeesDigest');

      // 篡改 candidate.sqlite 中的 rate_locks 金额
      const candDb = new DatabaseSync(preview.candidate);
      try {
        candDb.prepare('UPDATE rate_locks SET usd = 999.99').run();
      } finally {
        candDb.close();
      }

      assert.throws(
        () => revalueLedger(mainDb, ledger.path, { action: 'apply', confirmed: true, previewId: preview.previewId, prices }),
        /恢复|路径|无效|invalid/i,
        '篡改后的 candidate.sqlite 必须被摘要校验拦截',
      );
    } finally {
      mainDb.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('5-01: HUD 上下文卡片在窄分栏二次定位后保持受限宽度，不溢出回退到标准宽度', () => {
  const popover = {
    style: { width: '', maxHeight: '', left: '', top: '', bottom: '', setProperty() {} },
    classList: { set: new Set(), add(c) { this.set.add(c); }, remove(c) { this.set.delete(c); }, contains(c) { return this.set.has(c); } },
    scrollHeight: 180,
    offsetParent: null,
  };
  const arrow = { style: { left: '' } };
  const capsule = {
    getBoundingClientRect: () => ({ left: 20, right: 160, top: 300, bottom: 328, width: 140, height: 28 }),
    closest: () => ({ getBoundingClientRect: () => ({ left: 0, right: 210, top: 0, bottom: 600, width: 210, height: 600 }) }),
  };

  // 模拟窄分栏（210px）内多模型上下文卡片（标准宽度 344px）连续定位两次
  const instance = Object.create(HudInstance.prototype);
  instance.activePopoverId = 'context';
  instance.contextPopoverNeedsWideLayout = true;
  instance.shadow = {};
  instance.getShadowEl = (sel) => {
    if (sel.includes('.capsule')) return capsule;
    if (sel.includes('.hud-popover-inner')) return { scrollHeight: 180 };
    if (sel.includes('#hud-popover-context')) return popover;
    if (sel.includes('#arrow-context')) return arrow;
    return null;
  };

  const origWindow = globalThis.window;
  globalThis.window = { innerWidth: 1200, innerHeight: 800, getComputedStyle: () => ({ transform: 'none', contain: 'none', filter: 'none', perspective: 'none', willChange: 'auto', backdropFilter: 'none' }) };
  try {
    instance.repositionActivePopover(true);
    const firstWidth = parseInt(popover.style.width, 10);
    assert.ok(firstWidth <= 210 - 16, `首次定位宽度应受分栏 210px 约束，实际 ${firstWidth}px`);

    // 相同几何条件下二次定位
    instance.repositionActivePopover(false);
    const secondWidth = parseInt(popover.style.width, 10);
    assert.equal(secondWidth, firstWidth, `二次定位后宽度不得溢出至标准宽度 344px，实际 ${secondWidth}px`);
  } finally {
    globalThis.window = origWindow;
  }

  // 同时验证 applyPopoverGeometry 不会在 DOM style.width 被篡改时盲目命中缓存跳过写回
  popover.style.width = '344px';
  applyPopoverGeometry(popover, arrow, { width: 186, maxHeight: 300, left: 12, bottom: 120, direction: 'up', arrowPixelOffset: 80 }, { force: false });
  assert.equal(popover.style.width, '186px', 'DOM 宽度与缓存不符时必须重新写回受限宽度');
});

test('6-02 & 6-03: 词典缓存落盘失败不得使新词典留在内存；remote-feed 为符号链接时不得删写目标目录', async () => {
  // 6-03: remote-feed 符号链接防护
  const root = await mkdtemp(join(tmpdir(), 'gb-603-'));
  try {
    const stateDir = join(root, 'state');
    const outsideDir = join(root, 'outside');
    await mkdir(stateDir, { recursive: true });
    await mkdir(outsideDir, { recursive: true });
    const outsideCache = join(outsideDir, 'dictionary-cache.json');
    await writeFile(outsideCache, '{"sentinel":true}');
    await symlink(outsideDir, join(stateDir, 'remote-feed'));

    const mgr = new DictionaryFeedManager({
      stateDir,
      baseDir: process.cwd(),
      onApplied: async () => {},
    });
    const hydrated = await mgr.hydrateOnStartup(false);
    assert.equal(hydrated.entries, null);
    const untouched = await readFile(outsideCache, 'utf8');
    assert.equal(untouched, '{"sentinel":true}', 'remote-feed 符号链接目标文件不得被 unlink 或修改');
  } finally {
    await rm(root, { recursive: true, force: true });
  }

  // 6-02: 缓存写盘失败时不得调用 onApplied 应用新词典
  const root2 = await mkdtemp(join(tmpdir(), 'gb-602-'));
  const server = createServer((req, res) => {
    if (req.url?.includes('ui-extraction-manifest.json')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ latestVersion: '9.9.9', versions: { '9.9.9': { sha256: 'a'.repeat(64) } } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ 'Test Key': '测试值' }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const stateDir = join(root2, 'state');
    // 把 dictionary-cache.json 预先建为目录，令 atomicJson 原子替换必然失败
    await mkdir(join(stateDir, 'remote-feed', 'dictionary-cache.json'), { recursive: true });
    const appliedCalls = [];
    const mgr = new DictionaryFeedManager({
      stateDir,
      baseDir: process.cwd(),
      testBaseUrl: `http://127.0.0.1:${port}`,
      onApplied: async (entries) => { appliedCalls.push(entries); },
    });
    const res = await mgr.syncNow();
    assert.equal(res.synced, false);
    assert.equal(appliedCalls.length, 0, '缓存落盘失败时不得提前应用新版词典到内存');
  } finally {
    server.close();
    await rm(root2, { recursive: true, force: true });
  }
});

test('7-02: 跨盘移动复制成功但源目录部分删除失败时，维护日志必须保持 recovery-required 不得误标 rolled-back', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gb-702-'));
  try {
    const srcDir = join(dir, 'src-cache');
    const destDir = join(dir, 'vault', 'Cache');
    const manifestPath = join(dir, 'vault', '恢复清单.json');
    await mkdir(srcDir, { recursive: true });
    await mkdir(join(dir, 'vault'), { recursive: true });
    await writeFile(join(srcDir, 'a.bin'), 'file-a-content');
    await writeFile(join(srcDir, 'b.bin'), 'file-b-content');

    const manifest = { version: 1, items: ['Cache'] };
    const moves = [{ from: srcDir, to: destDir }];

    // 模拟跨盘移动：先完整写入 destDir，再删除 srcDir 中部分文件后抛出 EIO
    const partialCrossDeviceMove = async (from, to) => {
      await mkdir(to, { recursive: true });
      await writeFile(join(to, 'a.bin'), 'file-a-content');
      await writeFile(join(to, 'b.bin'), 'file-b-content');
      await rm(join(from, 'a.bin'));
      const err = new Error('simulated EIO during source cleanup');
      err.code = 'EIO';
      throw err;
    };

    await assert.rejects(
      () => executeMoves(manifestPath, manifest, moves, async () => {}, {}, undefined, partialCrossDeviceMove),
      /恢复|recovery|incomplete/i,
    );

    const saved = JSON.parse(await readFile(manifestPath, 'utf8'));
    assert.equal(saved.transaction?.phase, 'recovery-required', '源目录已残缺且目的副本存在时不得误标 rolled-back');
    assert.equal(await readFile(join(destDir, 'a.bin'), 'utf8'), 'file-a-content', '目的完整副本必须保留');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
