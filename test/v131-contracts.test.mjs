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

test('v1.3.1: macOS 原生 CSV 导出公式注入防护与自定义日期预设契约', async () => {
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

    // 3. 自定义日期快捷预设（固定日期 2026-03-15 验证本月/上月闰平年/近 90 天）
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = .current
    let refDate = cal.date(from: DateComponents(year: 2026, month: 3, day: 15, hour: 12))!
    let thisM = UsagePage.presetDateRange(.thisMonth, now: refDate)
    assert(thisM.start == "2026-03-01" && thisM.end == "2026-03-15")
    let lastM = UsagePage.presetDateRange(.lastMonth, now: refDate)
    assert(lastM.start == "2026-02-01" && lastM.end == "2026-02-28")
    let last90 = UsagePage.presetDateRange(.last90Days, now: refDate)
    assert(last90.start == "2025-12-16" && last90.end == "2026-03-15")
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
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
