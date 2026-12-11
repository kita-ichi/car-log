/**
 * 既定メンテ種別の**車両タイプごとの出し分け**(§6.2 の既定値表の注記 /
 * 画面設計書 S-05・S-10a)— 純粋関数のみ。UI・DBに依存しない。
 *
 * バイクには付いていない・他の項目と重複する既定種別があり、放っておくと
 * リマインダー設定にも S-05 の種別チップにも必ず並んでしまう(既定ルールは
 * 自動シードされるため)。そこで**その車両タイプに当てはまらない種別は出さない**。
 *
 * **データは消さない**(マイグレーションを書かない): すでに作られたルールも記録も
 * そのまま残し、**シードと表示の段**で外す。ユーザーが間隔を変えたルールを無言で
 * 消さずに済み、既存の車両にも新規の車両にも同じ判定が効く。
 *
 * **逃げ道**: その車両に**その種別の記録がすでにある**場合は出す。隠したせいで
 * 既存の記録が編集できなくなってはいけない(S-05 でアーカイブ済みのユーザー追加項目の
 * チップを編集画面でだけ復活させているのと同じ考え方。画面設計書 S-05「編集時」/
 * S-06 の申し送り#17)。
 */
import type { MaintenanceType, VehicleType } from '../types/models'
import { MAINTENANCE_TYPE_ORDER } from './labels'

/**
 * その車両タイプでは**出さない**既定種別。
 *
 * バイク(motorcycle)で2種別を外す理由:
 * - `wiper`(ワイパー交換)— バイクに**ワイパーという装備が無い**。
 *   間隔を設定しようが記録しようが実体が無く、既定ルールの枠を1つ無駄に取るだけ
 * - `tire_change`(タイヤ交換)— バイクのタイヤは「**フロントタイヤ**」「**リアタイヤ**」の
 *   2項目に分けた(`reminderPresets.ts` の `MOTORCYCLE_ITEM_PRESETS`)ので**重複する**。
 *   リアは駆動力を受けるぶん先に減るため1項目にまとめない、というのがその決定の理由で、
 *   まとめた「タイヤ交換」を並べるとその分け方が無意味になる
 *
 * **`tire_rotation`(タイヤローテーション)はバイクでも残す**: 装備が無いわけでも、
 * 前後別の項目と重複するわけでもない。**前後のタイヤを入れ替える人がいる**ため
 * (同一サイズの車種など)、必要な人が使えるように候補として残し、不要なら S-10 で
 * オフにできるようにする(= 迷ったら「隠さない」側に倒す)。
 *
 * 車(car)は従来どおり全種別を出す。
 */
export const HIDDEN_MAINTENANCE_TYPES: Record<VehicleType, readonly MaintenanceType[]> = {
  car: [],
  motorcycle: ['tire_change', 'wiper'],
}

/**
 * その車両タイプに当てはまる種別か。
 *
 * 「その他」(`other`)は分類なしの自由記述とユーザー追加項目の枠なので**常に true**
 * (ユーザー追加項目は車両ごとのマスタ §5.3b で、車両タイプで絞る必要がない)。
 */
export function isMaintenanceTypeAvailable(
  type: MaintenanceType,
  vehicleType: VehicleType,
): boolean {
  return !HIDDEN_MAINTENANCE_TYPES[vehicleType].includes(type)
}

/** その車両タイプに出す既定種別(§5.3 の type 順。`other` を含む) */
export function maintenanceTypesFor(vehicleType: VehicleType): MaintenanceType[] {
  return MAINTENANCE_TYPE_ORDER.filter((type) => isMaintenanceTypeAvailable(type, vehicleType))
}

/**
 * 表示・判定の対象にする種別か = **当てはまる、または記録がある**(逃げ道)。
 *
 * @param recordedTypes その車両に記録がある種別(配列でも Set でもよい)
 */
export function isMaintenanceTypeVisible(
  type: MaintenanceType,
  vehicleType: VehicleType,
  recordedTypes: Iterable<MaintenanceType> = [],
): boolean {
  if (isMaintenanceTypeAvailable(type, vehicleType)) return true
  for (const recorded of recordedTypes) {
    if (recorded === type) return true
  }
  return false
}

/**
 * 表示・判定に出すリマインダールールだけを残す(S-10 の一覧・ホームのバー・判定)。
 *
 * - ユーザー追加項目のルール(`other` + `customItemId`)は**常に残す**
 * - 既定種別は車両タイプに当てはまるものだけ。ただし**その車両にその種別の記録が
 *   あれば残す**(逃げ道。記録があるのに次回目安が出ないのは不自然なため)
 *
 * @param records その車両のメンテ記録(他車両のものを混ぜない)
 */
export function visibleReminderRules<
  T extends { maintenanceType: MaintenanceType; customItemId?: string },
>(
  rules: readonly T[],
  vehicleType: VehicleType,
  records: readonly { type: MaintenanceType }[] = [],
): T[] {
  const recorded = new Set(records.map((record) => record.type))
  return rules.filter(
    (rule) =>
      rule.customItemId !== undefined ||
      isMaintenanceTypeVisible(rule.maintenanceType, vehicleType, recorded),
  )
}
