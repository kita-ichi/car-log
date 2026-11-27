/**
 * メンテナンス記録リポジトリ(§5.3 MaintenanceRecord / S-05・S-06)
 */
import { db, type AppDatabase } from '../database'
import type { MaintenanceRecord, MaintenanceType } from '../../types/models'
import { isSameTarget, recordTarget, type MaintenanceTarget } from '../../logic/reminder'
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
const CLEARABLE_KEYS = ['customItemId', 'typeLabel', 'shopName', 'memo'] as const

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
  }
  return repository
}

export type MaintenanceRepository = ReturnType<typeof createMaintenanceRepository>

/** アプリ本体で使うシングルトン */
export const maintenanceRepository = createMaintenanceRepository(db)
