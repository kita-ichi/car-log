/**
 * F-11 データエクスポート(純粋関数)
 * 参照: docs/要件定義書.md F-11 / §7 非機能要件(データ保存・データ耐久性)
 *
 * - JSON: 全データの完全バックアップ。フェーズ2のインポート(F-15)で
 *   そのまま復元できるよう、エンティティを無加工で格納し、メタ情報
 *   (format / schemaVersion / exportedAt)を付ける
 * - CSV: 給油記録・メンテ記録の2種類。人間が表計算ソフトで見る用
 *   (ヘッダ日本語・車両名列あり・Excel向けBOM付きUTF-8・CRLF)
 *
 * この層はデータ取得(DB)・ダウンロード(UI)に依存しない。
 * 取得と保存日時の記録は db/exportService.ts、ダウンロードは ui/download.ts が担う。
 */
import type {
  AppSettings,
  FuelRecord,
  MaintenanceItem,
  MaintenanceRecord,
  ReminderRule,
  Vehicle,
  VehiclePhoto,
} from '../types/models'
import { base64ToBytes, bytesToBase64 } from './base64'
import { maintenanceLabel } from './labels'
import { maintenanceDisplayRank } from './maintenanceGroup'
import { recordTarget } from './reminder'

// ---------------------------------------------------------------------------
// JSON バックアップ
// ---------------------------------------------------------------------------

/** バックアップファイルの format 識別子(インポート時の判定に使う) */
export const BACKUP_FORMAT = 'car-maintenance-app-backup' as const

/**
 * バックアップのスキーマバージョン。
 * エンティティの形(types/models.ts)や DB スキーマが変わったら +1 し、
 * インポート(F-15)側で旧バージョンからの変換を実装する。
 *
 * - 1: 初版(2026-07-05)
 * - 2: 愛車の写真(F-22)に対応。Vehicle.photoUpdatedAt / data.vehiclePhotos が増えた。
 *      v1 のファイルは「写真なしのバックアップ」としてそのまま読める(追加のみのため)
 * - 3: 写真の表示調整(F-22b)に対応。Vehicle.photoAdjust(任意)が増えた(2026-08-28)。
 *      **旧バージョンのファイルもそのまま読める**: キーが無い = 調整なし = 既定値
 *      (cover + center)で、読み出し側の `normalizePhotoAdjust()` が吸収する。
 *      調整値は写真そのものではなく車両側に載るので、`vehiclePhotos` の形は v2 のまま
 * - 4: リマインダー(F-12)に対応(2026-11-27)。`data.maintenanceItems`(ユーザー追加
 *      項目)・`data.reminderRules` と、`settings.reminderSeededVehicleIds` が増えた。
 *      メンテ記録には任意の `customItemId` が載る。
 *      **旧バージョン(1〜3)のファイルもそのまま読める**: 新しい配列が無い = 項目も
 *      ルールも無い(空配列として読む)、`customItemId` が無い 'other' 記録 =
 *      分類なしのその他(従来どおり `typeLabel` で表示)。
 *      ※インポート(F-15)は `settings.reminderSeededVehicleIds` も必ず復元すること —
 *      復元しないと再シードが走り、ユーザーが削除した既定ルールが復活する
 * - 5: メンテ記録の同時実施(F-23)に対応(2026-12-11)。メンテ記録に任意の
 *      `groupId`(同じ作業でまとめて記録したレコードの共有ID)が載る。**追加のみ**。
 *      **旧バージョン(1〜4)のファイルもそのまま読める**: `groupId` が無い記録 =
 *      単独記録(従来とまったく同じ扱い)。
 *      ※インポート(F-15)は `groupId` を**そのまま復元する**こと — 落とすと
 *      1回の作業が項目ごとにバラバラの記録になり、費用も先頭1件にしか残らない
 * - 6: 車両タイプごとの既定メンテ項目(F-12b)に対応(2026-12-12)。
 *      `settings.itemSeededVehicleIds`(既定**項目**のシード済みの印)が増えた。**追加のみ**。
 *      **旧バージョン(1〜5)のファイルもそのまま読める**: キーが無い = 未シード
 *      (空配列として読む)。
 *      ※インポート(F-15)は `settings.itemSeededVehicleIds` も必ず復元すること —
 *      復元しないと再シードが走り、**ユーザーが削除した既定項目が復活する**
 *      (`reminderSeededVehicleIds` と**両方**を復元する。印は世代ごとに別で、
 *      片方だけ復元してももう片方のシードが走ってしまう)
 */
export const BACKUP_SCHEMA_VERSION = 6

/**
 * バックアップに入れる写真1枚(F-22)。
 * JSON はバイナリを運べないため画像を Base64 文字列にして格納する。
 */
export interface VehiclePhotoBackup {
  vehicleId: string
  mimeType: string
  /** 元のバイト数(復元時の整合チェックに使う) */
  byteSize: number
  width?: number
  height?: number
  updatedAt: string
  /** 画像本体(Base64。Data URL ではなく本体のみ) */
  dataBase64: string
}

/** バックアップに含める全データ */
export interface BackupData {
  /**
   * アーカイブ済みを含む全車両。
   * 写真の表示調整(F-22b)は `Vehicle.photoAdjust` としてここに入る
   * (写真本体を含めずに書き出しても調整値だけは残る = 写真を入れ直せば構図が戻る)。
   */
  vehicles: Vehicle[]
  fuelRecords: FuelRecord[]
  /**
   * 全車両のメンテ記録。ユーザー追加項目の記録は `customItemId`(項目のID)を持ち、
   * `maintenanceItems` の項目と対応する。
   *
   * 同時実施(F-23)の記録は共有の `groupId` を持つ(**項目ごとに1レコード**で、
   * 費用は同じ `groupId` の**先頭1件だけ**が持つ)。`groupId` が無い記録は単独記録。
   */
  maintenanceRecords: MaintenanceRecord[]
  /**
   * ユーザー追加のメンテ項目(§5.3b・F-12)。既定9種は含まない。
   * **旧バージョン(v1〜v3)のファイルには無い** → 空配列として読む。
   */
  maintenanceItems: MaintenanceItem[]
  /**
   * リマインダールール(§5.4・F-12)。
   * **旧バージョン(v1〜v3)のファイルには無い** → 空配列として読む。
   */
  reminderRules: ReminderRule[]
  /**
   * アプリ設定。シード済みの印(`reminderSeededVehicleIds` = 既定ルール /
   * `itemSeededVehicleIds` = 車両タイプごとの既定項目)を含むため、
   * **インポート時はこれも復元する**(しないと削除した既定ルール・既定項目が復活する)。
   * 印は**世代ごとに別のキー**なので、**両方**を復元すること。
   */
  settings: AppSettings
  /**
   * 愛車の写真(F-22)。**「写真を含めない」でエクスポートした場合はキーごと存在しない**。
   * 空配列 = 写真を含めたが1枚も無い、undefined = 写真を書き出していない、の区別が付く
   * (インポート時に既存の写真を消してよいかの判断に使う)。
   */
  vehiclePhotos?: VehiclePhotoBackup[]
}

/** JSONバックアップファイルの構造 */
export interface BackupFile {
  format: typeof BACKUP_FORMAT
  schemaVersion: number
  /** エクスポート日時(ISO 8601) */
  exportedAt: string
  /** 写真を含めて書き出したか(false なら data.vehiclePhotos は無い) */
  includesPhotos: boolean
  data: BackupData
}

/** バックアップオブジェクトを組み立てる(データは無加工で格納する) */
export function buildBackup(data: BackupData, exportedAt: string): BackupFile {
  return {
    format: BACKUP_FORMAT,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt,
    includesPhotos: data.vehiclePhotos !== undefined,
    data,
  }
}

/**
 * 写真(メタ情報 + 画像バイト列)をバックアップ用のエントリに変換する。
 * Blob の読み出し(非同期)は呼び出し側(db/exportService.ts)で済ませておく。
 */
export function photoToBackup(photo: Omit<VehiclePhoto, 'blob'>, bytes: Uint8Array): VehiclePhotoBackup {
  return {
    vehicleId: photo.vehicleId,
    mimeType: photo.mimeType,
    byteSize: bytes.length,
    ...(photo.width !== undefined ? { width: photo.width } : {}),
    ...(photo.height !== undefined ? { height: photo.height } : {}),
    updatedAt: photo.updatedAt,
    dataBase64: bytesToBase64(bytes),
  }
}

/**
 * バックアップのエントリから画像バイト列を復元する(F-15 インポート用)。
 * バイト数が記録と食い違う場合はファイルが壊れているとみなしてエラーにする。
 */
export function backupToPhotoBytes(entry: VehiclePhotoBackup): Uint8Array {
  const bytes = base64ToBytes(entry.dataBase64)
  if (typeof entry.byteSize === 'number' && entry.byteSize !== bytes.length) {
    throw new Error(
      `写真データが壊れています(${entry.vehicleId}: ${entry.byteSize}バイトのはずが${bytes.length}バイト)`,
    )
  }
  return bytes
}

/** バックアップをJSON文字列にする(人間も読めるよう整形) */
export function serializeBackup(backup: BackupFile): string {
  return JSON.stringify(backup, null, 2)
}

// ---------------------------------------------------------------------------
// CSV 共通
// ---------------------------------------------------------------------------

/**
 * BOM(バイトオーダーマーク)。
 * Excel は BOM が無いと UTF-8 の CSV を Shift_JIS と誤認して文字化けするため、
 * CSV 文字列の先頭に必ず付ける。
 */
export const CSV_BOM = '\uFEFF'

/** Excel 互換の行区切り(RFC 4180 は CRLF) */
const CSV_EOL = '\r\n'

/**
 * CSVフィールドのエスケープ:
 * - 数値はそのまま文字列化、null/undefined は空欄
 * - 数式インジェクション対策: ユーザー入力文字列が = + - @ タブ CR で始まる場合、
 *   先頭にシングルクォートを付けて数式として解釈されないようにする
 * - カンマ・改行・ダブルクォートを含む場合はダブルクォートで囲み、
 *   中のダブルクォートは2つ重ねにする(RFC 4180)
 */
export function csvField(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') return String(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'

  let text = value
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  if (/[",\r\n]/.test(text)) text = `"${text.replaceAll('"', '""')}"`
  return text
}

/** CSVの1セルに入れる生値(エスケープは toCsv が一括で行う) */
type CsvValue = string | number | boolean | null | undefined

/** 行の配列 → BOM付きCSV文字列(エスケープはここで1回だけ行う) */
function toCsv(rows: readonly CsvValue[][]): string {
  return CSV_BOM + rows.map((row) => row.map(csvField).join(',')).join(CSV_EOL)
}

/** 車両ID → 車両名の解決。記録に車両が見つからない場合は空欄(通常は起こらない) */
function vehicleNameResolver(vehicles: readonly Vehicle[]): (vehicleId: string) => string {
  const names = new Map(vehicles.map((v) => [v.id, v.name]))
  return (vehicleId) => names.get(vehicleId) ?? ''
}

/** 車両の並び順(vehicles 配列の順)→ 同一車両内は時系列昇順、で記録を並べる */
function sortByVehicleThenDate<T extends { vehicleId: string }>(
  vehicles: readonly Vehicle[],
  records: readonly T[],
  compare: (a: T, b: T) => number,
): T[] {
  const order = new Map(vehicles.map((v, i) => [v.id, i]))
  const rank = (r: T) => order.get(r.vehicleId) ?? vehicles.length
  return [...records].sort((a, b) => rank(a) - rank(b) || compare(a, b))
}

// ---------------------------------------------------------------------------
// 給油記録 CSV
// ---------------------------------------------------------------------------

/** 給油記録CSVのヘッダ(表計算で見る人向けに日本語) */
export const FUEL_CSV_HEADER = [
  '日付',
  '車両名',
  'ODO(km)',
  '給油量(L)',
  '単価(円/L)',
  '金額(円)',
  '満タン',
  '燃費(km/L)',
  '給油所',
  'メモ',
] as const

/**
 * 給油記録CSVを生成する(BOM付きUTF-8・CRLF)。
 * 並び: 車両ごと(vehicles の並び順)に時系列昇順。
 * 金額・単価・燃費が無い記録は空欄。満タンは「満タン」/「部分給油」。
 */
export function buildFuelCsv(vehicles: readonly Vehicle[], records: readonly FuelRecord[]): string {
  const nameOf = vehicleNameResolver(vehicles)
  const sorted = sortByVehicleThenDate(
    vehicles,
    records,
    // sortRecordsChronologically(fuelEconomy.ts)と同じ時系列順
    (a, b) =>
      a.date.localeCompare(b.date) || a.odo - b.odo || a.createdAt.localeCompare(b.createdAt),
  )
  const rows: CsvValue[][] = [[...FUEL_CSV_HEADER]]
  for (const r of sorted) {
    rows.push([
      r.date,
      nameOf(r.vehicleId),
      r.odo,
      r.fuelAmount,
      r.unitPrice,
      r.totalPrice,
      r.isFullTank ? '満タン' : '部分給油',
      r.fuelEconomy,
      r.stationName ?? '',
      r.memo ?? '',
    ])
  }
  return toCsv(rows)
}

// ---------------------------------------------------------------------------
// メンテナンス記録 CSV
// ---------------------------------------------------------------------------

/**
 * メンテ記録CSVのヘッダ。
 *
 * **行は項目ごとに1行**(同時実施でもまとめない)。表計算で種別ごとに
 * フィルタ・集計できる形を保つためで、同じ作業の行は `同時実施ID` で結びつく。
 *
 * **費用の列の意味**: 同時実施(1回の作業で複数項目)の費用は**作業全体で1つ**
 * なので、同じ `同時実施ID` の行のうち**先頭の1行だけ**が金額を持ち、残りは空欄。
 * そのため**費用の列をそのまま合計しても二重計上にならない**(F-23 / 申し送り#4)。
 * 列名の「作業ごとに1行」がこの意味を表している。
 */
export const MAINTENANCE_CSV_HEADER = [
  '日付',
  '車両名',
  '種別',
  'ODO(km)',
  '費用(円・作業ごとに1行)',
  '店舗',
  'メモ',
  /** 同じ作業でまとめて記録した行に共通のID(`MaintenanceRecord.groupId`)。単独記録は空欄 */
  '同時実施ID',
  /** その作業に含まれる項目数。単独記録は空欄(= まとめ記録でないことが分かる) */
  '同時実施の項目数',
] as const

/**
 * メンテナンス記録CSVを生成する(BOM付きUTF-8・CRLF)。
 *
 * - 並び: 車両ごと(vehicles の並び順)に時系列昇順。**同じ作業の行は隣に並び**、
 *   作業の中は表示順(= 費用を持つ行が先頭)になる
 * - 種別は日本語ラベル(「その他」は自由記述名を優先)。費用不明(null)は空欄、0円は 0
 * - 同時実施の行は `同時実施ID` / `同時実施の項目数` で結びつく(費用は先頭1行だけ)
 *
 * @param items ユーザー追加項目(§5.3b)。作業内の並びを表示順にするためだけに使う
 *   (省略可。省略時は追加項目同士の並びが登録順になる)
 */
export function buildMaintenanceCsv(
  vehicles: readonly Vehicle[],
  records: readonly MaintenanceRecord[],
  items: readonly { id: string }[] = [],
): string {
  const nameOf = vehicleNameResolver(vehicles)
  const sorted = sortByVehicleThenDate(
    vehicles,
    records,
    (a, b) =>
      a.date.localeCompare(b.date) ||
      a.odo - b.odo ||
      // 同じ作業(同時実施)の行は隣に並べ、作業の中は表示順にする
      // = 費用を持つ先頭レコードが必ずその作業の1行目に来る
      (a.groupId && a.groupId === b.groupId
        ? maintenanceDisplayRank(recordTarget(a), items) -
          maintenanceDisplayRank(recordTarget(b), items)
        : (a.groupId ?? '').localeCompare(b.groupId ?? '')) ||
      a.createdAt.localeCompare(b.createdAt),
  )
  /** 同時実施IDごとの項目数(= その作業のレコード数) */
  const groupSizes = new Map<string, number>()
  for (const r of records) {
    if (r.groupId) groupSizes.set(r.groupId, (groupSizes.get(r.groupId) ?? 0) + 1)
  }
  const rows: CsvValue[][] = [[...MAINTENANCE_CSV_HEADER]]
  for (const r of sorted) {
    rows.push([
      r.date,
      nameOf(r.vehicleId),
      maintenanceLabel(r.type, r.typeLabel),
      r.odo,
      r.cost,
      r.shopName ?? '',
      r.memo ?? '',
      r.groupId ?? '',
      r.groupId ? (groupSizes.get(r.groupId) ?? '') : '',
    ])
  }
  return toCsv(rows)
}

// ---------------------------------------------------------------------------
// ファイル名
// ---------------------------------------------------------------------------

/** Date → 'YYYY-MM-DD'(ローカルタイム)。ファイル名用 */
export function localDateString(d: Date): string {
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${mm}-${dd}`
}

/** 例: car-log-backup-2026-07-04.json */
export const backupFileName = (dateStr: string): string => `car-log-backup-${dateStr}.json`

/** 例: car-log-fuel-records-2026-07-04.csv */
export const fuelCsvFileName = (dateStr: string): string => `car-log-fuel-records-${dateStr}.csv`

/** 例: car-log-maintenance-records-2026-07-04.csv */
export const maintenanceCsvFileName = (dateStr: string): string =>
  `car-log-maintenance-records-${dateStr}.csv`
