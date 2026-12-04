import test from "node:test";
import { describe as describeContractGroup } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { UsageStatsManager } from "../dist/usage.js";
import { ProtobufWriter as W } from "../dist/protobuf.js";
import { matchPricingKeys, priceStatus, DEFAULT_API_PRICES, PRICING_METADATA, calculateEstimatedUsd, resolvePricingForTimestamp } from "../dist/pricing.js";
import { CATALOG_PRICING_VERSION, CATALOG_PRICING_UPDATED_AT } from "../dist/model-catalog.js";

// Fixture state and hooks are scoped to this group; child cases run serially.
describeContractGroup("费率与价格 · optimization-20261022", { concurrency: false }, async () => {

const fixture=async fn=>{const dir=await mkdtemp(join(tmpdir(),'gb-opt-'));try{return await fn(dir);}finally{await rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:50});}};

test('活跃数据库按 WAL 变更排序，未知模型变体不套用价格，优惠价过期可识别',()=>fixture(async dir=>{
 const conv=join(dir,'antigravity','conversations');await mkdir(conv,{recursive:true});const older=join(conv,'old.db'),newer=join(conv,'new.db');await writeFile(older,'');await writeFile(newer,'');await utimes(older,1,1);await utimes(newer,2000,2000);await writeFile(older+'-wal','wal');const usage=new UsageStatsManager({stateDir:dir,geminiDir:dir});assert.equal((await usage.discoverDatabaseFiles(1))[0],older);
 for(const name of ['my-gpt-4o-unsupported','gemini-2.5-pro-expensive-custom','gemini-3.8-flash-lite','gemini-3.8-flash-exp']) assert.equal(matchPricingKeys(name),name);
 assert.equal(matchPricingKeys('gemini-2.5-flash-high'),'gemini-2.5-flash');
 assert.equal(priceStatus(DEFAULT_API_PRICES['gemini-3.8-flash'],Date.parse('2027-01-01')),'confirmed');
 assert.equal(priceStatus({model:'promo-only',input:1,output:5,cached:0.1,provenance:{validUntil:'2026-12-31T23:59:59Z',verification:'confirmed'}},Date.parse('2027-01-01')),'expired');
}));
});

// Fixture state and hooks are scoped to this group; child cases run serially.
describeContractGroup("费率与价格 · phase2-audit-verification", { concurrency: false }, async () => {
test('阶段2验证 - R06: 内置价格表包含结构化审计元数据并与 catalog 版本/2026-12-01 生效日对齐', () => {
  assert.ok(PRICING_METADATA.version, '必须有版本');
  assert.ok(PRICING_METADATA.sourceUrl, '必须有权威来源URL');
  assert.ok(PRICING_METADATA.effectiveDate, '必须有效日期');
  assert.equal(PRICING_METADATA.version, CATALOG_PRICING_VERSION);
  assert.equal(PRICING_METADATA.updatedAt, CATALOG_PRICING_UPDATED_AT);
  assert.equal(PRICING_METADATA.effectiveDate, '2026-12-01');

  const beforeTs = Date.parse('2026-11-30T23:59:58Z') / 1000;
  const effectiveTs = Date.parse('2026-12-01T00:00:00Z') / 1000;
  for (const modelKey of ['gemini-4-argon', 'gemini-4-carbon']) {
    const promo = resolvePricingForTimestamp(DEFAULT_API_PRICES[modelKey], beforeTs);
    const standard = resolvePricingForTimestamp(DEFAULT_API_PRICES[modelKey], effectiveTs);
    assert.ok(promo, `${modelKey} 切换前应解析出推广期费率`);
    assert.ok(standard, `${modelKey} 2026-12-01 应解析出标准费率`);
    assert.deepEqual(
      { input: promo.input, output: promo.output, cached: promo.cached },
      { input: 2, output: 10, cached: 0.1 },
    );
    assert.deepEqual(
      { input: standard.input, output: standard.output, cached: standard.cached },
      { input: 4, output: 20, cached: 0.2 },
    );
  }
});
});

// Fixture state and hooks are scoped to this group; child cases run serially.
describeContractGroup("费率与价格 · repair-20261023", { concurrency: false }, async () => {
async function fixture(t){const d=await mkdtemp(join(tmpdir(),'gb-repair-'));t.after(async()=>{try{await rm(d,{recursive:true,force:true,maxRetries:10,retryDelay:50});}catch{}});return d;}
test('不凭等长步骤推断时间；精确价格覆盖优先、负价格拒绝',async t=>{const d=await fixture(t),dir=join(d,'antigravity','conversations');await mkdir(dir,{recursive:true});const db=new DatabaseSync(join(dir,'fixture.db'));db.exec('CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY,data BLOB);CREATE TABLE steps(idx INTEGER PRIMARY KEY,step_type INTEGER,metadata BLOB)');db.prepare('INSERT INTO gen_metadata VALUES(0,?)').run(W.encodeLengthDelimited(1,Buffer.concat([W.encodeString(19,'gemini-3.8-flash-n'),W.encodeLengthDelimited(4,W.encodeVarintField(2,1000000))])));db.prepare('INSERT INTO steps VALUES(99,15,?)').run(W.encodeLengthDelimited(1,W.encodeVarintField(1,Math.floor(Date.now()/1000))));db.close();const m=new UsageStatsManager({geminiDir:d,stateDir:d});await assert.rejects(m.savePricingTable({x:{model:'x',input:-1,output:1,cached:1}}),/无效/);await m.savePricingTable({'gemini-3.8-flash-n':{model:'gemini-3.8-flash-n',input:2,output:3,cached:1}});const s=await m.getUsageSummary(true);assert.equal(s.unknown_time_records,1);assert.equal(s.all_time.estimated_usd,0);assert.equal(s.today.totals.total_tokens,0);assert.equal(matchPricingKeys('gemini-3.8-flash-n'),'gemini-3.8-flash-n');assert.throws(()=>calculateEstimatedUsd(-1,0,0,{model:'x',input:1,output:1,cached:1}),/无效/);});
});
