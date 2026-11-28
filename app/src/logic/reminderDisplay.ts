/**
 * リマインダーの表示ロジック(F-12)— 純粋関数のみ。UI・DBに依存しない。
 * 参照: docs/design/デザインガイド.md 5.16.1〜5.16.5 /
 *       docs/design/画面設計書.md S-01「どの1件を出すか」・S-10「残り・超過の文言」
 *
 * **判定(ok/soon/overdue/unknown・次回目安・残り)は `logic/reminder.ts` の責務**で、
 * ここでは判定結果(`ReminderJudgement`)を**文言と並び順に変換するだけ**を行う。
 *
 * ここに置く理由: ホームのバーに「どの1件を出すか」と「残り/超過をどう書くか」は
 * 丸め・優先順の規則が多く、画面に素で書くとテストできない(CLAUDE.md 開発ルール)。
 */
import type { MaintenanceType } from '../types/models'
import {
  SOON_WITHIN_DAYS,
  SOON_WITHIN_KM,
  daysBetween,
  type ReminderJudgement,
  type ReminderStatus,
  type ReminderSummary,
  type ReminderUnknownReason,
} from './reminder'
import { MAINTENANCE_TYPE_ORDER } from './labels'

/** 3桁区切り(ui/format.ts の fmtInt と同じ表記。logic から ui は参照しない) */
const groupDigits = (n: number): string => Math.round(n).toLocaleString('ja-JP')

/** 'YYYY-MM-DD' → 「2026/11/09」(次回目安の表示。5.16.5) */
const slashDate = (date: string): string => date.replaceAll('-', '/')

// ---------------------------------------------------------------------------
// ステータスの表示(5.16.1 / 5.16.2)
// ---------------------------------------------------------------------------

/** ステータスの表示ラベル。バッジにするのは overdue / soon だけ(5.16.2) */
export const REMINDER_STATUS_LABELS: Record<ReminderStatus, string> = {
  overdue: '超過',
  soon: 'そろそろ',
  ok: '予定どおり',
  unknown: '未記録',
}

/** バッジで見せるステータス(= 注意が必要なもの)か */
export const isAlertStatus = (status: ReminderStatus): status is 'overdue' | 'soon' =>
  status === 'overdue' || status === 'soon'

/**
 * 基点の補足(S-10 の行3 などに添える短文)。
 *
 * 車検だけは記録が無くても車両の車検満了日で判定する例外があるため、
 * **その期限がどこから来たのか**を書けるようにする(設計書 S-01「例外: 車検」)。
 * 通常の記録由来・判定不可では補足しない(null)。
 */
export function reminderBasisNote(j: ReminderJudgement): string | null {
  return j.basis === 'inspection_expiry' ? '車検証の満了日から' : null
}

/** 判定不可の理由ごとの説明文(S-10 の行2。ホームには出さない) */
export function reminderUnknownText(reason: ReminderUnknownReason | undefined): string {
  switch (reason) {
    case 'no_odo':
      return '給油を記録すると残りの距離が分かります'
    case 'no_interval':
      return '距離・期間のどちらも設定されていません'
    default:
      return '前回の実施を記録すると次回目安が出ます'
  }
}

// ---------------------------------------------------------------------------
// 軸ごとのステータス(どちらの側を文言に出すかの判断。5.16.5)
// ---------------------------------------------------------------------------

/** 判定に使う2つの軸 */
export type ReminderAxis = 'distance' | 'date'

/**
 * 1つの軸のステータス。しきい値は `logic/reminder.ts` の定数をそのまま使う
 * (**残り0 は soon** = ちょうど到達。要件 §6.2 の境界と一致させる)。
 */
function axisStatus(remaining: number, threshold: number): Exclude<ReminderStatus, 'unknown'> {
  if (remaining < 0) return 'overdue'
  return remaining <= threshold ? 'soon' : 'ok'
}

/** 判定結果から軸ごとの残り量とステータスを取り出す(残りが出せない軸は含まれない) */
export function reminderAxes(
  j: ReminderJudgement,
): { axis: ReminderAxis; remaining: number; status: Exclude<ReminderStatus, 'unknown'> }[] {
  const axes: { axis: ReminderAxis; remaining: number; status: Exclude<ReminderStatus, 'unknown'> }[] =
    []
  if (j.remainingKm !== null) {
    axes.push({
      axis: 'distance',
      remaining: j.remainingKm,
      status: axisStatus(j.remainingKm, SOON_WITHIN_KM),
    })
  }
  if (j.remainingDays !== null) {
    axes.push({
      axis: 'date',
      remaining: j.remainingDays,
      status: axisStatus(j.remainingDays, SOON_WITHIN_DAYS),
    })
  }
  return axes
}

// ---------------------------------------------------------------------------
// 残り・超過の文言(5.16.5)
// ---------------------------------------------------------------------------

/** 期限ちょうど(残り0)の文言。「0km 超過」とは書かない(5.16.5) */
export const REMINDER_DUE_NOW_TEXT = '期限に到達'

/**
 * 超過日数の表記(5.16.5)。
 * 1〜59日 → 「18日」/ 60〜364日 → 「3ヶ月」(30日=1ヶ月で切り捨て)/
 * 365日以上 → 「1年2ヶ月」(ヶ月が0なら「1年」)
 */
export function formatOverdueDays(days: number): string {
  const d = Math.max(0, Math.round(days))
  if (d < 60) return `${d}日`
  if (d < 365) return `${Math.floor(d / 30)}ヶ月`
  const years = Math.floor(d / 365)
  const months = Math.floor((d - years * 365) / 30)
  return months === 0 ? `${years}年` : `${years}年${months}ヶ月`
}

/**
 * 残り・超過の要約文(ホームのバー / S-10 の行2)。
 *
 * - `overdue`: **超過している側だけ**を出す(「1,200km / 18日 超過」)
 * - `soon` / `ok`:
 *   - `mode: 'home'` … **ステータスを立てている側だけ**(立っていない側を併記すると
 *     「まだ先では?」と誤読させる。5.16.5)
 *   - `mode: 'list'` … 両側を併記(設定を見直す画面なので情報が多い方が有用)
 * - 出す側の残りが0(ちょうど到達)なら「期限に到達」
 * - `unknown`: 理由ごとの説明文(`reminderUnknownText`)
 */
export function formatReminderRemaining(j: ReminderJudgement, mode: 'home' | 'list'): string {
  if (j.status === 'unknown') return reminderUnknownText(j.reason)

  const axes = reminderAxes(j)
  if (axes.length === 0) return reminderUnknownText(j.reason)

  if (j.status === 'overdue') {
    const over = axes.filter((a) => a.status === 'overdue')
    const parts = over.map((a) =>
      a.axis === 'distance' ? `${groupDigits(-a.remaining)}km` : formatOverdueDays(-a.remaining),
    )
    return `${parts.join(' / ')} 超過`
  }

  // soon / ok: 出す側を決める(ホームは立っている側だけ・一覧は両側)
  const shown = mode === 'home' ? axes.filter((a) => a.status === j.status) : axes
  const target = shown.length > 0 ? shown : axes
  // どちらかがちょうど期限なら、残量の併記はせず「期限に到達」だけを出す
  if (target.some((a) => a.remaining === 0)) return REMINDER_DUE_NOW_TEXT
  const parts = target.map((a) =>
    a.axis === 'distance' ? `${groupDigits(a.remaining)}km` : `${a.remaining}日`,
  )
  return `あと ${parts.join(' / ')}`
}

/** 間隔の表記(5.16.5)「5,000km・6ヶ月ごと」/「5,000kmごと」/「24ヶ月ごと」 */
export function formatReminderInterval(rule: {
  intervalKm?: number | null
  intervalMonths?: number | null
}): string {
  const parts: string[] = []
  if (rule.intervalKm != null) parts.push(`${groupDigits(rule.intervalKm)}km`)
  if (rule.intervalMonths != null) parts.push(`${rule.intervalMonths}ヶ月`)
  return parts.length === 0 ? '間隔未設定' : `${parts.join('・')}ごと`
}

/**
 * 次回目安の表記(5.16.5)。
 * 「次回 48,200km」/「次回 2026/11/09」/「次回 48,200km / 2026/11/09」。
 * 基点の記録が無い(= 目安が出せない)場合は null。
 */
export function formatReminderNextDue(j: ReminderJudgement): string | null {
  const parts: string[] = []
  if (j.nextDueOdo !== null) parts.push(`${groupDigits(j.nextDueOdo)}km`)
  if (j.nextDueDate !== null) parts.push(slashDate(j.nextDueDate))
  return parts.length === 0 ? null : `次回 ${parts.join(' / ')}`
}

/**
 * S-10 の行3「`<間隔>`ごと ・ 次回 `<目安>`」。
 * 次回目安が出せない(未記録)ときは間隔だけにする(設計書 S-10)。
 *
 * 車検満了日から判定した場合は、次回日が間隔から計算したものではないため
 * 基点の補足を添える(「24ヶ月ごと ・ 次回 2026/12/05(車検証の満了日から)」)。
 */
export function formatReminderIntervalLine(
  rule: { intervalKm?: number | null; intervalMonths?: number | null },
  j: ReminderJudgement | null,
): string {
  const interval = formatReminderInterval(rule)
  const next = j ? formatReminderNextDue(j) : null
  if (next === null) return interval
  const note = j ? reminderBasisNote(j) : null
  return `${interval} ・ ${next}${note === null ? '' : `(${note})`}`
}

/** 前回の実施(S-10a の表示のみ欄)「2026/05/12 ・ 43,200km」 */
export function formatLastDone(record: { date: string; odo: number } | null): string | null {
  return record === null ? null : `${slashDate(record.date)} ・ ${groupDigits(record.odo)}km`
}

// ---------------------------------------------------------------------------
// 件数サマリ(S-09 の設定行 / S-10 の件数サマリ)
// ---------------------------------------------------------------------------

/** 件数サマリの1項目(色分けのため key を持つ) */
export interface ReminderCountPart {
  key: 'overdue' | 'soon' | 'unknown'
  text: string
}

/**
 * 件数サマリの項目(0件の種類は省略する。全部0なら空配列 = 行ごと非表示)。
 * `includeUnknown: false`(S-09)では未記録を数に出さない。
 */
export function reminderCountParts(
  summary: ReminderSummary,
  options: { includeUnknown?: boolean } = {},
): ReminderCountPart[] {
  const parts: ReminderCountPart[] = []
  if (summary.overdue > 0) parts.push({ key: 'overdue', text: `超過 ${summary.overdue}件` })
  if (summary.soon > 0) parts.push({ key: 'soon', text: `そろそろ ${summary.soon}件` })
  if ((options.includeUnknown ?? true) && summary.unknown > 0) {
    parts.push({ key: 'unknown', text: `未記録 ${summary.unknown}件` })
  }
  return parts
}

// ---------------------------------------------------------------------------
// ホーム(S-01)に出す1件の決定
// ---------------------------------------------------------------------------

/**
 * ホームに出す候補(= 警告)。`ok` と `unknown` は**ホームに出さない・件数にも数えない**
 * (設計書 S-01「前回の記録がない項目の扱い」)。
 */
export function homeAlerts(judgements: readonly ReminderJudgement[]): ReminderJudgement[] {
  return judgements.filter((j) => isAlertStatus(j.status))
}

/** 法定項目を優先する順位(車検 → 法定点検 → その他。設計書 S-01 の優先順②) */
function legalRank(type: MaintenanceType): number {
  if (type === 'shaken') return 0
  if (type === 'legal_inspection') return 1
  return 2
}

/** 既定種別の表順(§6.2)→ ユーザー追加項目。同率時の最終的な並び(優先順④) */
function typeOrderRank(type: MaintenanceType): number {
  const index = MAINTENANCE_TYPE_ORDER.indexOf(type)
  return index < 0 ? MAINTENANCE_TYPE_ORDER.length : index
}

/** 判定結果から距離間隔(km)を逆算する(次回目安ODO − 前回実施ODO) */
export function judgementIntervalKm(j: ReminderJudgement): number | null {
  if (j.nextDueOdo === null || j.lastRecord === null) return null
  const km = j.nextDueOdo - j.lastRecord.odo
  return km > 0 ? km : null
}

/** 判定結果から期間間隔(日)を逆算する(次回目安日 − 前回実施日。月末丸め込み) */
export function judgementIntervalDays(j: ReminderJudgement): number | null {
  if (j.nextDueDate === null || j.lastRecord === null) return null
  const days = daysBetween(j.lastRecord.date, j.nextDueDate)
  return days !== null && days > 0 ? days : null
}

/**
 * 「間隔に対してどれだけ食い込んでいるか」(設計書 S-01 の優先順③)。
 *
 * 距離 = `超過km ÷ intervalKm` / 期間 = `超過日数 ÷ 間隔日数`。
 * **大きいほど緊急**(超過が多い / 残りが少ない)。両方設定なら大きい方をスコアにする。
 * 間隔は判定結果から逆算する(ホームが追加のDB読み込みをしないため。申し送り#8)。
 */
export function overageRatio(j: ReminderJudgement): number {
  const ratios: number[] = []
  const km = judgementIntervalKm(j)
  if (j.remainingKm !== null && km !== null) ratios.push(-j.remainingKm / km)
  const days = judgementIntervalDays(j)
  if (j.remainingDays !== null && days !== null) ratios.push(-j.remainingDays / days)
  return ratios.length === 0 ? Number.NEGATIVE_INFINITY : Math.max(...ratios)
}

/** 並び替え用の重み(overdue を soon より先に出す。優先順①) */
const ALERT_WEIGHT: Record<ReminderStatus, number> = { overdue: 3, soon: 2, ok: 1, unknown: 0 }

/**
 * ホームのバーに出す1件を決める比較関数(設計書 S-01「どの1件を出すか」)。
 *
 * ① `overdue` > `soon` ② 同ステータス内は法定項目(車検 → 法定点検)を優先
 * ③ 間隔に対する食い込みが大きい順 ④ 既定種別の表順 → 項目キー(安定化)
 *
 * `logic/reminder.ts` の `compareReminderUrgency`(しきい値基準の緊急度順)とは
 * 別の規則。S-10 の一覧は固定順なので、この比較はホームの1件選びにだけ使う。
 */
export function compareHomePriority(a: ReminderJudgement, b: ReminderJudgement): number {
  return (
    ALERT_WEIGHT[b.status] - ALERT_WEIGHT[a.status] ||
    legalRank(a.target.type) - legalRank(b.target.type) ||
    overageRatio(b) - overageRatio(a) ||
    typeOrderRank(a.target.type) - typeOrderRank(b.target.type) ||
    a.targetKey.localeCompare(b.targetKey)
  )
}

/** ホームのバーに出す最優先の1件。警告が0件なら null(= バーを描かない) */
export function pickHomeReminder(
  judgements: readonly ReminderJudgement[],
): ReminderJudgement | null {
  const alerts = homeAlerts(judgements)
  if (alerts.length === 0) return null
  return [...alerts].sort(compareHomePriority)[0]
}

/**
 * バー右端のラベル(= 遷移先の予告。5.16.3)。
 * 1件 → 「記録する」(S-05 へ)/ 2件以上 → 「ほか◯件」(S-10 へ)
 */
export function reminderBarActionLabel(alertCount: number): string {
  return alertCount <= 1 ? '記録する' : `ほか${alertCount - 1}件`
}
