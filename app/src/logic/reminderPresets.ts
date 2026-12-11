/**
 * S-10a「よく使う項目」の候補と、間隔のクイック選択値(F-12)— 純粋なデータ+絞り込み。
 * 参照: docs/design/画面設計書.md S-10a「候補チップの初期セット(推奨間隔つき)」
 *
 * 間隔は**入力を省くための推奨値**であり、保存前に自由に変更できる
 * (車種・使用環境で適正値は変わるため、UIでも「よく使う項目」として提示する)。
 */
import type { MaintenanceType, VehicleType } from '../types/models'
import { MAINTENANCE_TYPE_LABELS } from './labels'
import { maintenanceTypesFor } from './maintenanceTypeAvailability'

/** 候補チップ1件(タップで項目名と推奨間隔を同時に埋める) */
export interface ReminderItemPreset {
  name: string
  intervalKm?: number
  intervalMonths?: number
}

/** 車(car)の候補 */
export const CAR_ITEM_PRESETS: readonly ReminderItemPreset[] = [
  { name: 'ベルト交換', intervalKm: 40000, intervalMonths: 48 },
  { name: 'ブレーキパッド', intervalKm: 20000 },
  { name: 'ブレーキフルード', intervalMonths: 24 },
  { name: 'クーラント', intervalMonths: 24 },
  { name: 'エアコンフィルタ', intervalKm: 10000, intervalMonths: 12 },
  { name: 'スパークプラグ', intervalKm: 20000 },
  { name: 'ATF・CVTフルード', intervalKm: 50000 },
  { name: 'タイミングベルト', intervalKm: 100000 },
]

/**
 * バイク(motorcycle)の候補。
 *
 * **タイヤはフロント・リアを別項目にする**。リアは駆動力を受けるぶん先に減るため、
 * 1項目にまとめると早く減る側に引きずられて両方の目安が狂う。
 * - リアタイヤ 10,000km / 60ヶ月、フロントタイヤ 15,000km / 60ヶ月。
 *   距離の目安は媒体により 10,000〜20,000km と幅があり、リアが先に減る点は共通。
 *   期間を併せて入れるのは、ゴムが紫外線・熱で劣化するため(製造から3〜5年が目安)。
 *   **確実な基準はスリップサイン(残り溝1.6mm)とひび割れ**で、距離は点検のきっかけ
 *
 * 駆動系は**チェーン駆動とベルト駆動(スクーター/CVT)の両方**を並べる。
 * ベルト駆動車の間隔はメーカー・販売店の推奨による:
 * - ドライブベルト 20,000km — ヤマハの定期交換部品(ノーマル使用車)。
 *   シビアコンディションでは 10,000km とされる
 * - ウエイトローラー / スライドピース 20,000km — **ベルトと同時交換が基本**。
 *   販売店の推奨は 15,000〜20,000km(部品メーカーはより短い値を挙げる)。
 *   この3点をまとめて交換する「駆動系リフレッシュ」が一般的な整備単位
 * - プーリー(ドライブフェイス本体)40,000km — **メーカーの距離基準は見つからない**。
 *   ローラーやスライドピースのような定期交換部品ではなく、摩耗したら交換する部品で、
 *   スライドピースが劣化したまま走ると削れて傷む。ベルト交換2回に1回の点検を想定した値
 * - クラッチ(クラッチシュー) 30,000km
 *
 * **ブレーキパッドもフロント・リアを別項目にする**。ただし減り方はタイヤと逆で、
 * フロントが制動力の多くを担うぶん先に減る。
 * - フロントブレーキパッド 8,000km、リアブレーキパッド 12,000km。
 *   一般的な目安は 5,000〜10,000km(小径タイヤのスクーターは 5,000〜8,000km)で、
 *   **確実な基準は摩擦材の残量(2mm前後で交換)**。距離は点検のきっかけ
 */
export const MOTORCYCLE_ITEM_PRESETS: readonly ReminderItemPreset[] = [
  { name: 'フロントタイヤ', intervalKm: 15000, intervalMonths: 60 },
  { name: 'リアタイヤ', intervalKm: 10000, intervalMonths: 60 },
  { name: 'チェーン給油・調整', intervalKm: 1000, intervalMonths: 1 },
  { name: 'チェーン・スプロケット', intervalKm: 20000 },
  { name: 'ドライブベルト', intervalKm: 20000 },
  { name: 'ウエイトローラー', intervalKm: 20000 },
  { name: 'スライドピース', intervalKm: 20000 },
  { name: 'プーリー', intervalKm: 40000 },
  { name: 'クラッチ', intervalKm: 30000 },
  { name: 'フロントブレーキパッド', intervalKm: 8000 },
  { name: 'リアブレーキパッド', intervalKm: 12000 },
  { name: 'ブレーキフルード', intervalMonths: 24 },
  { name: 'クーラント', intervalMonths: 24 },
  { name: 'スパークプラグ', intervalKm: 10000 },
  { name: 'エアクリーナー', intervalKm: 15000 },
  { name: 'フォークオイル', intervalKm: 20000, intervalMonths: 24 },
]

/** 車両タイプごとの候補(デザインガイド5.14 と同じ流儀で候補を切り替える) */
export const itemPresetsFor = (type: VehicleType): readonly ReminderItemPreset[] =>
  type === 'motorcycle' ? MOTORCYCLE_ITEM_PRESETS : CAR_ITEM_PRESETS

// ---------------------------------------------------------------------------
// 既定で作る項目(F-12b)— 候補のうち「最初から入っている」もの
// ---------------------------------------------------------------------------

/**
 * **車両タイプごとに最初から作る項目の名前**(F-12b)。間隔は持たず、
 * 上の候補(`MOTORCYCLE_ITEM_PRESETS` 等)の値をそのまま使う(**値の二重管理をしない**)。
 *
 * **候補と既定を分ける理由**: 候補は S-10a の「+ 項目を追加」シートの中にあり、
 * **タップして保存するまでどこにも現れない**。バイクで必ず替える部品まで手で
 * 追加させるのは「入っていない」のと同じなので、下の分だけは自動で作る。
 *
 * **バイクでこの9項目を既定にした根拠**:
 * - **フロント/リアタイヤ・フロント/リアブレーキパッド** — 車種を問わず必ず摩耗して
 *   交換する部品。前後で寿命が違うため1項目にまとめていない(上のコメント参照)ので、
 *   既定でも前後4項目になる
 * - **ドライブベルト・ウエイトローラー・スライドピース・プーリー・クラッチ** —
 *   スクーター(ベルト駆動/CVT)の駆動系。ベルト・ローラー・スライドピースは
 *   **同時交換が基本**の定期交換部品で、「駆動系リフレッシュ」という整備の単位で動く
 *
 * **チェーン給油・調整とチェーン・スプロケットは候補のまま**(既定にしない):
 * ベルト駆動車には**チェーンという部品が無い**。裏を返せばベルト駆動の5項目は
 * チェーン車には不要だが、**どちらかしか既定にできない**(両方入れると必ず半分が
 * 無駄になる)。駆動方式は `Vehicle` に持っていないため判別もできないので、
 * 依頼のあったスクーターの駆動系を既定にし、チェーン車のユーザーは S-10a の候補から
 * 足す(逆向きの不足はそこで埋められる)。
 *
 * **ブレーキフルード・クーラント・スパークプラグ・エアクリーナー・フォークオイルは
 * 候補のまま**: 既定を増やすほど S-05 の種別チップが伸び(折りたたみの中に押し込まれる)、
 * 使わない項目がリマインダー設定にも並ぶ。**摩耗部品と駆動系に絞る**。
 *
 * **車(car)は空**(既定のユーザー追加項目を作らない)。既定の9種(§5.3)で
 * 主要な整備が埋まっており、車の候補はどれも車種・グレードで要否が変わる。
 *
 * 並びは**この配列の順**(タイヤ → ブレーキパッド → 駆動系)がそのまま
 * 項目の `sortOrder` になり、S-10 の「追加した項目」と S-05 のチップの順になる。
 */
export const DEFAULT_ITEM_NAMES: Record<VehicleType, readonly string[]> = {
  car: [],
  motorcycle: [
    'フロントタイヤ',
    'リアタイヤ',
    'フロントブレーキパッド',
    'リアブレーキパッド',
    'ドライブベルト',
    'ウエイトローラー',
    'スライドピース',
    'プーリー',
    'クラッチ',
  ],
}

/**
 * その車両タイプで**最初から作る項目**(名前 + 推奨間隔)。
 *
 * 間隔は候補(`itemPresetsFor`)から引くので、候補の値を直せば既定値も一緒に変わる。
 * 候補に無い名前は落とす(食い違いは `reminderPresets.test.ts` が全件一致で検出する)。
 */
export function defaultItemPresetsFor(vehicleType: VehicleType): ReminderItemPreset[] {
  const presets = itemPresetsFor(vehicleType)
  return DEFAULT_ITEM_NAMES[vehicleType].flatMap((name) => {
    const preset = presets.find((candidate) => candidate.name === name)
    return preset ? [preset] : []
  })
}

/**
 * 候補のうち**まだ追加していないもの**だけを返す。
 * すでに同名の項目がある候補は出さない(タップしても必ず重複エラーになるため)。
 */
export function availableItemPresets(
  vehicleType: VehicleType,
  existingNames: readonly string[],
): ReminderItemPreset[] {
  const taken = new Set(existingNames.map((name) => name.trim()))
  return itemPresetsFor(vehicleType).filter((preset) => !taken.has(preset.name))
}

/**
 * 候補チップの**先頭**に置く「既定の種別でルールが無いもの」(S-10a)。
 *
 * 既定ルールは7項目だが、メンテ種別には**タイヤ交換**がある(摩耗次第で適正間隔が
 * 大きく変わるため既定ルールを持たない)。自由入力で「タイヤ交換」を追加されると
 * 既定チップ(`type='tire_change'`)と名前が衝突して記録と結びつかないため、
 * ここから**既定種別ルール**として作れるようにする。
 *
 * 「その他」は複数の項目が混ざるのでルールの対象にできない(除外する)。
 *
 * **その車両タイプに当てはまらない種別は候補に出さない**(バイクのタイヤ交換・
 * ワイパー交換。`maintenanceTypeAvailability.ts`)。ここは「新しく作る」入口なので
 * 記録があるかどうかは見ない(= 逃げ道を作らない。バイクでフロント/リアのタイヤを
 * 足せるよう、下の `availableItemPresets()` の候補が別に並ぶ)。
 *
 * @param existingRules その車両の**全ルール**(隠れているルールも含めて渡す。
 *   除いて渡すと、すでにあるルールと同じ対象の候補を出してしまう)
 */
export function availableBuiltinTargets(
  existingRules: readonly { maintenanceType: MaintenanceType; customItemId?: string }[],
  vehicleType: VehicleType,
): { type: MaintenanceType; name: string }[] {
  const taken = new Set(
    existingRules.filter((rule) => !rule.customItemId).map((rule) => rule.maintenanceType),
  )
  return maintenanceTypesFor(vehicleType)
    .filter((type) => type !== 'other' && !taken.has(type))
    .map((type) => ({ type, name: MAINTENANCE_TYPE_LABELS[type] }))
}

/** 距離間隔のクイック選択(km) */
export const INTERVAL_KM_CHOICES: readonly number[] = [3000, 5000, 10000, 20000, 40000]

/** 期間間隔のクイック選択(ヶ月) */
export const INTERVAL_MONTH_CHOICES: readonly number[] = [6, 12, 24, 36, 48]
