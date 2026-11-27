/**
 * ドメイン語彙の日本語ラベル(§5.3)
 *
 * UI表示とデータエクスポート(CSV)の両方で使うため logic 層に置く
 * (ui/format.ts から再エクスポートしており、UI側の import 経路は従来どおり)。
 */
import type { MaintenanceType } from '../types/models'

/** メンテナンス種別の表示名(§5.3) */
export const MAINTENANCE_TYPE_LABELS: Record<MaintenanceType, string> = {
  oil_change: 'オイル交換',
  oil_filter: 'オイルフィルタ',
  tire_change: 'タイヤ交換',
  tire_rotation: 'タイヤローテーション',
  shaken: '車検',
  legal_inspection: '法定点検',
  battery: 'バッテリー交換',
  wiper: 'ワイパー交換',
  other: 'その他',
}

/**
 * 既定9種の並び順(リポジトリの一覧順の基準)。
 * `MAINTENANCE_TYPE_LABELS` の定義順と同じで、'other' は末尾。
 */
export const MAINTENANCE_TYPE_ORDER: readonly MaintenanceType[] = [
  'oil_change',
  'oil_filter',
  'tire_change',
  'tire_rotation',
  'shaken',
  'legal_inspection',
  'battery',
  'wiper',
  'other',
]

/** メンテ記録の表示名(その他は typeLabel を優先) */
export const maintenanceLabel = (type: MaintenanceType, typeLabel?: string): string =>
  type === 'other' && typeLabel ? typeLabel : MAINTENANCE_TYPE_LABELS[type]

/**
 * メンテ項目の表示名(既定9種 + ユーザー追加項目 §5.3b)。
 *
 * リマインダー(F-12)は記録を持たないルールも表示するため、`typeLabel` の写しが
 * 無い対象(= ルール)でも項目名を出せるようにマスタから引く。
 *
 * 解決順: 既定9種はそのラベル → ユーザー追加項目は `items` の名前 →
 * マスタに無ければ `typeLabel`(記録側の写し)→ 最後は「その他」。
 *
 * @param items `maintenanceItemRepository.listByVehicle()` の結果(アーカイブ含む)
 */
export function maintenanceTargetLabel(
  target: { type: MaintenanceType; customItemId?: string; typeLabel?: string },
  items: readonly { id: string; name: string }[] = [],
): string {
  if (target.type !== 'other') return MAINTENANCE_TYPE_LABELS[target.type]
  if (target.customItemId) {
    const found = items.find((item) => item.id === target.customItemId)
    if (found) return found.name
  }
  return maintenanceLabel('other', target.typeLabel)
}
