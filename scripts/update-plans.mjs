#!/usr/bin/env node
/**
 * 알뜰폰 환승 판독기 — 요금제 데이터 갱신 스크립트
 *
 * 평생요금제닷컴(pyungyo.com) 공개 데이터(CC BY 4.0)를 내려받아
 * 앱이 바로 쓰는 슬림 데이터(data/plans.json)와 메타데이터(data/meta.json)를 만듭니다.
 *
 * - Node 20+ 내장 fetch만 사용합니다. (npm 패키지 0개)
 * - 내려받기·파싱·검증 중 하나라도 실패하면 종료 코드 1로 끝나고
 *   기존 data/plans.json, data/meta.json 은 절대 덮어쓰지 않습니다.
 * - 내용이 바뀌지 않았으면 파일을 쓰지 않고 "변경 없음"으로 끝납니다.
 *
 * 사용:
 *   node scripts/update-plans.mjs
 *   node scripts/update-plans.mjs --source https://pyungyo.com/open/plans.json --data-dir data
 *   (환경 변수 PLANS_SOURCE_URL, PLANS_DATA_DIR 로도 지정할 수 있습니다. 테스트용)
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

const DEFAULT_SOURCE = 'https://pyungyo.com/open/plans.json';
const SOURCE_PAGE = 'https://pyungyo.com/open/';
const MIN_PLANS = 100;
const FETCH_TIMEOUT_MS = 60_000;
const MAX_ATTEMPTS = 3;

/** 비교·필터에 쓰는 필드만 남기고 무거운 evidence 원문은 뺍니다. */
export const SLIM_FIELDS = [
  'id', 'type', 'brand', 'name', 'mno', 'network', 'fee', 'listFee', 'promoMonths', 'afterFee',
  'dataGb', 'dailyDataGb', 'dataUnlimited', 'qosKbps', 'voiceMin', 'voiceUnlimited',
  'smsCount', 'smsUnlimited', 'extraCallKind', 'extraCallMin', 'usimFree', 'usimWon',
  'tetheringKind', 'tetheringGb', 'bundleInternet', 'bundleMobile', 'dataSharing',
  'noCondition', 'signupUntil', 'feeSince', 'sourceUrl', 'pageUrl', 'checkedAt',
];

export const VALID_TYPES = ['lifetime', 'flat', 'limited', 'period', 'nodate'];
export const VALID_MNOS = ['SKT', 'KT', 'LGU'];

/** @param {{ sourceUrl?: string }} opts */
export function parseArgs(argv, env = process.env) {
  const args = { source: env.PLANS_SOURCE_URL || DEFAULT_SOURCE, dataDir: env.PLANS_DATA_DIR || path.join(PROJECT_ROOT, 'data'), force: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--source' && argv[i + 1]) { args.source = argv[i + 1]; i += 1; }
    else if (a.startsWith('--source=')) args.source = a.slice('--source='.length);
    else if (a === '--data-dir' && argv[i + 1]) { args.dataDir = path.resolve(argv[i + 1]); i += 1; }
    else if (a.startsWith('--data-dir=')) args.dataDir = path.resolve(a.slice('--data-dir='.length));
    else if (a === '--force') args.force = true;
    else if (a === '--help' || a === '-h') args.help = true;
  }
  return args;
}

/** KST 기준 "YYYY-MM-DD HH:MM" 문자열 */
export function formatKst(iso, date = null) {
  const d = date instanceof Date ? date : new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(d).reduce((acc, p) => { acc[p.type] = p.value; return acc; }, {});
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute} KST`;
}

/**
 * 응답 JSON 스키마를 검증합니다. 하나라도 어긋나면 ok:false.
 * - plans 는 배열이고 개수 >= 100
 * - 모든 행에 문자열 id·brand·name·mno, 유한한 숫자 fee(>=0), 알려진 type
 */
export function validatePayload(payload) {
  const errors = [];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, errors: ['응답 최상위가 JSON 객체가 아닙니다.'] };
  }
  const plans = payload.plans;
  if (!Array.isArray(plans)) {
    return { ok: false, errors: ['plans 배열이 없습니다.'] };
  }
  if (plans.length < MIN_PLANS) {
    errors.push(`plans 개수가 너무 적습니다: ${plans.length}개 (최소 ${MIN_PLANS}개).`);
  }
  let badRows = 0;
  const samples = [];
  for (let i = 0; i < plans.length; i += 1) {
    const p = plans[i];
    const bad = [];
    if (!p || typeof p !== 'object') {
      bad.push('행이 객체가 아님');
    } else {
      if (typeof p.id !== 'string' || !p.id.trim()) bad.push('id');
      if (typeof p.brand !== 'string' || !p.brand.trim()) bad.push('brand');
      if (typeof p.name !== 'string' || !p.name.trim()) bad.push('name');
      if (typeof p.mno !== 'string' || !VALID_MNOS.includes(p.mno)) bad.push('mno');
      if (typeof p.fee !== 'number' || !Number.isFinite(p.fee) || p.fee < 0) bad.push('fee');
      if (typeof p.type !== 'string' || !VALID_TYPES.includes(p.type)) bad.push('type');
    }
    if (bad.length) {
      badRows += 1;
      if (samples.length < 3) samples.push(`#${i}(${bad.join(',')})`);
    }
  }
  if (badRows > 0) {
    errors.push(`유효하지 않은 행 ${badRows}개 — 예: ${samples.join(' ')}`);
  }
  return { ok: errors.length === 0, errors, plans };
}

/** 행에서 SLIM_FIELDS 만 골라 순서를 고정합니다. */
export function toSlimPlans(plans) {
  return plans.map((p) => {
    const row = {};
    for (const key of SLIM_FIELDS) {
      row[key] = p[key] === undefined ? null : p[key];
    }
    return row;
  });
}

export function buildMeta(payload, slim, now = new Date()) {
  const byType = {};
  for (const t of VALID_TYPES) byType[t] = 0;
  const brands = new Set();
  let minChecked = null;
  let maxChecked = null;
  for (const p of slim) {
    byType[p.type] = (byType[p.type] || 0) + 1;
    brands.add(p.brand);
    if (p.checkedAt) {
      if (!minChecked || p.checkedAt < minChecked) minChecked = p.checkedAt;
      if (!maxChecked || p.checkedAt > maxChecked) maxChecked = p.checkedAt;
    }
  }
  return {
    updatedAt: payload.updatedAt || null,
    updatedAtKst: formatKst(payload.updatedAt),
    fetchedAt: now.toISOString(),
    fetchedAtKst: formatKst(null, now),
    count: slim.length,
    carriers: brands.size,
    carrierNames: [...brands].sort((a, b) => a.localeCompare(b, 'ko')),
    byType,
    checkedAtRange: { from: minChecked, to: maxChecked },
    columns: SLIM_FIELDS,
    source: DEFAULT_SOURCE,
    sourcePage: SOURCE_PAGE,
    attribution: payload.attribution || '평생요금제닷컴(pyungyo.com)',
    attributionFormat: payload.attributionFormat || '평생요금제닷컴(pyungyo.com) 집계, <checkedAt> 기준',
    license: 'CC BY 4.0',
    licenseUrl: payload.license || 'https://creativecommons.org/licenses/by/4.0/deed.ko',
    rightsNote: payload.rightsNote || null,
  };
}

async function readIfExists(file) {
  try { return await fs.readFile(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

/** 같은 폴더의 임시 파일에 쓰고 rename — 중간에 끊겨도 기존 파일이 깨지지 않습니다. */
async function writeAtomic(file, content) {
  const tmp = `${file}.tmp-${process.pid}`;
  await fs.writeFile(tmp, content, 'utf8');
  await fs.rename(tmp, file);
}

async function fetchWithRetry(url) {
  let lastError = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const res = await fetch(url, {
        headers: { accept: 'application/json', 'user-agent': 'mvno-calc-updater/1.0 (+https://hong-p.github.io/mvno-calc/)' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        redirect: 'follow',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
      const text = await res.text();
      let json;
      try { json = JSON.parse(text); } catch { throw new Error(`JSON 파싱 실패 (${text.length} bytes 수신)`); }
      return { json, bytes: Buffer.byteLength(text, 'utf8') };
    } catch (err) {
      lastError = err;
      if (attempt < MAX_ATTEMPTS) await new Promise((r) => setTimeout(r, attempt * 1500));
    }
  }
  throw lastError;
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const args = parseArgs(argv, env);
  if (args.help) {
    console.log('사용: node scripts/update-plans.mjs [--source URL] [--data-dir DIR] [--force]');
    return 0;
  }
  const plansPath = path.join(args.dataDir, 'plans.json');
  const metaPath = path.join(args.dataDir, 'meta.json');

  let fetched;
  try {
    fetched = await fetchWithRetry(args.source);
  } catch (err) {
    console.error(`[실패] 데이터를 내려받지 못했습니다: ${err.message}`);
    console.error('기존 data/plans.json, data/meta.json 은 그대로 두었습니다.');
    return 1;
  }

  const check = validatePayload(fetched.json);
  if (!check.ok) {
    console.error(`[실패] 응답 검증을 통과하지 못했습니다 (${args.source}):`);
    for (const msg of check.errors) console.error(`  - ${msg}`);
    console.error('기존 data/plans.json, data/meta.json 은 그대로 두었습니다.');
    return 1;
  }

  const slim = toSlimPlans(check.plans);
  const payload = fetched.json;
  const plansJson = JSON.stringify(slim);
  const meta = buildMeta({ ...payload }, slim);
  const metaJson = `${JSON.stringify(meta, null, 2)}\n`;

  const prevPlans = await readIfExists(plansPath);
  const prevMeta = await readIfExists(metaPath);
  const plansChanged = prevPlans !== plansJson;
  const metaMissing = prevMeta === null;

  if (!plansChanged && !metaMissing && !args.force) {
    console.log(`[변경 없음] 요금제 ${slim.length}개 · 내용이 기존 data/plans.json 과 같아 파일을 쓰지 않았습니다. (기준 ${meta.updatedAtKst || meta.updatedAt})`);
    return 0;
  }

  try {
    await fs.mkdir(args.dataDir, { recursive: true });
    await writeAtomic(plansPath, plansJson);
    await writeAtomic(metaPath, metaJson);
  } catch (err) {
    console.error(`[실패] 파일을 쓰지 못했습니다: ${err.message}`);
    return 1;
  }

  const sizeKb = (Buffer.byteLength(plansJson, 'utf8') / 1024).toFixed(0);
  console.log(`[완료] 요금제 ${slim.length}개 · 통신사 ${meta.carriers}곳 · 기준 ${meta.updatedAtKst || meta.updatedAt}`);
  console.log(`  유형: ${VALID_TYPES.map((t) => `${t} ${meta.byType[t] || 0}`).join(' / ')}`);
  console.log(`  data/plans.json ${sizeKb} KB (evidence 원문 제외) · data/meta.json ${Buffer.byteLength(metaJson, 'utf8')} bytes`);
  console.log(`  내려받은 응답 ${fetched.bytes} bytes · ${args.source}`);
  return 0;
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirectRun) {
  main().then((code) => { process.exitCode = code; }).catch((err) => {
    console.error('[실패] 예기치 않은 오류:', err);
    process.exitCode = 1;
  });
}
