/**
 * メンテ記録の同時実施(グループ記録・F-23)— 純粋関数のみ。UI・DBに依存しない。
 * 参照: docs/要件定義書.md F-23 / §5.3 /
 *       docs/design/画面設計書.md S-05「種別の複数選択」・S-06「まとめて記録した作業の表示」
 *
 * **データの持ち方**: 1項目 = 1レコード + 共有の `groupId`。1項目だけの記録は
 * `groupId` を持たない(= 従来の単独記録とまったく同じ形)。
 *
 * **なぜ1レコードに `types[]` を持たせないか**: リマインダー(F-12)は記録の
 * `type` / `customItemId` で**項目ごとに**突き合わせて次回目安をリセットしている
 * (`logic/reminder.ts` の判定)。1レコード1項目を保てば、まとめて記録しても
 * **全項目のリマインダーがそのままリセットされる**。`types[]` 方式では
 * 突き合わせ・CSV・バックアップがすべて壊れる。
 *
 * **費用は作業全体で1つ**: 保存上は**表示順の先頭レコードだけ**が金額を持ち、
 * 残りは null(申し送り#3・#4)。そのため費用集計・CSV・ホームの集計は
 * レコードを素朴に合計してよく(非 null が1件だけなので二重計上しない)、
 * **グループを特別扱いする集計ロジックを足さない**。
 *
 * 用語: このファイルでは「1回の作業」= `MaintenanceWork` と呼ぶ。グループ
 * (2項目以上)と単独記録(1項目)を**同じ形で扱える**ようにするための単位で、
 * 一覧・詳細はどちらもこの単位で表示する(申し送り#6・#8・#15)。
 */
import type { MaintenanceType } from '../types/models'
import { MAINTENANCE_TYPE_ORDER, maintenanceTargetLabel } from './labels'
import { maintenanceTargetKey, recordTarget, type MaintenanceTarget } from './reminder'

// ---------------------------------------------------------------------------
// 入力の型(MaintenanceRecord のサブセット)
// ---------------------------------------------------------------------------

/** 並べ替え・畳み込みに必要なメンテ記録のフィールド(`MaintenanceRecord` をそのまま渡せる) */
export interface MaintenanceRecordForGroup {
  id: string
  vehicleId: string
  type: MaintenanceType
  /** ユーザー追加項目のID(§5.3b)。`type: 'other'` のときだけ */
  customItemId?: string
  /** 同時実施の共有ID。単独記録は未設定 */
  groupId?: string
  /** 'YYYY-MM-DD' */
  date: string
  odo: number
  /** 費用。グループでは**先頭レコードだけ**が金額を持つ */
  cost: number | null
  shopName?: string
  memo?: string
  typeLabel?: string
  /** 同順位の並び安定化に使用(任意) */
  createdAt?: string
}

/**
 * 表示順の基準になる項目マスタ。
 * `maintenanceItemRepository.listByVehicle(vehicleId, { includeArchived: true })` の
 * 結果(= sortOrder 昇順)をそのまま渡す。**配列の並びが追加項目の表示順**になる。
 */
export type MaintenanceItemOrder = readonly { id: string; name?: string }[]

// ---------------------------------------------------------------------------
// 表示順(チップの表示順 = 費用を持つ「先頭」を一意に決める順序)
// ---------------------------------------------------------------------------

/** ユーザー追加項目の順位の起点(既定8種の後ろ) */
const CUSTOM_RANK_BASE = 100

/** 分類なしの「その他」の順位(**常に末尾**。チップの固定フッタ行と同じ) */
const OTHER_RANK = 10_000

/**
 * 表示順の順位(§5.3 の type 順 → 追加項目の追加順 → 「その他」)。
 *
 * 画面設計書 S-05「種別チップの構成」の並びと同じで、**この順序が
 * 「グループの先頭レコード」(= 費用を持つレコード)を一意に決める**(申し送り#3)。
 * マスタに無い追加項目(アーカイブ済みで一覧に含めなかった場合)は**追加項目の末尾**
 * に置く(S-05「編集時」でチップを復活させる位置と同じ)。
 */
export function maintenanceDisplayRank(
  target: MaintenanceTarget,
  items: MaintenanceItemOrder = [],
): number {
  if (target.type !== 'other') return MAINTENANCE_TYPE_ORDER.indexOf(target.type)
  if (!target.customItemId) return OTHER_RANK
  const index = items.findIndex((item) => item.id === target.customItemId)
  return CUSTOM_RANK_BASE + (index >= 0 ? index : items.length)
}

/** 表示順の比較関数(同順位は createdAt で安定化する) */
export function compareMaintenanceDisplayOrder(
  items: MaintenanceItemOrder = [],
): (a: MaintenanceRecordForGroup, b: MaintenanceRecordForGroup) => number {
  return (a, b) =>
    maintenanceDisplayRank(recordTarget(a), items) - maintenanceDisplayRank(recordTarget(b), items) ||
    (a.createdAt ?? '').localeCompare(b.createdAt ?? '')
}

/**
 * 作業に含まれるレコードを表示順に並べる。
 * **先頭が費用を持つレコード**(申し送り#3)で、一覧の項目名の連結順でもある
 * (選択した順にはしない = 同じ作業が見るたび違う順に見えるのを防ぐ)。
 */
export function sortWorkMembers<T extends MaintenanceRecordForGroup>(
  records: readonly T[],
  items: MaintenanceItemOrder = [],
): T[] {
  return [...records].sort(compareMaintenanceDisplayOrder(items))
}

// ---------------------------------------------------------------------------
// 項目キー(チップ1つ = レコード1件)
// ---------------------------------------------------------------------------

/**
 * 作業に含まれる項目のキー(`maintenanceTargetKey()` の形)を表示順で返す。
 * S-06 詳細の「選択済みチップ」の復元に使う。
 */
export function workTargetKeys<T extends MaintenanceRecordForGroup>(
  records: readonly T[],
  items: MaintenanceItemOrder = [],
): string[] {
  return sortWorkMembers(records, items).map((record) => maintenanceTargetKey(recordTarget(record)))
}

/**
 * 重複している項目キーを返す(先頭の1件は重複とみなさない)。空配列なら重複なし。
 *
 * **1レコード = 1チップ**を保てないとグループの編集が成立しないため、
 * 同じ項目を2つ含む作業は作れない(バリデーションとリポジトリの両方で弾く)。
 */
export function duplicatedTargetKeys(keys: readonly string[]): string[] {
  const seen = new Set<string>()
  const duplicated: string[] = []
  for (const key of keys) {
    if (seen.has(key)) {
      if (!duplicated.includes(key)) duplicated.push(key)
    } else {
      seen.add(key)
    }
  }
  return duplicated
}

// ---------------------------------------------------------------------------
// 費用(作業全体で1つ)
// ---------------------------------------------------------------------------

/**
 * 作業全体の費用を読む(申し送り#3)。
 *
 * - グループ内で**唯一 null でない cost** が作業全体の合計。
 *   万一複数に入っていたら**表示順の先頭**を採る(壊れたデータでも値を失わない)
 * - 全部 null = **未入力** なので null を返す
 * - **費用0円(先頭が 0・残りが null)は 0 を返す**(未入力と区別する)
 */
export function readWorkCost<T extends MaintenanceRecordForGroup>(
  records: readonly T[],
  items: MaintenanceItemOrder = [],
): number | null {
  const found = sortWorkMembers(records, items).find(
    (record) => record.cost !== null && record.cost !== undefined,
  )
  return found?.cost ?? null
}

/**
 * 費用を**表示順の先頭レコードに寄せる**(残りは null)。
 *
 * **最も踏みやすい落とし穴への対処**(申し送り#7b): 費用は先頭レコードだけが持つため、
 * 編集で**その先頭項目を外すと費用が消える**。残ったレコードの新しい先頭に
 * 金額を移すのがこの関数の仕事で、ユーザーが費用欄を触っていないのに
 * 金額が消えることを防ぐ。
 *
 * @param records 作業の最終メンバー(増減を反映済み)
 * @param cost 作業全体の費用(null = 未入力)
 * @returns レコードID → そのレコードに入れる cost(先頭だけ金額・残りは null)
 */
export function assignWorkCosts<T extends MaintenanceRecordForGroup>(
  records: readonly T[],
  cost: number | null,
  items: MaintenanceItemOrder = [],
): Map<string, number | null> {
  const sorted = sortWorkMembers(records, items)
  return new Map(sorted.map((record, index) => [record.id, index === 0 ? cost : null]))
}

// ---------------------------------------------------------------------------
// 畳み込み(1グループ = 1行)
// ---------------------------------------------------------------------------

/**
 * 1回の作業(S-06 / S-01 の1行)。
 * **グループ(2項目以上)と単独記録(1項目)を同じ形で扱う**ための単位。
 */
export interface MaintenanceWork<T extends MaintenanceRecordForGroup = MaintenanceRecordForGroup> {
  /** 共有ID。単独記録(`groupId` なし)は null */
  groupId: string | null
  /** 含まれるレコード(**表示順**)。単独記録は1件 */
  records: T[]
  /** 項目数(= レコード数)。行2の先頭に出す「◯項目」 */
  itemCount: number
  /**
   * 2項目以上か(= 一覧で「◯項目」を出すか・費用ラベルを「この作業の合計」にするか)。
   * **`groupId` を持つレコードが1件しか無い状態**(インポート・部分復元)は
   * `groupId` が残ったまま `false` になる — UIは単独記録として扱う(申し送り#6。
   * エラーにしない・自動修復もしない)
   */
  isGroup: boolean
  /** 作業全体の費用(`readWorkCost()`)。未入力は null・0円は 0 */
  cost: number | null
  /** 表示順の先頭レコード(費用を持つレコード) */
  head: T
  vehicleId: string
  /** 共有値(先頭レコードから読む) */
  date: string
  odo: number
  shopName?: string
  memo?: string
}

/**
 * レコード群を1回の作業にまとめる(共有値は表示順の先頭から読む)。
 * @throws レコードが0件のとき
 */
export function buildWork<T extends MaintenanceRecordForGroup>(
  records: readonly T[],
  items: MaintenanceItemOrder = [],
): MaintenanceWork<T> {
  const sorted = sortWorkMembers(records, items)
  const head = sorted[0]
  if (!head) throw new Error('作業には1件以上のメンテ記録が必要です')
  return {
    groupId: head.groupId ?? null,
    records: sorted,
    itemCount: sorted.length,
    isGroup: sorted.length > 1,
    cost: readWorkCost(sorted, items),
    head,
    vehicleId: head.vehicleId,
    date: head.date,
    odo: head.odo,
    ...(head.shopName !== undefined ? { shopName: head.shopName } : {}),
    ...(head.memo !== undefined ? { memo: head.memo } : {}),
  }
}

/**
 * メンテ記録の一覧を**作業単位に畳む**(S-06 / S-01。申し送り#8・#15)。
 *
 * - `groupId` が同じレコード(同一車両)を1件にまとめ、`groupId` の無いレコードは
 *   そのまま1件の作業になる
 * - 並びは**渡された順(= 日付降順)を保ち、グループは最初に現れた位置**に出す。
 *   同じグループのレコードは日付・ODOを共有するため元の並びでも隣接する
 * - **種別フィルタはこの後に適用する**(申し送り#16「畳んでから絞る」)。
 *   レコード単位で先に絞ると、ヒットしたレコードしか手元に残らず
 *   同じグループの他の項目名を出せない
 */
export function groupMaintenanceRecords<T extends MaintenanceRecordForGroup>(
  records: readonly T[],
  items: MaintenanceItemOrder = [],
): MaintenanceWork<T>[] {
  /** グループのキー(車両をまたいで混ざらないよう vehicleId も含める) */
  const keyOf = (record: T): string | null =>
    record.groupId ? `${record.vehicleId}\u0000${record.groupId}` : null

  const order: (string | T)[] = []
  const members = new Map<string, T[]>()
  for (const record of records) {
    const key = keyOf(record)
    if (key === null) {
      order.push(record)
      continue
    }
    const found = members.get(key)
    if (found) {
      found.push(record)
    } else {
      members.set(key, [record])
      order.push(key)
    }
  }
  return order.map((entry) =>
    typeof entry === 'string' ? buildWork(members.get(entry)!, items) : buildWork([entry], items),
  )
}

// ---------------------------------------------------------------------------
// 種別フィルタ(S-06。畳んでから絞る)
// ---------------------------------------------------------------------------

/**
 * 絞り込みの区分(オイル / タイヤ / 車検・点検 / その他)に該当するレコードか。
 * `types: null` は「すべて」。**該当項目名だけを濃く描く**判定にも使う
 * (絞り込み中の行の中身は変えない = 申し送り#16)。
 */
export function matchesMaintenanceTypes(
  record: { type: MaintenanceType },
  types: readonly MaintenanceType[] | null,
): boolean {
  return types === null || types.includes(record.type)
}

/**
 * 作業がその区分の項目を**1つでも含むか**(S-06 の種別フィルタ)。
 * オイル交換+タイヤ交換の作業は「オイル」でも「タイヤ」でも出る
 * (同じ作業が複数の絞り込み結果に出るのは正しい)。
 */
export function workMatchesMaintenanceTypes<T extends MaintenanceRecordForGroup>(
  work: MaintenanceWork<T>,
  types: readonly MaintenanceType[] | null,
): boolean {
  return work.records.some((record) => matchesMaintenanceTypes(record, types))
}

// ---------------------------------------------------------------------------
// 表示用ラベル
// ---------------------------------------------------------------------------

/**
 * 作業に含まれる項目名(**表示順**)。一覧の行1は UI 側で「 ・ 」で連結する
 * (連結順はチップの表示順。選択した順にはしない)。
 *
 * @param items 項目名の解決に使うマスタ(アーカイブ済みも含めて渡す)
 */
export function workItemLabels<T extends MaintenanceRecordForGroup>(
  work: MaintenanceWork<T>,
  items: MaintenanceItemOrder = [],
): string[] {
  const named = items.filter((item): item is { id: string; name: string } => typeof item.name === 'string')
  return work.records.map((record) => maintenanceTargetLabel(record, named))
}
