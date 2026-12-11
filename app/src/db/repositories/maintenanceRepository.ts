/**
 * メンテナンス記録リポジトリ(§5.3 MaintenanceRecord / S-05・S-06)
 *
 * **同時実施(グループ記録・F-23)**: 1回の入庫で複数の整備をしたときは
 * **項目ごとに1レコード**を作り、同じ `groupId` / `date` / `odo` / `shopName` /
 * `memo` を共有する(1項目だけの記録は `groupId` を持たない = 従来と同じ形)。
 * 作業単位の操作は `createGroup` / `getWork` / `updateWork` / `removeWork` /
 * `listWorksByVehicle` を使う(単独記録向けの `create` / `update` / `remove` は従来のまま)。
 */
import { db, type AppDatabase } from '../database'
import type { MaintenanceItem, MaintenanceRecord, MaintenanceType } from '../../types/models'
import { isSameTarget, maintenanceTargetKey, recordTarget, type MaintenanceTarget } from '../../logic/reminder'
import {
  assignWorkCosts,
  duplicatedTargetKeys,
  groupMaintenanceRecords,
  maintenanceDisplayRank,
  readWorkCost,
  sortWorkMembers,
  type MaintenanceWork,
} from '../../logic/maintenanceGroup'
import { assertNumber, newId, nowIso, stripAbsent, toUpdatePatch } from './helpers'

/** メンテナンス記録の新規作成入力 */
export interface MaintenanceRecordInput {
  vehicleId: string
  type: MaintenanceType
  /**
   * ユーザー追加項目(§5.3b MaintenanceItem)のID。`type: 'other'` のときのみ指定可。
   * 指定すると `typeLabel` は**項目名から自動で埋まる**(渡した値は無視する)。
   * リマインダー(F-12)はこのIDで記録を突き合わせる。
   */
  customItemId?: string | null
  /** type === 'other' で項目を使わない場合の自由記述名。未設定は省略または null */
  typeLabel?: string | null
  /** 'YYYY-MM-DD' */
  date: string
  odo: number
  /** 費用(円)。0円可・不明は省略または null */
  cost?: number | null
  shopName?: string | null
  memo?: string | null
}

/**
 * 編集可能なフィールド。
 * 任意項目(customItemId / typeLabel / shopName / memo)は null 指定で
 * 「クリア(値の削除)」、undefined(キー省略)で「変更なし」(§update系の共通契約)。
 *
 * - 種別を「その他」→ 他種別へ変える場合は `customItemId` / `typeLabel` を
 *   リポジトリが自動でクリアする(明示的に null を渡してもよい)
 * - `customItemId` を指定・保持している記録の `typeLabel` は項目名から自動で埋まる
 */
export type MaintenanceRecordUpdate = Partial<
  Omit<
    MaintenanceRecord,
    'id' | 'createdAt' | 'updatedAt' | 'customItemId' | 'typeLabel' | 'shopName' | 'memo'
  >
> & {
  customItemId?: string | null
  typeLabel?: string | null
  shopName?: string | null
  memo?: string | null
}

/** null 指定で「キー削除」扱いにする任意項目 */
const CLEARABLE_KEYS = ['customItemId', 'typeLabel', 'shopName', 'memo', 'groupId'] as const

/**
 * 作業(グループ)の保存で null → 「キー削除」にする任意項目。
 * 項目(`customItemId`)はレコードごとに固定で、作業の編集では付け替えない
 * (項目の変更 = レコードの増減)ため含めない。
 */
const WORK_CLEARABLE_KEYS = ['typeLabel', 'shopName', 'memo', 'groupId'] as const

// ---------------------------------------------------------------------------
// 同時実施(グループ記録・F-23)の入出力
// ---------------------------------------------------------------------------

/**
 * 作業に含める項目1つ(= レコード1件 = S-05 のチップ1つ)。
 *
 * - ユーザー追加項目: `{ type: 'other', customItemId }`。`typeLabel` は**項目名から
 *   自動で埋まる**(渡した値は無視する)
 * - 分類なしの「その他」: `{ type: 'other', typeLabel: '自由記述名' }`
 * - 既定種別: `{ type }`(`typeLabel` は自動でクリアされる)
 */
export interface MaintenanceTargetInput {
  type: MaintenanceType
  /** ユーザー追加項目(§5.3b)のID。`type: 'other'` のときのみ指定できる */
  customItemId?: string | null
  /**
   * 分類なしの「その他」の自由記述名。
   * 更新時は undefined(キー省略)= 変更なし / null = クリア(§update系の共通契約)
   */
  typeLabel?: string | null
}

/**
 * 同時実施の新規作成入力(S-05 の保存)。
 *
 * **1項目でも呼べる**(その場合 `groupId` は付かず、従来の単独記録と同じ形になる)。
 * `date` / `odo` / `cost` / `shopName` / `memo` は**作業全体で共有**する値。
 */
export interface MaintenanceGroupInput {
  vehicleId: string
  /**
   * 選択した項目(**1件以上・重複不可**)。順序は問わない —
   * 保存時に表示順(§5.3 の type 順 → 追加項目の追加順 → その他)へ並べ替える
   */
  targets: readonly MaintenanceTargetInput[]
  /** 'YYYY-MM-DD' */
  date: string
  odo: number
  /**
   * 作業全体の費用(円)。0円可・未入力は省略または null。
   * 保存上は**表示順の先頭レコードだけ**が金額を持ち、残りは null(申し送り#3)
   */
  cost?: number | null
  shopName?: string | null
  memo?: string | null
}

/**
 * 作業(グループ / 単独記録)の編集入力(S-06 詳細・編集)。
 * 任意項目は null で「クリア」・undefined(キー省略)で「変更なし」。
 */
export interface MaintenanceWorkUpdate {
  /**
   * この作業に含める項目(**増減**)。渡すと、
   * 外した項目のレコードは**削除**・足した項目のレコードは**追加**される(1トランザクション)。
   * undefined(キー省略)= 項目は変えない(共有値だけの編集)
   */
  targets?: readonly MaintenanceTargetInput[]
  date?: string
  odo?: number
  /**
   * 作業全体の費用。null = クリア / undefined = 変更なし。
   * **費用を持つ先頭の項目を外しても金額は新しい先頭へ移る**(申し送り#7b) —
   * ユーザーが費用欄を触っていないのに金額が消えることはない
   */
  cost?: number | null
  shopName?: string | null
  memo?: string | null
}

/**
 * 作業の指定。グループは `{ groupId }`、単独記録は `{ recordId }`。
 * **`{ recordId }` にグループのメンバーを渡してもよい**(その作業の全メンバーを引く)
 * ので、S-06 の行タップ(記録IDしか持たない導線)からそのまま使える。
 */
export type MaintenanceWorkRef = { groupId: string } | { recordId: string }

/** 検証・表示名の解決を済ませた項目 */
interface ResolvedTarget {
  /** `maintenanceTargetKey()` の形。1レコード = 1キー */
  key: string
  type: MaintenanceType
  customItemId?: string
  /** 項目名の写し / 自由記述名。undefined = 変更なし・null = クリア */
  typeLabel?: string | null
}

/** ref を人が読める形にする(エラーメッセージ用) */
const describeRef = (ref: MaintenanceWorkRef): string =>
  'groupId' in ref ? `groupId=${ref.groupId}` : ref.recordId

/**
 * 項目の件数・重複をトランザクションの前に弾く(S-05 のバリデーションと同じ条件)。
 * @throws 0件 / 同じ項目を2つ含む場合
 */
function assertTargetsShape(targets: readonly MaintenanceTargetInput[]): void {
  if (targets.length === 0) throw new Error('項目を1つ以上選択してください')
  const duplicated = duplicatedTargetKeys(
    targets.map((target) =>
      maintenanceTargetKey({
        type: target.type,
        ...(target.customItemId ? { customItemId: target.customItemId } : {}),
      }),
    ),
  )
  if (duplicated.length > 0) {
    // 1レコード = 1チップ を保てないとグループの編集が成立しない(申し送り#17)
    throw new Error(`同じ項目を2つ含めることはできません: ${duplicated.join(', ')}`)
  }
}

/**
 * create / update 入口の不変条件チェック(§6.1 不正データはこの層で弾く)。
 * undefined のフィールドは「未指定」としてチェックしない(update の変更なし)。
 */
function assertMaintenanceValues(values: { odo?: number | null; cost?: number | null }): void {
  assertNumber('odo', values.odo, { min: 0 })
  assertNumber('cost', values.cost, { min: 0, nullable: true }) // 0円可・不明(null)可
}

/** 一覧の並び: 日付降順 → 同日はODO降順(S-06) */
const byDateDesc = (a: MaintenanceRecord, b: MaintenanceRecord): number =>
  b.date.localeCompare(a.date) || b.odo - a.odo || b.createdAt.localeCompare(a.createdAt)

export function createMaintenanceRepository(database: AppDatabase) {
  /**
   * ユーザー追加項目(§5.3b)の整合性を確かめ、表示名(= `typeLabel` に写す値)を返す。
   * @throws 既定種別に項目を指定した場合 / 項目が無い・他車両の項目の場合
   */
  async function resolveCustomItemName(
    type: MaintenanceType,
    customItemId: string,
    vehicleId: string,
  ): Promise<string> {
    if (type !== 'other') {
      throw new Error('customItemId は種別「その他」の記録にのみ指定できます')
    }
    const item = await database.maintenanceItems.get(customItemId)
    if (!item) throw new Error(`メンテ項目が見つかりません: ${customItemId}`)
    if (item.vehicleId !== vehicleId) {
      throw new Error('他の車両のメンテ項目では記録できません')
    }
    return item.name
  }

  /**
   * 表示順の基準になる項目マスタ(sortOrder 昇順)。
   * **アーカイブ済みも含める** — 削除した項目の記録が混ざっていても
   * 表示順(= 費用を持つ先頭)がぶれないようにする。
   */
  async function itemOrder(vehicleId: string): Promise<MaintenanceItem[]> {
    const items = await database.maintenanceItems.where('vehicleId').equals(vehicleId).toArray()
    return items.sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt))
  }

  /**
   * 項目の整合性を確かめ、表示名(`typeLabel` に写す値)を解決する。
   * @throws 項目が無い・他車両の項目・既定種別に項目を指定した場合
   */
  async function resolveTargets(
    vehicleId: string,
    targets: readonly MaintenanceTargetInput[],
  ): Promise<ResolvedTarget[]> {
    const resolved: ResolvedTarget[] = []
    for (const target of targets) {
      const customItemId = target.customItemId ?? undefined
      if (customItemId) {
        // 項目名は項目マスタが正(渡された typeLabel は使わない)
        const name = await resolveCustomItemName(target.type, customItemId, vehicleId)
        resolved.push({
          key: maintenanceTargetKey({ type: target.type, customItemId }),
          type: target.type,
          customItemId,
          typeLabel: name,
        })
        continue
      }
      resolved.push({
        key: maintenanceTargetKey({ type: target.type }),
        type: target.type,
        // 既定種別は表示名を持たない(「その他」→ 他種別の編集で旧ラベルを確実に消す)
        typeLabel: target.type === 'other' ? target.typeLabel : null,
      })
    }
    return resolved
  }

  /** 作業のメンバーを引く(`{ recordId }` はその記録が属する作業の全メンバー) */
  async function loadWorkRecords(ref: MaintenanceWorkRef): Promise<MaintenanceRecord[]> {
    if ('groupId' in ref) {
      return database.maintenanceRecords.where('groupId').equals(ref.groupId).toArray()
    }
    const record = await database.maintenanceRecords.get(ref.recordId)
    if (!record) return []
    if (!record.groupId) return [record]
    const members = await database.maintenanceRecords.where('groupId').equals(record.groupId).toArray()
    // 車両をまたいで混ざらないことの保証(壊れたインポートデータへの備え)
    return members.filter((member) => member.vehicleId === record.vehicleId)
  }

  const repository = {
    async create(input: MaintenanceRecordInput): Promise<MaintenanceRecord> {
      assertMaintenanceValues(input)
      const customItemId = input.customItemId ?? undefined
      const now = nowIso()
      const build = (typeLabel: string | null | undefined): MaintenanceRecord => ({
        id: newId(),
        createdAt: now,
        updatedAt: now,
        vehicleId: input.vehicleId,
        type: input.type,
        date: input.date,
        odo: input.odo,
        cost: input.cost ?? null,
        ...stripAbsent({
          customItemId,
          typeLabel,
          shopName: input.shopName,
          memo: input.memo,
        }),
      })

      if (!customItemId) {
        const record = build(input.typeLabel)
        await database.maintenanceRecords.add(record)
        return record
      }
      // 項目名を表示名として写し込む(項目マスタが正。渡された typeLabel は使わない)
      return database.transaction(
        'rw',
        database.maintenanceRecords,
        database.maintenanceItems,
        async () => {
          const name = await resolveCustomItemName(input.type, customItemId, input.vehicleId)
          const record = build(name)
          await database.maintenanceRecords.add(record)
          return record
        },
      )
    },

    async getById(id: string): Promise<MaintenanceRecord | undefined> {
      return database.maintenanceRecords.get(id)
    },

    /** 車両のメンテ履歴(日付降順)。type 指定で種別フィルタ(S-06) */
    async listByVehicle(vehicleId: string, type?: MaintenanceType): Promise<MaintenanceRecord[]> {
      const records = type
        ? await database.maintenanceRecords
            .where('[vehicleId+type]')
            .equals([vehicleId, type])
            .toArray()
        : await database.maintenanceRecords.where('vehicleId').equals(vehicleId).toArray()
      return records.sort(byDateDesc)
    },

    /** 全車両のメンテ記録(エクスポート用・F-11)。時系列昇順 */
    async listAll(): Promise<MaintenanceRecord[]> {
      const records = await database.maintenanceRecords.toArray()
      return records.sort((a, b) => -byDateDesc(a, b))
    },

    /**
     * 同種別の最新実施記録(「前回オイル交換いつ?」/ リマインダー判定の基点)。
     * 無ければ undefined。
     *
     * **ユーザー追加項目は `latestByTarget()` を使うこと** — `type: 'other'` では
     * 複数の項目(ベルト交換・ブレーキパッド…)が混ざってしまう。
     */
    async latestByType(
      vehicleId: string,
      type: MaintenanceType,
    ): Promise<MaintenanceRecord | undefined> {
      const records = await repository.listByVehicle(vehicleId, type)
      return records[0]
    },

    /**
     * 項目(既定種別 / ユーザー追加項目)ごとの最新実施記録。無ければ undefined。
     * 例: `latestByTarget(id, { type: 'other', customItemId })` = 前回のベルト交換
     */
    async latestByTarget(
      vehicleId: string,
      target: MaintenanceTarget,
    ): Promise<MaintenanceRecord | undefined> {
      const records = await repository.listByVehicle(vehicleId, target.type)
      return records.find((record) => isSameTarget(recordTarget(record), target))
    },

    async update(id: string, patch: MaintenanceRecordUpdate): Promise<MaintenanceRecord> {
      assertMaintenanceValues(patch)

      // 対象(種別・項目)を変えない編集は従来どおり1クエリで済ませる
      if (patch.type === undefined && patch.customItemId === undefined) {
        // null=クリア / undefined=変更なし の契約を Dexie パッチへ変換
        const changes = toUpdatePatch(
          { ...patch, updatedAt: nowIso() },
          CLEARABLE_KEYS,
        ) as Partial<MaintenanceRecord>
        const updated = await database.maintenanceRecords.update(id, changes)
        if (updated === 0) throw new Error(`メンテナンス記録が見つかりません: ${id}`)
        return (await database.maintenanceRecords.get(id))!
      }

      return database.transaction(
        'rw',
        database.maintenanceRecords,
        database.maintenanceItems,
        async () => {
          const current = await database.maintenanceRecords.get(id)
          if (!current) throw new Error(`メンテナンス記録が見つかりません: ${id}`)

          const type = patch.type ?? current.type
          // 既定種別に変えたら項目IDは意味を失うので自動でクリアする
          const customItemId =
            type !== 'other'
              ? undefined
              : patch.customItemId === undefined
                ? current.customItemId
                : (patch.customItemId ?? undefined)
          if (patch.customItemId && type !== 'other') {
            throw new Error('customItemId は種別「その他」の記録にのみ指定できます')
          }

          // 表示名: 項目があれば項目名の写し / 既定種別なら消す / それ以外は指定どおり
          const typeLabel = customItemId
            ? await resolveCustomItemName(type, customItemId, current.vehicleId)
            : type !== 'other'
              ? null
              : patch.typeLabel === undefined
                ? (current.typeLabel ?? null)
                : patch.typeLabel

          const changes = toUpdatePatch(
            {
              ...patch,
              type,
              customItemId: customItemId ?? null,
              typeLabel,
              updatedAt: nowIso(),
            },
            CLEARABLE_KEYS,
          ) as Partial<MaintenanceRecord>
          await database.maintenanceRecords.update(id, changes)
          return (await database.maintenanceRecords.get(id))!
        },
      )
    },

    async remove(id: string): Promise<void> {
      await database.maintenanceRecords.delete(id)
    },

    // -----------------------------------------------------------------------
    // 同時実施(グループ記録・F-23)— 作業(1回の入庫)単位の操作
    // -----------------------------------------------------------------------

    /**
     * 選んだ項目をまとめて記録する(S-05 の保存。**1トランザクション**)。
     *
     * - **項目ごとに1レコード**を作り、同じ `groupId` / 実施日 / ODO / 店舗 / メモ を
     *   共有する。**1項目だけなら `groupId` を付けない**(従来の単独記録と同じ形)
     * - 費用は**作業全体で1つ**。表示順の先頭レコードに金額を入れ、残りは null
     *   (費用集計・CSVはレコードを素朴に合計してよい = 二重計上しない)
     * - **リマインダー(F-12)のリセットは全項目で効く** — 項目ごとにレコードが
     *   できるため、判定側(`latestByTarget`)に特別扱いは要らない
     *
     * @returns 保存したレコード(**表示順**。先頭が費用を持つ)
     * @throws 項目が0件 / 同じ項目を2つ含む / 項目が無い・他車両の項目の場合は
     *   **1件も保存されない**(全部成功か全部失敗か)
     */
    async createGroup(input: MaintenanceGroupInput): Promise<MaintenanceRecord[]> {
      assertMaintenanceValues(input)
      assertTargetsShape(input.targets)
      return database.transaction(
        'rw',
        database.maintenanceRecords,
        database.maintenanceItems,
        async () => {
          const items = await itemOrder(input.vehicleId)
          const resolved = await resolveTargets(input.vehicleId, input.targets)
          const ordered = [...resolved].sort(
            (a, b) => maintenanceDisplayRank(a, items) - maintenanceDisplayRank(b, items),
          )
          const now = nowIso()
          // groupId は**2項目以上のときだけ**(単独記録は従来のデータと同じ形を保つ)
          const groupId = ordered.length > 1 ? newId() : undefined
          const records: MaintenanceRecord[] = ordered.map((target, index) => ({
            id: newId(),
            createdAt: now,
            updatedAt: now,
            vehicleId: input.vehicleId,
            type: target.type,
            date: input.date,
            odo: input.odo,
            // 費用は表示順の先頭レコードだけが持つ(残りは null)
            cost: index === 0 ? (input.cost ?? null) : null,
            ...stripAbsent({
              groupId,
              customItemId: target.customItemId,
              typeLabel: target.typeLabel,
              shopName: input.shopName,
              memo: input.memo,
            }),
          }))
          await database.maintenanceRecords.bulkAdd(records)
          return records
        },
      )
    },

    /**
     * グループの全メンバーを取得する(**表示順**)。存在しなければ空配列。
     *
     * `groupId` を持つレコードが1件しか無い状態(インポート・部分復元)でも
     * **エラーにせず1件を返す** — UIは単独記録として扱う(申し送り#6)。
     */
    async getGroup(groupId: string): Promise<MaintenanceRecord[]> {
      return repository.getWork({ groupId })
    },

    /**
     * 作業の全メンバーを取得する(**表示順**)。存在しなければ空配列。
     * `{ recordId }` にグループのメンバーを渡すと、その作業の全メンバーが返る
     * (S-06 の行タップ → 詳細・編集。記録IDしか無い導線でそのまま使える)。
     */
    async getWork(ref: MaintenanceWorkRef): Promise<MaintenanceRecord[]> {
      const members = await loadWorkRecords(ref)
      if (members.length === 0) return []
      return sortWorkMembers(members, await itemOrder(members[0].vehicleId))
    },

    /**
     * 車両のメンテ履歴を**作業単位に畳んで**返す(S-06 の一覧 / S-01 の直近メンテ)。
     * 並びは日付降順で、グループは1件にまとまる。
     *
     * **種別フィルタはこの結果に対して掛ける**(申し送り#16「畳んでから絞る」)。
     * `listByVehicle(vehicleId, type)` でレコード単位に先に絞ると、ヒットした
     * レコードしか手元に残らず**同じグループの他の項目名を出せない**ため、
     * 一覧では使わないこと。絞り込みには `logic/maintenanceGroup.ts` の
     * `workMatchesMaintenanceTypes()` / `matchesMaintenanceTypes()` を使う。
     */
    async listWorksByVehicle(vehicleId: string): Promise<MaintenanceWork<MaintenanceRecord>[]> {
      const [records, items] = await Promise.all([
        repository.listByVehicle(vehicleId),
        itemOrder(vehicleId),
      ])
      return groupMaintenanceRecords(records, items)
    },

    /** グループの共有フィールドと項目の増減を1トランザクションで保存する */
    async updateGroup(
      groupId: string,
      patch: MaintenanceWorkUpdate,
    ): Promise<MaintenanceRecord[]> {
      return repository.updateWork({ groupId }, patch)
    },

    /**
     * 作業(グループ / 単独記録)を編集する(S-06 詳細・編集。**1トランザクション**)。
     *
     * 1回の保存で次をまとめて行う(途中で失敗しても何も変わらない = 申し送り#7):
     *   1. 外した項目のレコードを**削除**する
     *   2. 足した項目のレコードを**追加**する(共有値は作業の値をそのまま持つ)
     *   3. 残った項目の共有値(実施日・ODO・費用・店舗・メモ)を**更新**する
     *   4. 費用を**表示順の先頭レコードに寄せ直す**(申し送り#7b。
     *      費用を持つ項目を外しても金額は新しい先頭へ移り、消えない)
     *   5. 項目が1つになったら `groupId` を**外す**(= 単独記録に戻る。ユーザーには見せない)。
     *      1つから2つ以上に増えたら新しい `groupId` を付ける
     *
     * @returns 保存後のレコード(**表示順**)。項目を外した件数は
     *   呼び出し前のメンバー数との差で分かる
     * @throws 作業が見つからない / 項目が0件 / 同じ項目を2つ含む場合
     */
    async updateWork(
      ref: MaintenanceWorkRef,
      patch: MaintenanceWorkUpdate,
    ): Promise<MaintenanceRecord[]> {
      assertMaintenanceValues(patch)
      if (patch.targets !== undefined) assertTargetsShape(patch.targets)

      return database.transaction(
        'rw',
        database.maintenanceRecords,
        database.maintenanceItems,
        async () => {
          const current = await loadWorkRecords(ref)
          if (current.length === 0) {
            throw new Error(`メンテナンス記録が見つかりません: ${describeRef(ref)}`)
          }
          const vehicleId = current[0].vehicleId
          const items = await itemOrder(vehicleId)
          const members = sortWorkMembers(current, items)
          const head = members[0]
          const now = nowIso()

          // --- 共有値(undefined = 変更なし / null = クリア)---
          const date = patch.date ?? head.date
          const odo = patch.odo ?? head.odo
          const shopName = patch.shopName === undefined ? head.shopName : (patch.shopName ?? undefined)
          const memo = patch.memo === undefined ? head.memo : (patch.memo ?? undefined)
          // 費用は「作業全体で1つ」。未指定なら現在の値(唯一 null でない cost)を引き継ぐ
          const cost = patch.cost === undefined ? readWorkCost(members, items) : patch.cost

          // --- 項目の増減 ---
          const resolved =
            patch.targets === undefined ? null : await resolveTargets(vehicleId, patch.targets)
          const keyOf = (record: MaintenanceRecord): string =>
            maintenanceTargetKey(recordTarget(record))
          const wantedKeys = resolved === null ? null : new Set(resolved.map((t) => t.key))
          const kept =
            wantedKeys === null ? members : members.filter((record) => wantedKeys.has(keyOf(record)))
          const removed =
            wantedKeys === null ? [] : members.filter((record) => !wantedKeys.has(keyOf(record)))
          const existingKeys = new Set(members.map(keyOf))
          const addedTargets = resolved === null ? [] : resolved.filter((t) => !existingKeys.has(t.key))

          // 項目が1つになったら groupId を外し、2つ以上なら共有IDを維持・新規発行する
          const finalCount = kept.length + addedTargets.length
          const groupId =
            finalCount > 1 ? (members.find((record) => record.groupId)?.groupId ?? newId()) : undefined

          // 追加するレコードは共有値をそのまま持つ(cost はこの後まとめて割り当てる)
          const addedDraft: MaintenanceRecord[] = addedTargets.map((target) => ({
            id: newId(),
            createdAt: now,
            updatedAt: now,
            vehicleId,
            type: target.type,
            date,
            odo,
            cost: null,
            ...stripAbsent({
              groupId,
              customItemId: target.customItemId,
              typeLabel: target.typeLabel,
              shopName,
              memo,
            }),
          }))

          // --- 費用の付け替え(表示順の先頭だけが金額を持つ)---
          //
          // **足した項目が新しい先頭になることもある**(例: 費用を持つオイル交換を外して
          // タイヤ交換を足す)。残ったレコードだけに割り当てると、その場合に金額が
          // 消えてしまうため、追加するレコードにも同じ割り当てを反映する(申し送り#7b)。
          const finalMembers = [...kept, ...addedDraft]
          const costs = assignWorkCosts(finalMembers, cost, items)
          const added = addedDraft.map((record) => ({
            ...record,
            cost: costs.get(record.id) ?? null,
          }))
          const labelOf = new Map(resolved?.map((target) => [target.key, target.typeLabel]) ?? [])

          if (removed.length > 0) {
            await database.maintenanceRecords.bulkDelete(removed.map((record) => record.id))
          }
          for (const record of kept) {
            const changes = toUpdatePatch(
              {
                date,
                odo,
                // cost は null が正規の値(クリア扱いにしない)
                cost: costs.get(record.id) ?? null,
                groupId: groupId ?? null,
                shopName: shopName ?? null,
                memo: memo ?? null,
                // 項目を渡していないときは表示名に触らない(undefined = 変更なし)
                typeLabel: resolved === null ? undefined : labelOf.get(keyOf(record)),
                updatedAt: now,
              },
              WORK_CLEARABLE_KEYS,
            ) as Partial<MaintenanceRecord>
            await database.maintenanceRecords.update(record.id, changes)
          }
          if (added.length > 0) await database.maintenanceRecords.bulkAdd(added)

          const saved = await database.maintenanceRecords.bulkGet(
            finalMembers.map((record) => record.id),
          )
          return sortWorkMembers(
            saved.filter((record): record is MaintenanceRecord => record !== undefined),
            items,
          )
        },
      )
    },

    /** グループのレコードを**全部**削除する(作業ごとの削除。1トランザクション) */
    async removeGroup(groupId: string): Promise<void> {
      await repository.removeWork({ groupId })
    },

    /**
     * 作業(グループ / 単独記録)を削除する(S-06 の「この作業を削除する」)。
     * グループなら**メンバー全部**を1トランザクションで消す。
     *
     * 削除すると、その作業に含まれていた**全項目のリマインダー判定が前の状態に戻る**
     * (項目ごとにレコードがあるため、判定側の特別扱いは不要)。
     *
     * @returns 削除した件数(トーストの「◯項目」に使える)
     */
    async removeWork(ref: MaintenanceWorkRef): Promise<number> {
      return database.transaction('rw', database.maintenanceRecords, async () => {
        const members = await loadWorkRecords(ref)
        if (members.length === 0) return 0
        await database.maintenanceRecords.bulkDelete(members.map((record) => record.id))
        return members.length
      })
    },
  }
  return repository
}

export type MaintenanceRepository = ReturnType<typeof createMaintenanceRepository>

/** アプリ本体で使うシングルトン */
export const maintenanceRepository = createMaintenanceRepository(db)
