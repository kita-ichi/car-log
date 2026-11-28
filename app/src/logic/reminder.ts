/**
 * リマインダー判定(F-12)— 純粋関数のみ。UI・DBに依存しない。
 * 参照: docs/要件定義書.md F-12 / §5.4 ReminderRule / §6.2 リマインダー判定
 *
 * 判定の骨格(§6.2):
 *   次回目安 = **同項目の最新メンテ記録**の (ODO + intervalKm) / (日付 + intervalMonths)
 *   - 距離・期間の両方が設定されていれば **早く到達する方**を期限とする
 *   - ステータスは ok / soon(残り500km以内 または 残り2週間以内)/ overdue(超過)
 *   - 判定できない場合は **unknown**(基点の記録が無い・現在ODOが分からない)を返し、
 *     「どう表示するか」は呼び出し側(UI)に委ねる
 *
 * 例外: 車検(shaken)の基点(設計書 S-01「例外: 車検」/ 申し送り#7):
 *   車検だけは記録が無くても車両の `inspectionExpiry`(車検満了日)を期限として判定する。
 *   優先順は ①同項目の最新メンテ記録(+間隔)→ ②`inspectionExpiry` → ③ unknown。
 *
 * 「同項目」の突き合わせ(§5.3b):
 *   既定9種は `type` で、ユーザー追加項目は `customItemId` で突き合わせる。
 *   自由記述の `typeLabel` は**キーにしない**(表記ゆれ・改名で対応が切れるため)。
 */
import type { MaintenanceType } from '../types/models'

// ---------------------------------------------------------------------------
// しきい値(§5.4)
// ---------------------------------------------------------------------------

/**
 * 「そろそろ」と見なす残り距離(km)。**残り0km(ちょうど)も soon**、
 * マイナス(超過)は overdue。設定での変更は今回スコープ外(定数)。
 */
export const SOON_WITHIN_KM = 500

/** 「そろそろ」と見なす残り日数。2週間ちょうど(14日)も soon */
export const SOON_WITHIN_DAYS = 14

// ---------------------------------------------------------------------------
// 判定対象(既定種別 / ユーザー追加項目)
// ---------------------------------------------------------------------------

/** 判定の突き合わせ対象。ユーザー追加項目は `{ type: 'other', customItemId }` */
export interface MaintenanceTarget {
  type: MaintenanceType
  /** type === 'other' のときのユーザー追加項目ID(§5.3b MaintenanceItem) */
  customItemId?: string
}

/**
 * 対象を1本の文字列キーにする(Map のキー・UIのグルーピング用)。
 *
 * - 既定9種:        `'builtin:oil_change'`
 * - ユーザー追加項目: `'custom:<itemId>'`
 * - 分類なしの「その他」(customItemId が無い 'other'): `'builtin:other'`
 *   — 複数の項目が混ざるため**リマインダーの対象にはできない**(ルール作成時に拒否する)
 */
export function maintenanceTargetKey(target: MaintenanceTarget): string {
  return target.type === 'other' && target.customItemId
    ? `custom:${target.customItemId}`
    : `builtin:${target.type}`
}

/** 2つの対象が同じ項目を指すか */
export function isSameTarget(a: MaintenanceTarget, b: MaintenanceTarget): boolean {
  return maintenanceTargetKey(a) === maintenanceTargetKey(b)
}

/** ルール(`maintenanceType`)から対象を取り出す */
export function ruleTarget(rule: {
  maintenanceType: MaintenanceType
  customItemId?: string
}): MaintenanceTarget {
  return { type: rule.maintenanceType, ...(rule.customItemId ? { customItemId: rule.customItemId } : {}) }
}

/** メンテ記録(`type`)から対象を取り出す(履歴のグルーピングにも使える) */
export function recordTarget(record: {
  type: MaintenanceType
  customItemId?: string
}): MaintenanceTarget {
  return { type: record.type, ...(record.customItemId ? { customItemId: record.customItemId } : {}) }
}

// ---------------------------------------------------------------------------
// 日付計算
// ---------------------------------------------------------------------------

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

/** 'YYYY-MM-DD' → [年, 月(1〜12), 日]。実在しない日付は null */
function parseDateParts(date: string): [number, number, number] | null {
  const match = DATE_PATTERN.exec(date)
  if (!match) return null
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const probe = new Date(y, m - 1, d)
  // 2026-02-30 のような実在しない日付を弾く(Date は 3/2 に繰り越してしまう)
  if (probe.getFullYear() !== y || probe.getMonth() !== m - 1 || probe.getDate() !== d) return null
  return [y, m, d]
}

const formatDate = (y: number, m: number, d: number): string =>
  `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`

/**
 * 'YYYY-MM-DD' に月を加算する。不正な日付・不正な月数は null。
 *
 * **月末の扱い**: 加算先の月に同じ日が無ければ**その月の末日に丸める**
 * (1/31 + 1ヶ月 = 2/28、うるう年なら 2/29。2/29 + 12ヶ月 = 翌年 2/28)。
 * 「1ヶ月後」をユーザーが見て不自然にならない一般的な数え方で、
 * 翌月1日に繰り越す Date の既定挙動は使わない。
 */
export function addMonths(date: string, months: number): string | null {
  const parts = parseDateParts(date)
  if (!parts || !Number.isInteger(months)) return null
  const [y, m, d] = parts
  const shifted = new Date(y, m - 1 + months, 1)
  // new Date(年, 月+1, 0) = その月の末日(月末オーバーフローを避ける常套手段)
  const lastDay = new Date(shifted.getFullYear(), shifted.getMonth() + 1, 0).getDate()
  return formatDate(shifted.getFullYear(), shifted.getMonth() + 1, Math.min(d, lastDay))
}

/**
 * 端末ローカルの今日 'YYYY-MM-DD'(判定の既定の基準日)。
 * UTC ではなく端末のローカル日付で数える(ユーザーの「今日」と一致させる)。
 */
export function localToday(now: Date = new Date()): string {
  return formatDate(now.getFullYear(), now.getMonth() + 1, now.getDate())
}

/**
 * from → to の日数差(to が未来なら正)。どちらかが不正な日付なら null。
 *
 * 暦日の差で数える(時刻・タイムゾーン・夏時間に左右されないよう UTC で引く)。
 */
export function daysBetween(from: string, to: string): number | null {
  const a = parseDateParts(from)
  const b = parseDateParts(to)
  if (!a || !b) return null
  const ms = Date.UTC(b[0], b[1] - 1, b[2]) - Date.UTC(a[0], a[1] - 1, a[2])
  return Math.round(ms / 86_400_000)
}

// ---------------------------------------------------------------------------
// 現在ODOの推定(§6.2)
// ---------------------------------------------------------------------------

/**
 * 現在の走行距離(ODO)を推定する(§6.2)。
 *
 * 優先順:
 *   1. 対象車両の**最新の給油記録のODO**
 *   2. 給油記録が無ければ車両の `initialOdo`(任意項目なので未設定もあり得る)
 *   3. どちらも無ければ **null = 距離による判定は不可**(期間だけで判定する)
 *
 * メンテ記録のODOは基準に使わない(§6.2 の定義どおり)。そのため
 * 「給油より後にメンテだけ記録した」直後は現在ODOがやや低く見積もられ得るが、
 * 判定が早まる(安全側に出る)ことはない。
 */
export function estimateCurrentOdo(source: {
  /** 最新の給油記録のODO(`fuelRecordRepository.latestByVehicle()` の odo) */
  latestFuelOdo?: number | null
  /** 車両の登録時ODO(任意項目) */
  initialOdo?: number | null
}): number | null {
  if (typeof source.latestFuelOdo === 'number') return source.latestFuelOdo
  if (typeof source.initialOdo === 'number') return source.initialOdo
  return null
}

// ---------------------------------------------------------------------------
// 既定ルール(§6.2 初期ルール既定値)
// ---------------------------------------------------------------------------

/** 既定ルール1件の内容(車両追加時にセットする雛形) */
export interface DefaultReminderRule {
  maintenanceType: MaintenanceType
  intervalKm?: number
  intervalMonths?: number
}

/**
 * 新規車両にセットする既定ルール(§6.2 の既定値表そのまま)。
 * ユーザーは変更・無効化・削除できる(削除したものは復活させない)。
 */
export const DEFAULT_REMINDER_RULES: readonly DefaultReminderRule[] = [
  { maintenanceType: 'oil_change', intervalKm: 5000, intervalMonths: 6 },
  { maintenanceType: 'oil_filter', intervalKm: 10000, intervalMonths: 12 },
  { maintenanceType: 'tire_rotation', intervalKm: 5000 },
  { maintenanceType: 'shaken', intervalMonths: 24 },
  { maintenanceType: 'legal_inspection', intervalMonths: 12 },
  { maintenanceType: 'battery', intervalMonths: 36 },
  { maintenanceType: 'wiper', intervalMonths: 12 },
]

// ---------------------------------------------------------------------------
// 判定
// ---------------------------------------------------------------------------

/**
 * 判定ステータス(§5.4)。
 * `unknown` = **判定不可**(表示の決め方は呼び出し側。理由は `reason` を見る)
 */
export type ReminderStatus = 'ok' | 'soon' | 'overdue' | 'unknown'

/**
 * 判定不可の理由:
 * - `no_record`: 同項目のメンテ記録が1件も無い(次回目安の基点が無い)。
 *   車検(shaken)では車両の `inspectionExpiry` も無い場合だけこれになる
 * - `no_odo`:    距離だけのルールで現在ODOが不明(給油記録も initialOdo も無い)
 * - `no_interval`: 距離・期間のどちらも設定されていない(通常はリポジトリが弾く)
 */
export type ReminderUnknownReason = 'no_record' | 'no_odo' | 'no_interval'

/** 期限を決めた軸(早く到達する方) */
export type ReminderDueBy = 'distance' | 'date'

/**
 * 次回目安の基点(= 期限をどこから決めたか)。UIの補足表示に使える。
 *
 * - `record`:            同項目の最新メンテ記録 + 間隔(通常の判定)
 * - `inspection_expiry`: 車両の `inspectionExpiry`(車検満了日)**そのもの**。
 *   車検(shaken)に記録が1件も無いときだけの例外(設計書 S-01 / 申し送り#7)。
 *   UIは「車検証の満了日から」のような補足を添えられる
 */
export type ReminderBasis = 'record' | 'inspection_expiry'

/** 判定に必要なルールのフィールド(ReminderRule のサブセット) */
export interface ReminderRuleForCalc {
  id: string
  vehicleId: string
  maintenanceType: MaintenanceType
  customItemId?: string
  intervalKm?: number
  intervalMonths?: number
  isEnabled: boolean
}

/** 判定に必要なメンテ記録のフィールド(MaintenanceRecord のサブセット) */
export interface MaintenanceRecordForCalc {
  id: string
  vehicleId: string
  type: MaintenanceType
  customItemId?: string
  /** 'YYYY-MM-DD' */
  date: string
  odo: number
  /**
   * 表示名の写し。**突き合わせには一切使わない**(表記ゆれで項目が割れるため)。
   * `MaintenanceRecord` をそのまま渡せるように受け付けているだけ。
   */
  typeLabel?: string
  /** 同日・同ODO時の並び安定化に使用(任意) */
  createdAt?: string
}

/** 判定の前提 */
export interface ReminderContext {
  /** 対象車両。**他車両のルール・記録は無視する**(混ざらないことの保証) */
  vehicleId: string
  /** 現在ODO(`estimateCurrentOdo()` の結果)。null = 距離判定は不可 */
  currentOdo: number | null
  /** 「今日」の 'YYYY-MM-DD' */
  today: string
  /**
   * 対象車両の車検満了日 'YYYY-MM-DD'(`Vehicle.inspectionExpiry`)。
   *
   * **車検(shaken)に記録が1件も無いときだけ**期限の代用に使う(設計書 S-01 の例外)。
   * S-08 でユーザーが明示入力した日付のみが入る想定で、初度登録年月・登録時ODOからの
   * 推定は行わない(申し送り#7)。未設定・不正な日付は代用しない。
   */
  inspectionExpiry?: string | null
}

/** ルール1件の判定結果 */
export interface ReminderJudgement {
  /** 対象ルールのID */
  ruleId: string
  /** 対象項目のキー(`maintenanceTargetKey()`。UIのラベル解決・グルーピングに使う) */
  targetKey: string
  /** 対象項目 */
  target: MaintenanceTarget
  status: ReminderStatus
  /** status === 'unknown' のときだけ入る理由 */
  reason?: ReminderUnknownReason
  /**
   * 期限をどこから決めたか。基点が無く判定できなかった場合は null。
   * `'inspection_expiry'` のとき `lastRecord` は null で、`nextDueDate` は
   * 車検満了日そのもの(間隔を足していない)。
   */
  basis: ReminderBasis | null
  /** 基点にした同項目の最新メンテ記録(無ければ null) */
  lastRecord: { id: string; date: string; odo: number } | null
  /** 次回目安ODO(km)。距離間隔が無い・基点が無い場合は null */
  nextDueOdo: number | null
  /** 残り距離(km)。マイナス = 超過。現在ODO不明・距離間隔なしは null */
  remainingKm: number | null
  /** 次回目安日 'YYYY-MM-DD'。期間間隔が無い・基点が無い場合は null */
  nextDueDate: string | null
  /** 残り日数。マイナス = 超過。期間間隔なしは null */
  remainingDays: number | null
  /** 早く到達する方の軸(判定に使った軸)。判定不可なら null */
  dueBy: ReminderDueBy | null
}

/** 残り量としきい値からステータスを決める(残り0 = ちょうど到達 は soon / 超過のみ overdue) */
function statusFromRemaining(remaining: number, threshold: number): Exclude<ReminderStatus, 'unknown'> {
  if (remaining < 0) return 'overdue'
  return remaining <= threshold ? 'soon' : 'ok'
}

/** 並び替え・比較用の重み(unknown が最も低い = 末尾) */
const STATUS_WEIGHT: Record<ReminderStatus, number> = { overdue: 3, soon: 2, ok: 1, unknown: 0 }

/** 一覧と同じ並び(日付降順 → ODO降順 → createdAt降順)。先頭が「最新」 */
function compareRecordDesc(a: MaintenanceRecordForCalc, b: MaintenanceRecordForCalc): number {
  return (
    b.date.localeCompare(a.date) ||
    b.odo - a.odo ||
    (b.createdAt ?? '').localeCompare(a.createdAt ?? '')
  )
}

/**
 * 車検(shaken)の基点として代用できる車検満了日(設計書 S-01「例外: 車検」/ 申し送り#7)。
 *
 * 車検以外の種別、満了日が未設定・不正な日付の場合は null(= 代用しない)。
 * 返すのは**満了日そのもの**で、呼び出し側は間隔を加算しない。
 */
function inspectionExpiryBasis(
  target: MaintenanceTarget,
  context: ReminderContext,
): string | null {
  if (target.type !== 'shaken') return null
  const expiry = context.inspectionExpiry
  if (typeof expiry !== 'string' || parseDateParts(expiry) === null) return null
  return expiry
}

/** 同項目の最新記録。無ければ null */
function findLatestRecord(
  records: readonly MaintenanceRecordForCalc[],
  target: MaintenanceTarget,
): MaintenanceRecordForCalc | null {
  const matched = records.filter((r) => isSameTarget(recordTarget(r), target))
  if (matched.length === 0) return null
  return [...matched].sort(compareRecordDesc)[0]
}

/**
 * ルール1件を判定する。
 *
 * `records` には**対象車両の全メンテ記録**を渡してよい(同項目の最新だけを使う)。
 * 無効化されたルール(`isEnabled: false`)もここでは判定する —
 * 除外は `evaluateReminders()` 側の責務。
 */
export function judgeReminder(
  rule: ReminderRuleForCalc,
  records: readonly MaintenanceRecordForCalc[],
  context: ReminderContext,
): ReminderJudgement {
  const target = ruleTarget(rule)
  const base: ReminderJudgement = {
    ruleId: rule.id,
    targetKey: maintenanceTargetKey(target),
    target,
    status: 'unknown',
    basis: null,
    lastRecord: null,
    nextDueOdo: null,
    remainingKm: null,
    nextDueDate: null,
    remainingDays: null,
    dueBy: null,
  }

  const hasKm = typeof rule.intervalKm === 'number' && rule.intervalKm > 0
  const hasMonths = typeof rule.intervalMonths === 'number' && rule.intervalMonths > 0
  if (!hasKm && !hasMonths) return { ...base, reason: 'no_interval' }

  // --- 基点を決める: ①同項目の最新記録 → ②車検満了日 → ③判定不可(§6.2 / S-01)---
  //
  // 同一車両の記録だけを基点にする(複数車両が混ざらないことの保証)
  const own = records.filter((r) => r.vehicleId === context.vehicleId)
  const last = findLatestRecord(own, target)
  // 車検は記録が無くても満了日で判定できる(記録が無い他の種別は判定不可のまま)
  const expiry = last ? null : inspectionExpiryBasis(target, context)
  //
  // **記録を満了日より優先する理由**: 満了日(`Vehicle.inspectionExpiry`)はユーザーが
  // 手で入れる値なので、車検を受けた後に更新し忘れることがある。記録(実施の事実)を
  // 先に見ないと、古い満了日に引きずられていつまでも「超過」を出し続けてしまう。
  if (!last && expiry === null) return { ...base, reason: 'no_record' }

  const basis: ReminderBasis = last ? 'record' : 'inspection_expiry'
  const lastRecord = last ? { id: last.id, date: last.date, odo: last.odo } : null

  // --- 距離の軸 ---
  // 基点ODOは記録しか持たない。満了日由来では距離側は出せない
  // (距離間隔が設定されていても期間だけで判定する = §6.2 の「距離側が不明」と同じ扱い)
  const nextDueOdo = hasKm && last ? last.odo + rule.intervalKm! : null
  const remainingKm =
    nextDueOdo !== null && context.currentOdo !== null ? nextDueOdo - context.currentOdo : null

  // --- 期間の軸 ---
  // 記録由来は「実施日 + intervalMonths」。満了日由来は**満了日が期限そのもの**なので加算しない
  const nextDueDate = last
    ? hasMonths
      ? addMonths(last.date, rule.intervalMonths!)
      : null
    : expiry
  const remainingDays = nextDueDate !== null ? daysBetween(context.today, nextDueDate) : null

  const axes: { dueBy: ReminderDueBy; status: Exclude<ReminderStatus, 'unknown'>; ratio: number }[] = []
  if (remainingKm !== null) {
    axes.push({
      dueBy: 'distance',
      status: statusFromRemaining(remainingKm, SOON_WITHIN_KM),
      ratio: remainingKm / SOON_WITHIN_KM,
    })
  }
  if (remainingDays !== null) {
    axes.push({
      dueBy: 'date',
      status: statusFromRemaining(remainingDays, SOON_WITHIN_DAYS),
      ratio: remainingDays / SOON_WITHIN_DAYS,
    })
  }

  const measured = { ...base, basis, lastRecord, nextDueOdo, remainingKm, nextDueDate, remainingDays }

  // 判定できる軸が1つも無い: 距離だけのルールで現在ODOが不明なケース
  if (axes.length === 0) {
    return { ...measured, reason: hasKm && context.currentOdo === null ? 'no_odo' : 'no_interval' }
  }

  // 「早く到達する方」= しきい値に対する余裕(ratio)が小さい軸。
  // 同値なら距離を優先(結果を一意にするための取り決め)
  const urgent = axes.reduce((a, b) => (b.ratio < a.ratio ? b : a))
  // 期限はもっとも進んでいる軸が決める(= ステータスは重い方)
  const status = axes.reduce((a, b) => (STATUS_WEIGHT[b.status] > STATUS_WEIGHT[a.status] ? b : a)).status

  return { ...measured, status, dueBy: urgent.dueBy }
}

/**
 * 車両のリマインダーを一括判定する(ホーム S-01 の警告・S-10 の一覧用)。
 *
 * - **無効化されたルール(`isEnabled: false`)は結果に含まれない**(判定対象外)
 * - 他車両のルール・記録は無視する(`context.vehicleId` のものだけを使う)
 * - 並びは緊急度の高い順(overdue → soon → ok → unknown)。同じステータス内は
 *   期限に近い順、最後に項目キーで安定化する
 */
export function evaluateReminders(
  rules: readonly ReminderRuleForCalc[],
  records: readonly MaintenanceRecordForCalc[],
  context: ReminderContext,
): ReminderJudgement[] {
  return rules
    .filter((rule) => rule.isEnabled && rule.vehicleId === context.vehicleId)
    .map((rule) => judgeReminder(rule, records, context))
    .sort(compareReminderUrgency)
}

/** 緊急度の比較(`evaluateReminders` の並び順。UIで再ソートする場合にも使える) */
export function compareReminderUrgency(a: ReminderJudgement, b: ReminderJudgement): number {
  const weight = STATUS_WEIGHT[b.status] - STATUS_WEIGHT[a.status]
  if (weight !== 0) return weight
  return urgencyRatio(a) - urgencyRatio(b) || a.targetKey.localeCompare(b.targetKey)
}

/** しきい値に対する余裕(小さいほど緊急)。判定不可は末尾に寄せる */
function urgencyRatio(j: ReminderJudgement): number {
  const ratios: number[] = []
  if (j.remainingKm !== null) ratios.push(j.remainingKm / SOON_WITHIN_KM)
  if (j.remainingDays !== null) ratios.push(j.remainingDays / SOON_WITHIN_DAYS)
  return ratios.length === 0 ? Number.POSITIVE_INFINITY : Math.min(...ratios)
}

/** 判定結果の件数サマリ(ホームのバッジ表示用) */
export interface ReminderSummary {
  overdue: number
  soon: number
  ok: number
  unknown: number
  /** 注意が必要な件数(overdue + soon)。0 なら警告を出さなくてよい */
  alerts: number
}

/** 判定結果をステータス別に数える(S-01 の「超過◯件・そろそろ◯件」) */
export function summarizeReminders(judgements: readonly ReminderJudgement[]): ReminderSummary {
  const summary: ReminderSummary = { overdue: 0, soon: 0, ok: 0, unknown: 0, alerts: 0 }
  for (const j of judgements) summary[j.status]++
  summary.alerts = summary.overdue + summary.soon
  return summary
}
