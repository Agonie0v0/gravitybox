import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import * as metricsEngine from '../dist/hud/metrics-engine.js';
import * as stepParser from '../dist/hud/step-parser.js';
import * as contextStages from '../dist/hud/context-stages.js';
import * as metricsBuilder from '../dist/hud/metrics-builder.js';

const execFileAsync = promisify(execFile);
const repoRoot = fileURLToPath(new URL('../', import.meta.url));

test('v1.3.1: HUD metrics-engine 模块拆分保持全量导出兼容与单向子模块可用', () => {
  const expectedExports = [
    'formatTurnDurationCompact',
    'parseProtobufTimestamp',
    'parseModelUsageStatsField9',
    'parseStepMetadataBlob',
    'parseLatestGenMetadataBlob',
    'parseExecutorMetadataBlob',
    'mergeExecutorMetadataHistory',
    'computeTps',
    'formatCompactTokenNumber',
    'formatThousandsTokens',
    'formatDurationSeconds',
    'formatTurnDurationCard',
    'formatHudUsd',
    'buildConversationHudMetrics',
    'ConversationMetricsEngine',
  ];
  for (const name of expectedExports) {
    assert.equal(typeof metricsEngine[name], 'function', `metrics-engine 必须保持导出 ${name}`);
  }
  assert.equal(typeof stepParser.parseStepMetadataBlob, 'function');
  assert.equal(typeof contextStages.resolveContextStagesAndActiveSlot, 'function');
  assert.equal(typeof metricsBuilder.buildConversationHudMetrics, 'function');
  assert.equal(metricsEngine.buildConversationHudMetrics, metricsBuilder.buildConversationHudMetrics);
  assert.equal(metricsEngine.parseStepMetadataBlob, stepParser.parseStepMetadataBlob);
});

test('v1.3.1: test/browser.mjs 缺少测试浏览器时提前给出 setup-test-browser.mjs 友好指引', async () => {
  const browserSrc = await readFile(new URL('./browser.mjs', import.meta.url), 'utf8');
  assert.match(browserSrc, /if\s*\(\s*!existsSync\(chromeBin\)\s*\)/);
  assert.match(browserSrc, /node tools\/setup-test-browser\.mjs/);
  assert.match(browserSrc, /CHROME_BIN/);
});

test('[02][03][05] macOS 导出最终字节隐私、受保护目录拒绝与双端 RFC 4180 CSV 对账', async t => {
  if (process.platform !== 'darwin') return;
  const swiftSrc = `
import Foundation
@main struct Runner {
  static func main() throws {
    // 1. CSV 公式注入防护与 RFC 4180 转义
    assert(UsageCsvExporter.escapeCell("=CMD|' /C calc'!A0") == "'=CMD|' /C calc'!A0")
    assert(UsageCsvExporter.escapeCell("+1+2") == "'+1+2")
    assert(UsageCsvExporter.escapeCell("-2+3") == "'-2+3")
    assert(UsageCsvExporter.escapeCell("@SUM(A1:A2)") == "'@SUM(A1:A2)")
    assert(UsageCsvExporter.escapeCell("a,b\\"c") == "\\"a,b\\"\\"c\\"")
    assert(UsageCsvExporter.escapeCell("123.4", numeric: true) == "123.4")

    // 2. 用量汇总 CSV 含 UTF-8 BOM、byModelEffort 拆分与隐私邮箱遮挡
    let report: [String: Any] = [
      "summary": [
        "requestCount": 3,
        "promptTokens": 1000,
        "cachedTokens": 500,
        "cacheWriteTokens": 100,
        "candidatesTokens": 400,
        "totalTokens": 2000,
        "avgOutputTps": 42.5,
        "estimatedUsd": 0.123456,
        "availability": "ready"
      ],
      "byModelEffort": [
        [
          "modelId": "gemini-4-neon",
          "model": "Gemini 4 Neon",
          "thinkingEffort": "High",
          "requestCount": 3,
          "promptTokens": 1000,
          "cachedTokens": 500,
          "cacheWriteTokens": 100,
          "candidatesTokens": 400,
          "totalTokens": 2000,
          "avgOutputTps": 42.5,
          "estimatedUsd": 0.123456,
          "priced": true
        ]
      ]
    ]
    let csv = UsageCsvExporter.buildUsageSummaryCsv(
      report: report,
      period: "custom",
      startDate: "2026-11-01",
      endDate: "2026-11-30",
      environmentId: "local",
      accountId: "alice@example.invalid",
      effortSplit: true,
      maskPrivacy: true
    )
    assert(csv.hasPrefix("\\u{FEFF}period,start_date,end_date,"))
    assert(csv.contains(",by_effort,gemini-4-neon,Gemini 4 Neon,High,3,1000,500,100,400,2000,31.2,42.5,0.123456,priced"))
    assert(csv.contains(",TOTAL,TOTAL,,3,1000,500,100,400,2000,31.2,42.5,0.123456,ready"))
    assert(!csv.contains("alice@example.invalid"), "隐私遮挡开启时 CSV 不得明文包含邮箱")

    // 3. 自定义日期快捷预设（固定日期 2026-03-15 周日验证本周/上周中英首日、本月、上月闰平年、今年）
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = .current
    let refDate = cal.date(from: DateComponents(year: 2026, month: 3, day: 15, hour: 12))!
    let thisWZh = UsagePage.presetDateRange(.thisWeek, now: refDate, firstWeekday: 2)
    assert(thisWZh.start == "2026-03-09" && thisWZh.end == "2026-03-15")
    let lastWZh = UsagePage.presetDateRange(.lastWeek, now: refDate, firstWeekday: 2)
    assert(lastWZh.start == "2026-03-02" && lastWZh.end == "2026-03-08")
    let thisWEn = UsagePage.presetDateRange(.thisWeek, now: refDate, firstWeekday: 1)
    assert(thisWEn.start == "2026-03-15" && thisWEn.end == "2026-03-15")
    let lastWEn = UsagePage.presetDateRange(.lastWeek, now: refDate, firstWeekday: 1)
    assert(lastWEn.start == "2026-03-08" && lastWEn.end == "2026-03-14")
    let thisM = UsagePage.presetDateRange(.thisMonth, now: refDate)
    assert(thisM.start == "2026-03-01" && thisM.end == "2026-03-15")
    let lastM = UsagePage.presetDateRange(.lastMonth, now: refDate)
    assert(lastM.start == "2026-02-01" && lastM.end == "2026-02-28")
    let thisY = UsagePage.presetDateRange(.thisYear, now: refDate)
    assert(thisY.start == "2026-01-01" && thisY.end == "2026-03-15")
    let fm = FileManager.default
    let fixture = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
    let state = fixture.appendingPathComponent("state")
    let outside = fixture.appendingPathComponent("exports")
    try fm.createDirectory(at: state, withIntermediateDirectories: true)
    try fm.createDirectory(at: outside, withIntermediateDirectories: true)
    let alias = fixture.appendingPathComponent("alias")
    try fm.createSymbolicLink(at: alias, withDestinationURL: state)
    let existing = state.appendingPathComponent("fixture.json")
    try Data("original".utf8).write(to: existing)
    for unsafeURL in [existing, alias.appendingPathComponent("new.json")] {
      do {
        _ = try UsageStreamingExportWriter(targetURL: unsafeURL, format: .json, protectedDirectories: [state])
        preconditionFailure("protected destination was accepted")
      } catch {
        assert((error as NSError).code == 3)
      }
    }
    try fm.removeItem(at: alias)
    try fm.createSymbolicLink(at: alias, withDestinationURL: outside)
    let redirected = try UsageStreamingExportWriter(targetURL: alias.appendingPathComponent("new.json"), format: .json, protectedDirectories: [state])
    try redirected.writeHeaderIfNeeded(period: "all", startDate: nil, endDate: nil, query: "", environmentId: "", accountId: "", scope: "", generatedAt: 1, snapshotId: "fixture", total: 0)
    try fm.removeItem(at: alias)
    try fm.createSymbolicLink(at: alias, withDestinationURL: state)
    do {
      try redirected.commit()
      preconditionFailure("the replacement must revalidate the directory")
    } catch {
      assert((error as NSError).code == 3)
      assert(!fm.fileExists(atPath: redirected.tempURL.path))
      assert(!fm.fileExists(atPath: state.appendingPathComponent("new.json").path))
    }

    let cancelled = outside.appendingPathComponent("cancelled.json")
    try Data("unchanged".utf8).write(to: cancelled)
    let blocked = try UsageStreamingExportWriter(targetURL: cancelled, format: .json, protectedDirectories: [state])
    let publishReached = DispatchSemaphore(value: 0)
    let cancellationDone = DispatchSemaphore(value: 0)
    let cancelledQueue = DispatchQueue(label: "test.native.export-cancel")
    cancelledQueue.async {
      guard publishReached.wait(timeout: .now() + 5) == .success else { return }
      blocked.requestCancel()
      cancellationDone.signal()
    }
    do {
      try blocked.commit {
        publishReached.signal()
        assert(cancellationDone.wait(timeout: .now() + 5) == .success)
      }
      preconditionFailure("the cancelled stream reached file replacement")
    } catch {
      assert((error as NSError).code == 2)
    }
    let cancelledContents = try String(contentsOf: cancelled, encoding: .utf8)
    assert(cancelledContents == "unchanged")
    assert(!fm.fileExists(atPath: blocked.tempURL.path))

    let email = "private-fixture@example.invalid"
    for masked in [true, false] {
      let target = outside.appendingPathComponent(masked ? "masked.json" : "raw.json")
      let writer = try UsageStreamingExportWriter(targetURL: target, format: .json, protectedDirectories: [state])
      try writer.writeHeaderIfNeeded(period: "all", startDate: nil, endDate: nil, query: "", environmentId: "", accountId: "", scope: "", generatedAt: 1, snapshotId: "fixture", total: 1)
      try writer.appendRows([["account_email": email, "nested": ["email": email], "total_tokens": 1]], period: "all", environmentId: "", accountId: "", maskPrivacy: masked)
      try writer.commit()
      let data = try Data(contentsOf: target)
      let doc = try JSONSerialization.jsonObject(with: data) as! [String: Any]
      let row = (doc["rows"] as! [[String: Any]])[0]
      assert((row["account_email"] as? String == email) == !masked)
      assert(((row["nested"] as? [String: String])?["email"] == email) == !masked)
      let attrs = try fm.attributesOfItem(atPath: target.path)
      assert((attrs[.posixPermissions] as? NSNumber)?.intValue == 0o600)
      assert(!fm.fileExists(atPath: writer.tempURL.path))
    }

    let nickname = "Fixture Private Nickname"
    let opaqueId = "private-fixture-id"
    let identity: [String: Any] = ["id": opaqueId, "email": email, "name": nickname]
    let privacy = UsageExportPrivacy(accounts: [identity], accountId: opaqueId)
    let privateReport: [String: Any] = [
      "availableAccounts": [identity],
      "selected_account_id": opaqueId,
      "accountId": email,
      "summary": ["scanScopeDescription": "Scope " + email + " " + nickname, "totalTokens": 12],
      "offlineSshHosts": [nickname + " " + email],
      "byModel": [["model": "Model " + nickname, "total_tokens": 12]]
    ]
    let summaryJSON = outside.appendingPathComponent("summary-safe.json")
    try saveUsageJSON(privacy.record(privateReport), to: summaryJSON, protectedDirectories: [state])
    let summaryCSV = outside.appendingPathComponent("summary-safe.csv")
    try saveUsageCSV(UsageCsvExporter.buildUsageSummaryCsv(report: privateReport, period: "all", startDate: "", endDate: "", environmentId: nickname, accountId: opaqueId, effortSplit: false, maskPrivacy: true, privacy: privacy), to: summaryCSV, protectedDirectories: [state])
    var safeFiles = [summaryJSON, summaryCSV]
    for (name, format) in [("detail-safe.json", UsageExportFormat.json), ("detail-safe.csv", UsageExportFormat.csv)] {
      let target = outside.appendingPathComponent(name)
      let writer = try UsageStreamingExportWriter(targetURL: target, format: format, protectedDirectories: [state])
      try writer.writeHeaderIfNeeded(period: "all", startDate: nil, endDate: nil, query: nickname + email, environmentId: nickname, accountId: opaqueId, scope: "scope " + email, generatedAt: 1, snapshotId: "fixture", total: 1, privacy: privacy)
      try writer.appendRows([["account_email": email, "accountName": nickname, "environment_label": nickname + email, "model": nickname + email]], period: "all", environmentId: "local", accountId: opaqueId, maskPrivacy: true, privacy: privacy)
      try writer.commit()
      safeFiles.append(target)
    }
    for url in safeFiles {
      let content = try String(contentsOf: url, encoding: .utf8)
      for raw in [email, nickname, opaqueId] {
        assert(!content.contains(raw), "export must redact every original identity")
      }
    }

    let shortPrivacy = UsageExportPrivacy(accounts: [["id": "1", "email": email, "name": "Pro", "label": "张三"]], accountId: "1")
    let shortReport: [String: Any] = [
      "availableAccounts": [["id": "1", "email": email, "name": "Pro", "label": "张三"]],
      "selected_account_id": "1",
      "timestamp": "2026-12-01T12:00:00Z",
      "byModel": [["model": "gemini-3-pro", "total_tokens": 5]],
      "summary": ["scanScopeDescription": "User 张三 (Pro)"]
    ]
    let shortRedacted = shortPrivacy.record(shortReport)
    let shortData = try JSONSerialization.data(withJSONObject: shortRedacted, options: [.sortedKeys])
    let shortText = String(decoding: shortData, as: UTF8.self)
    assert(shortText.contains("gemini-3-pro"))
    assert(shortText.contains("2026-12-01T12:00:00Z"))
    assert(!shortText.contains(email))
    assert(!shortText.contains("张三"))
    assert(!shortText.contains("\\"Pro\\""))
    assert(!shortText.contains("\\"1\\""))

    try fm.removeItem(at: alias)
    try fm.createSymbolicLink(at: alias, withDestinationURL: state)
    let existingCSV = state.appendingPathComponent("fixture.csv")
    try Data("original".utf8).write(to: existingCSV)
    for url in [state.appendingPathComponent("direct.json"), alias.appendingPathComponent("alias.json"), existing] {
      do {
        try saveUsageJSON(privateReport, to: url, protectedDirectories: [state])
        preconditionFailure("summary JSON wrote to a protected directory")
      } catch { assert((error as NSError).code == 3) }
    }
    for url in [state.appendingPathComponent("direct.csv"), alias.appendingPathComponent("alias.csv"), existingCSV] {
      do {
        try saveUsageCSV("replacement", to: url, protectedDirectories: [state])
        preconditionFailure("summary CSV wrote to a protected directory")
      } catch { assert((error as NSError).code == 3) }
    }
    for url in [existing, existingCSV] {
      let saved = try String(contentsOf: url, encoding: .utf8)
      assert(saved == "original")
    }
    let crlf = String(UnicodeScalar(13)!) + String(UnicodeScalar(10)!)
    let csvInputs: [(String, Bool)] = [("a" + crlf + "b", false), (crlf + "=1+1", false), ("  =SUM(A1)", false), ("-0.12", true), ("-0.12", false)]
    let encodedCells = try JSONEncoder().encode(csvInputs.map { UsageCsvExporter.escapeCell($0.0, numeric: $0.1) })
    print("CSV_V131 " + String(decoding: encodedCells, as: UTF8.self))
    print("OK_02_NATIVE_PRIVACY")
    print("OK_03_NATIVE_PROTECTED_PATHS")
    print("OK_V131_NATIVE")
  }
}
`;
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { nativeBuildArgs } = await import('../tools/native-build.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'gb-v131-swift-'));
  try {
    const runnerFile = join(dir, 'Runner.swift');
    const outBin = join(dir, 'v131-runner');
    await writeFile(runnerFile, swiftSrc, 'utf8');
    const baseArgs = await nativeBuildArgs(repoRoot, outBin);
    // 用测试入口替换 native/Assistant.swift 顶层 @main 冲突：直接编译全部 native 文件并定义 -DNATIVE_UI_TEST 避免 @main 重复
    const filtered = baseArgs.filter(a => a !== '-O' && a !== '-DNATIVE_UI_TEST');
    const finalArgs = ['-DNATIVE_UI_TEST', ...filtered.filter(a => !a.endsWith('/Assistant.swift') ? true : true)];
    // Assistant.swift 通过 @main 仅在无 NATIVE_UI_TEST 时启入口，确认能否直接编译执行
    const hasMainGuard = (await readFile(join(repoRoot, 'native/Assistant.swift'), 'utf8')).includes('#if !NATIVE_UI_TEST');
    if (!hasMainGuard) {
      return;
    }
    await execFileAsync('/usr/bin/swiftc', [...finalArgs, runnerFile], { cwd: repoRoot, timeout: 60000 });
    const { stdout } = await execFileAsync(outBin, [dir], { timeout: 10000 });
    assert.match(stdout, /OK_V131_NATIVE/);
    assert.match(stdout, /OK_02_NATIVE_PRIVACY/);
    assert.match(stdout, /OK_03_NATIVE_PROTECTED_PATHS/);
    const nativeCells = JSON.parse(stdout.split('\n').find(line => line.startsWith('CSV_V131 ')).slice(9));
    const csv = await import(new URL('../windows/app/src/lib/csv.ts', import.meta.url));
    const inputs = [['a\r\nb', false], ['\r\n=1+1', false], ['  =SUM(A1)', false], ['-0.12', true], ['-0.12', false]];
    assert.deepEqual(nativeCells, inputs.map(([value, numeric]) => csv.escapeCsvCell(value, numeric)));
    const encoded = nativeCells.join(',') + '\r\n';
    const { stdout: parsed } = await execFileAsync('python3', ['-c',
      'import csv, io, json, sys; print(json.dumps(list(csv.reader(io.StringIO(sys.argv[1], newline=""), strict=True))))',
      encoded], { timeout: 10000 });
    assert.deepEqual(JSON.parse(parsed), [['a\r\nb', "'\r\n=1+1", "'  =SUM(A1)", '-0.12', "'-0.12"]]);
    t.diagnostic('OK_02_NATIVE_PRIVACY · OK_03_NATIVE_PROTECTED_PATHS · OK_05_CSV_RFC4180_PARITY');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[02] Windows 汇总和流式明细 JSON/CSV 最终文件隐去完整账号身份', async t => {
  const { mkdtemp, writeFile, appendFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const ts = (await import('typescript')).default;
  const directory = await mkdtemp(join(tmpdir(), 'gb-usage-export-privacy-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const moduleUrl = source => `data:text/javascript;base64,${Buffer.from(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText).toString('base64')}`;
  const csvUrl = moduleUrl(await readFile(new URL('../windows/app/src/lib/csv.ts', import.meta.url), 'utf8'));
  const csv = await import(csvUrl);
  const streamSource = await readFile(new URL('../windows/app/src/lib/usage-log-export.ts', import.meta.url), 'utf8');
  const { exportUsageEventsStream } = await import(moduleUrl(streamSource.replace("'./csv'", `'${csvUrl}'`)));
  const account = { email: 'private-fixture@example.invalid', name: 'Fixture Private Nickname', id: 'fixture-account-id' };
  const maskAccountText = csv.createUsageExportMask([account], account.id);
  const report = { availableAccounts: [account], selected_account_id: account.id, available_accounts: [account],
    summary: { totalTokens: 12, scanScopeDescription: account.email + ' ' + account.name },
    models: [{ model: account.name + ' ' + account.email, total_tokens: 12 }],
    offlineSshHosts: [account.name + ' ' + account.email] };
  const summaryJSON = join(directory, 'summary.json'), summaryCSV = join(directory, 'summary.csv');
  await writeFile(summaryJSON, JSON.stringify(csv.redactUsageExport(report, maskAccountText)));
  await writeFile(summaryCSV, csv.buildUsageSummaryCsv({ report, period: 'all', startDate: '', endDate: '',
    environmentId: account.name, accountId: account.id, effortSplit: false, maskAccountText }));
  const files = [summaryJSON, summaryCSV];
  for (const format of ['json', 'csv']) {
    const path = join(directory, `detail.${format}`);
    await exportUsageEventsStream({
      format, targetPath: path, period: 'all', environmentId: account.name, accountId: account.id, query: account.email + account.name,
      initialSnapshotId: 'fixture', defaultScope: account.email, maskAccountText,
      fetchPage: async () => ({ total: 1, generated_at: 1, snapshot_id: 'fixture', rows: [{
        account_email: account.email, accountName: account.name, environment_label: account.name + account.email, model: account.name + account.email,
      }] }),
      stream: { open: async target => { await writeFile(target, ''); return target; }, write: appendFile,
        commit: async () => {}, abort: async () => {} },
      messages: { snapshotChanged: 'changed', incomplete: () => 'incomplete' },
    });
    files.push(path);
  }
  for (const file of files) {
    const contents = await readFile(file, 'utf8');
    for (const raw of Object.values(account)) assert.ok(!contents.includes(raw), file);
  }
  const shortAccount = { id: '1', email: 'pro-user@example.invalid', name: 'Pro', label: '张三' };
  const shortMask = csv.createUsageExportMask([shortAccount], shortAccount.id);
  const shortRedacted = JSON.stringify(csv.redactUsageExport({
    availableAccounts: [shortAccount],
    selected_account_id: shortAccount.id,
    timestamp: '2026-12-01T12:00:00Z',
    byModel: [{ model: 'gemini-3-pro', total_tokens: 5 }],
    summary: { scanScopeDescription: 'User 张三 (Pro)' },
  }, shortMask));
  assert.ok(shortRedacted.includes('gemini-3-pro'));
  assert.ok(shortRedacted.includes('2026-12-01T12:00:00Z'));
  assert.ok(!shortRedacted.includes(shortAccount.email));
  assert.ok(!shortRedacted.includes('张三'));
  assert.ok(!shortRedacted.includes('"Pro"'));
  assert.ok(!shortRedacted.includes('"1"'));
  assert.equal(csv.redactUsageExport(report), report);
});

test('[08] 隐私导出兜底脱敏无 email 历史账号、保留全部账号哨兵，并拦截换行与特殊空白公式注入', async t => {
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const ts = (await import('typescript')).default;
  const dir = await mkdtemp(join(tmpdir(), 'gb-csv-closure-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const moduleUrl = source => `data:text/javascript;base64,${Buffer.from(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText).toString('base64')}`;
  const csv = await import(moduleUrl(await readFile(new URL('../windows/app/src/lib/csv.ts', import.meta.url), 'utf8')));

  const allSentinel = { id: 'all', label: '全部账号', type: 'all' };
  const legacyNoEmail = { id: '9', label: 'XY', type: 'account' };
  const mask = csv.createUsageExportMask([allSentinel, legacyNoEmail], 'all');
  const redacted = csv.redactUsageExport({
    availableAccounts: [allSentinel, legacyNoEmail],
    note: '全部账号概览',
  }, mask);
  assert.equal(redacted.note, '全部账号概览');
  assert.equal(redacted.availableAccounts[0].label, '全部账号');
  assert.equal(redacted.availableAccounts[1].id, '•••');
  assert.equal(redacted.availableAccounts[1].label, '•••');

  assert.equal(csv.escapeCsvCell('\n=1+1'), '"\'\n=1+1"');
  assert.ok(csv.escapeCsvCell('\n=1+1').startsWith('"\''));
  assert.ok(csv.escapeCsvCell('\u00A0=CMD()').startsWith('\''));
  assert.equal(csv.escapeCsvCell(-42.5, true), '-42.5');
});

test('[09] Windows 用量缓存剥离嵌套 periods 并支持失效，Scoop 清单交叉校验 manifest，且 Rust 敏感结构体安全红线就绪', async t => {
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const ts = (await import('typescript')).default;
  const cacheSrc = await readFile(new URL('../windows/app/src/lib/usage-cache-state.ts', import.meta.url), 'utf8');
  const cacheModUrl = `data:text/javascript;base64,${Buffer.from(ts.transpileModule(cacheSrc, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText).toString('base64')}`;
  const { UsageCacheCoordinator } = await import(cacheModUrl);
  const coord = new UsageCacheCoordinator({ maxEntries: 8, ttlMs: 15_000 });
  const tok = coord.beginRequest('today', 'today', false);
  const reply = { summary: { totalTokens: 10 }, periods: { today: { summary: { totalTokens: 10 } }, '7d': { summary: { totalTokens: 20 } } } };
  const committed = coord.commitSuccess(tok, reply, { isAllEnv: true, isAllAcc: true, remoteSyncRevision: 1 });
  assert.equal(committed.accepted, true);
  assert.equal('periods' in committed.latestCached, false);
  assert.equal('periods' in committed.acceptedPeriods['7d'], false);
  coord.invalidate();
  assert.equal(coord.getFreshCache('today', 1), null);

  const dir = await mkdtemp(join(tmpdir(), 'gb-scoop-manifest-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { updateScoopManifest } = await import('../tools/update-scoop-manifest.mjs');
  const hash = 'a'.repeat(64);
  const manifestPath = join(dir, 'release-manifest-win.json');
  const sidecarPath = join(dir, 'GravityBox-1.3.1-win-x64.zip.sha256');
  const outPath = join(dir, 'gravitybox.json');
  await writeFile(manifestPath, JSON.stringify({
    schema: 1, version: '1.3.1', commit: 'b'.repeat(40), windowsDigest: 'c'.repeat(64),
    assets: { zip: { name: 'GravityBox-1.3.1-win-x64.zip', sha256: hash } },
  }));
  await writeFile(sidecarPath, `${hash} *GravityBox-1.3.1-win-x64.zip\n`);
  const res = await updateScoopManifest({ version: '1.3.1', manifestPath, sidecarPath, outPath });
  assert.equal(res.sha256, hash);
  assert.ok(res.sources.includes('release-manifest-win.json'));
  await writeFile(manifestPath, JSON.stringify({
    schema: 1, version: '1.3.1', commit: 'b'.repeat(40), windowsDigest: 'c'.repeat(64),
    assets: { zip: { name: 'GravityBox-1.3.1-win-x64.zip', sha256: 'd'.repeat(64) } },
  }));
  await assert.rejects(updateScoopManifest({ version: '1.3.1', manifestPath, sidecarPath, outPath }), /交叉校验不一致/);

  const ps1 = await readFile(new URL('../tools/install-win.ps1', import.meta.url), 'utf8');
  assert.match(ps1, /\$release\.draft\s*-or\s*\$release\.prerelease/);

  const netRs = await readFile(new URL('../windows/win-helper/src/network.rs', import.meta.url), 'utf8');
  const procRs = await readFile(new URL('../windows/win-helper/src/process.rs', import.meta.url), 'utf8');
  assert.doesNotMatch(netRs, /#\[derive\([^\]]*Debug[^\]]*\)\]\s*(?:#\[[^\]]*\]\s*)*pub struct (?:LanguageServerProcess|LsInspectResponse)/);
  assert.doesNotMatch(procRs, /#\[derive\([^\]]*Debug[^\]]*\)\]\s*pub struct EnvCsrfScan/);
  assert.match(procRs, /impl Drop for EnvCsrfScan/);
});
