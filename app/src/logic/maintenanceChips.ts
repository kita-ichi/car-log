/**
 * S-05 メンテ入力の種別チップの構成(F-12)— 純粋関数のみ。
 * 参照: docs/design/画面設計書.md S-05「種別チップの構成(リマインダーのユーザー追加項目を含む)」
 *
 * 並びは**固定**(位置が動かないことを優先する):
 *   ① 既定8種(§5.3 の type 順)→ ② ユーザー追加項目(追加順)→ ③「その他」は常に末尾
 *
 * ユーザー追加項目は S-05 で記録できなければリマインダーがリセットされないため、
 * **無効(オフ)の項目もチップには出す**(通知は不要でも記録はしたい)。
 */
import type { MaintenanceType } from '../types/models'
import { MAINTENANCE_TYPE_LABELS, MAINTENANCE_TYPE_ORDER } from './labels'
import { maintenanceTargetKey } from './reminder'

/** チップ1つ。`key` は対象のキー(`maintenanceTargetKey`)と同じ形 */
export interface MaintenanceChip {
  key: string
  label: string
  type: MaintenanceType
  /** ユーザー追加項目のときだけ(type: 'other' と組) */
  customItemId?: string
}

/**
 * チップの総数の上限(≒4行)。これを超えたら末尾を「+ ほか◯件を表示」に畳む。
 * 「その他」チップは折りたたみ中も常に表示する。
 */
export const MAINTENANCE_CHIP_LIMIT = 16

/** 「その他」(分類なし)のチップキー */
export const OTHER_CHIP_KEY = maintenanceTargetKey({ type: 'other' })

/** 既定8種 → ユーザー追加項目(追加順)→「その他」の順でチップを並べる */
export function maintenanceChips(
  items: readonly { id: string; name: string }[] = [],
): MaintenanceChip[] {
  const builtin = MAINTENANCE_TYPE_ORDER.filter((type) => type !== 'other').map((type) => ({
    key: maintenanceTargetKey({ type }),
    label: MAINTENANCE_TYPE_LABELS[type],
    type,
  }))
  const custom = items.map((item) => ({
    key: maintenanceTargetKey({ type: 'other' as MaintenanceType, customItemId: item.id }),
    label: item.name,
    type: 'other' as MaintenanceType,
    customItemId: item.id,
  }))
  return [
    ...builtin,
    ...custom,
    { key: OTHER_CHIP_KEY, label: MAINTENANCE_TYPE_LABELS.other, type: 'other' as MaintenanceType },
  ]
}

/**
 * 表示するチップと、畳んだ件数を返す。
 *
 * - 総数が上限以下、または `expanded` なら全部出す(`hiddenCount: 0`)
 * - 畳むときは「その他」と「+ ほか◯件を表示」の2枠を残して先頭から詰める
 * - **選択中のチップが畳まれる位置にある場合は全部出す**(選択が見えないのを防ぐ)
 */
export function visibleMaintenanceChips(
  chips: readonly MaintenanceChip[],
  options: { expanded?: boolean; selectedKey?: string | null } = {},
): { visible: MaintenanceChip[]; hiddenCount: number } {
  const all = { visible: [...chips], hiddenCount: 0 }
  if (options.expanded || chips.length <= MAINTENANCE_CHIP_LIMIT) return all

  // 末尾の「その他」は常に出すので、畳む対象はそれ以外
  const rest = chips.filter((chip) => chip.key !== OTHER_CHIP_KEY)
  const other = chips.filter((chip) => chip.key === OTHER_CHIP_KEY)
  const shownCount = MAINTENANCE_CHIP_LIMIT - other.length - 1 // -1 = 「+ ほか◯件を表示」の枠
  const shown = rest.slice(0, shownCount)
  const hidden = rest.slice(shownCount)
  if (options.selectedKey && hidden.some((chip) => chip.key === options.selectedKey)) return all
  return { visible: [...shown, ...other], hiddenCount: hidden.length }
}

/**
 * 選択中のチップキーが候補に残っているか(車両切り替え時の選択解除の判定)。
 * 対象車両を変えるとチップもその車両の追加項目に差し替わるため、
 * **新しい車両に無いチップは選択を解除する**(デザインガイド5.14 と同じ流儀)。
 */
export function isChipAvailable(
  chips: readonly MaintenanceChip[],
  selectedKey: string | null,
): boolean {
  return selectedKey !== null && chips.some((chip) => chip.key === selectedKey)
}
