/**
 * S-05 メンテ入力の種別チップの構成(F-12 / F-23)— 純粋関数のみ。
 * 参照: docs/design/画面設計書.md S-05「種別チップの構成(リマインダーのユーザー追加項目を含む)」
 *       「種別チップ一覧の折りたたみ」/ デザインガイド 5.17
 *
 * 並びは**固定**(位置が動かないことを優先する):
 *   ① 既定8種(§5.3 の type 順)→ ② ユーザー追加項目(追加順)→ ③「その他」は常に末尾
 *
 * ユーザー追加項目は S-05 で記録できなければリマインダーがリセットされないため、
 * **無効(オフ)の項目もチップには出す**(通知は不要でも記録はしたい)。
 *
 * **種別は複数選択**(F-23 同時実施)。選択は `key` の集合で持ち、保存時に
 * `selectedChipTargets()` で項目の配列に変換する(1項目 = 1レコード)。
 */
import type { MaintenanceType, VehicleType } from '../types/models'
import { MAINTENANCE_TYPE_LABELS, MAINTENANCE_TYPE_ORDER } from './labels'
import { isMaintenanceTypeVisible } from './maintenanceTypeAvailability'
import { maintenanceTargetKey } from './reminder'

/** チップ1つ。`key` は対象のキー(`maintenanceTargetKey`)と同じ形 */
export interface MaintenanceChip {
  key: string
  label: string
  type: MaintenanceType
  /** ユーザー追加項目のときだけ(type: 'other' と組) */
  customItemId?: string
}

/** 「その他」(分類なし)のチップキー */
export const OTHER_CHIP_KEY = maintenanceTargetKey({ type: 'other' })

/** `maintenanceChips()` の車両タイプごとの出し分け */
export interface MaintenanceChipOptions {
  /**
   * 対象車両のタイプ。**当てはまらない既定種別のチップは出さない**
   * (バイクのタイヤ交換・ワイパー交換。`maintenanceTypeAvailability.ts`)。
   *
   * 省略時は `'car'`(= 除外なし・全種別)。**UIからは必ず対象車両のタイプを渡すこと**
   * (S-05 は選択中の車両、S-06 の詳細・編集は**その記録の車両**)。
   */
  vehicleType?: VehicleType
  /**
   * 当てはまらなくても**出す**既定種別(逃げ道)。隠したせいで操作できなくなる状態を
   * 作らないために使う:
   * - S-06 の編集: その作業に含まれる記録の種別(外して保存するまで編集できる)
   * - S-05 でリマインダーからプリセットされた種別(記録があって表示されたルールから
   *   「記録する」で開いたとき、チップが無いと保存できない)
   */
  keepTypes?: Iterable<MaintenanceType>
}

/** 既定8種 → ユーザー追加項目(追加順)→「その他」の順でチップを並べる */
export function maintenanceChips(
  items: readonly { id: string; name: string }[] = [],
  options: MaintenanceChipOptions = {},
): MaintenanceChip[] {
  const vehicleType = options.vehicleType ?? 'car'
  const keepTypes = options.keepTypes ?? []
  const builtin = MAINTENANCE_TYPE_ORDER.filter(
    (type) => type !== 'other' && isMaintenanceTypeVisible(type, vehicleType, keepTypes),
  ).map((type) => ({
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
 * 編集画面(S-06 詳細)用のチップ。
 *
 * S-10 で削除(アーカイブ)した項目の記録が作業に含まれる場合、**その項目のチップを
 * この画面でだけ復活させる**(位置は追加項目の末尾・ラベルはアーカイブ済みマスタ名 →
 * 無ければ記録の `typeLabel`)。外して保存すれば消え、再選択もできる。
 *
 * **車両タイプに当てはまらない既定種別も同じ扱い**: その作業に記録があるなら
 * チップを出す(バイクでワイパー交換の記録を開いたときに編集・保存できるように。
 * `options.vehicleType` を渡さなければ従来どおり全種別が出る)。
 *
 * **「その他」へのフォールバックは使わない**(申し送り#17): 分類なしの「その他」と
 * 同時に存在すると**1枠に2レコードが衝突**して編集が成立しない(1レコード = 1チップ)。
 *
 * @param items チップに出す項目(= アーカイブ済みを除いた一覧)
 * @param records この作業のレコード(表示順で渡すと復活チップもその順に並ぶ)
 * @param options.allItems 名前の解決に使うマスタ(**アーカイブ済みも含めて**渡す)
 * @param options.vehicleType **その記録の車両**のタイプ(選択中の車両ではない)
 */
export function maintenanceChipsForWork(
  items: readonly { id: string; name: string }[],
  records: readonly { type: MaintenanceType; customItemId?: string; typeLabel?: string }[],
  options: {
    allItems?: readonly { id: string; name: string }[]
    vehicleType?: VehicleType
  } = {},
): MaintenanceChip[] {
  const shown = new Set(items.map((item) => item.id))
  const revived: { id: string; name: string }[] = []
  for (const record of records) {
    const id = record.customItemId
    if (!id || shown.has(id) || revived.some((item) => item.id === id)) continue
    revived.push({
      id,
      name:
        options.allItems?.find((item) => item.id === id)?.name ??
        record.typeLabel ??
        MAINTENANCE_TYPE_LABELS.other,
    })
  }
  return maintenanceChips([...items, ...revived], {
    vehicleType: options.vehicleType,
    // この作業に記録がある既定種別は、車両タイプに当てはまらなくても出す(逃げ道)
    keepTypes: records.map((record) => record.type),
  })
}

/**
 * グリッド本体(折りたたみの対象)と、固定フッタ行に置く「その他」に分ける。
 *
 * 「その他」を**折りたたみの外**に出すことで、チップ総数に関わらず
 * 位置が変わらない(画面設計書 S-05「種別チップ一覧の折りたたみ」)。
 */
export function splitMaintenanceChips(chips: readonly MaintenanceChip[]): {
  grid: MaintenanceChip[]
  other: MaintenanceChip | null
} {
  return {
    grid: chips.filter((chip) => chip.key !== OTHER_CHIP_KEY),
    other: chips.find((chip) => chip.key === OTHER_CHIP_KEY) ?? null,
  }
}

// ---------------------------------------------------------------------------
// 折りたたみ(デザインガイド 5.17.3)— 件数ではなく**実測した高さ**で判定する
// ---------------------------------------------------------------------------

/**
 * 折りたたみ時のグリッド高(`--typegrid-clamp`)。44px×3行 + 8px×2 = 3行ちょうど。
 *
 * **件数で畳まない理由**(申し送り#9): 375pxのカード内幅(311px)に14pxの日本語ラベルは
 * 1行に2〜3個しか並ばず、「16個 ≒ 4行」の想定が成り立たない(6〜7行に伸びる)。
 * 件数では行数(= 高さ)が決まらないため、旧 `MAINTENANCE_CHIP_LIMIT` は廃止した。
 */
export const TYPEGRID_CLAMP_HEIGHT = 148

/** 実測したチップの位置(グリッドの上端を 0 とした値。`offsetTop` / `offsetHeight`) */
export interface ChipBox {
  key: string
  top: number
  height: number
}

/** 実測値のゆらぎ(サブピクセル)で1行目が隠れたと誤判定しないための許容幅 */
const CLAMP_EPSILON = 0.5

/**
 * 折りたたみ中に**隠れるチップのキー**(下端がクランプ高を超えるもの)。
 *
 * 行の境界でちょうど切るため、返ったチップは1pxも見えていない。呼び出し側は
 * これらを `inert` にしてキーボード・読み上げの到達対象から外す(5.17.3 到達性)。
 */
export function clampedOutChipKeys(
  boxes: readonly ChipBox[],
  clampHeight: number = TYPEGRID_CLAMP_HEIGHT,
): string[] {
  return boxes
    .filter((box) => box.top + box.height > clampHeight + CLAMP_EPSILON)
    .map((box) => box.key)
}

// ---------------------------------------------------------------------------
// 選択(複数選択・車両切り替え)
// ---------------------------------------------------------------------------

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

/**
 * 車両を切り替えたときに**残す選択**(申し送り#10)。
 *
 * 新しい車両に無いチップの選択**だけ**を解除し、残った選択はそのまま保つ
 * (例: オイル交換+ドライブベルトを選んでいて、ドライブベルトが無い車両に
 * 変えたらオイル交換だけが残る)。0件になったら保存ボタンは無効に戻る。
 */
export function retainAvailableChipKeys(
  chips: readonly MaintenanceChip[],
  selectedKeys: readonly string[],
): string[] {
  return selectedKeys.filter((key) => isChipAvailable(chips, key))
}

/**
 * 保存に渡す項目(`maintenanceRepository.createGroup` / `updateWork` の `targets`)。
 * `MaintenanceTargetInput` と同じ形(logic 層から db 層を参照しないため再定義)。
 */
export interface MaintenanceChipTarget {
  type: MaintenanceType
  /** ユーザー追加項目のID。**これがリマインダーのリセット条件**(§5.3c) */
  customItemId?: string
  /** 分類なしの「その他」の自由記述名。null = クリア */
  typeLabel?: string | null
}

/**
 * 選択中のチップを保存用の項目配列にする(**チップの表示順**)。
 *
 * - ユーザー追加項目: `type: 'other'` + `customItemId`(`typeLabel` は項目名が自動で入る)
 * - 分類なしの「その他」: `typeLabel` に名称欄の値(空なら null = クリア)
 * - 既定種別: `type` だけ
 *
 * @param options.otherName 「名称(その他)」欄の入力値(前後の空白は捨てる)
 */
export function selectedChipTargets(
  chips: readonly MaintenanceChip[],
  selectedKeys: ReadonlySet<string>,
  options: { otherName?: string } = {},
): MaintenanceChipTarget[] {
  return chips
    .filter((chip) => selectedKeys.has(chip.key))
    .map((chip) =>
      chip.customItemId
        ? { type: chip.type, customItemId: chip.customItemId }
        : chip.key === OTHER_CHIP_KEY
          ? { type: chip.type, typeLabel: options.otherName?.trim() || null }
          : { type: chip.type },
    )
}
