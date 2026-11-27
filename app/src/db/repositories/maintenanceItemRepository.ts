/**
 * メンテ項目マスタ(§5.3b MaintenanceItem / F-12)
 *
 * **ユーザーが追加した項目だけ**を持つ(ベルト交換・ブレーキパッド・クーラント等)。
 * 既定9種(`MaintenanceType`)はコード側の固定値で、このテーブルには入らない。
 *
 * 項目は車両ごと。メンテ記録(S-05)では `type: 'other'` + `customItemId` として
 * 第一級の項目として記録でき、リマインダー(F-12)は `customItemId` で突き合わせる。
 *
 * - 削除APIは原則使わない方針: 記録がある項目は `archive()` で非表示にする
 *   (記録と履歴は保持。車両と同じ考え方)
 * - 項目名を変えると、その項目の記録の `typeLabel`(表示名の写し)も追従する
 */
import { db, type AppDatabase } from '../database'
import type { MaintenanceItem } from '../../types/models'
import { assertNumber, newId, nowIso } from './helpers'

/** 項目の新規追加入力 */
export interface MaintenanceItemInput {
  vehicleId: string
  /** 表示名(前後の空白は除去して保存)。同一車両内で重複不可 */
  name: string
  /** 並び順。省略時は末尾(既存の最大 + 1) */
  sortOrder?: number
}

/** 編集可能なフィールド(undefined = 変更なし) */
export interface MaintenanceItemUpdate {
  name?: string
  sortOrder?: number
  isArchived?: boolean
}

/** 一覧の並び: sortOrder 昇順 → 作成順 */
const byOrder = (a: MaintenanceItem, b: MaintenanceItem): number =>
  a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt)

/** 項目名の正規化(前後の空白除去)。空は許容しない */
function normalizeName(name: string): string {
  const trimmed = name.trim()
  if (trimmed === '') throw new Error('項目名は空にできません')
  return trimmed
}

export function createMaintenanceItemRepository(database: AppDatabase) {
  /** 同一車両に同名の項目があるか(自分自身は除く)。アーカイブ済みも重複とみなす */
  async function assertNameAvailable(
    vehicleId: string,
    name: string,
    exceptId?: string,
  ): Promise<void> {
    const items = await database.maintenanceItems.where('vehicleId').equals(vehicleId).toArray()
    if (items.some((item) => item.id !== exceptId && item.name === name)) {
      throw new Error(`同じ名前の項目がすでにあります: ${name}`)
    }
  }

  const repository = {
    /** 項目を追加して追加後のエンティティを返す */
    async create(input: MaintenanceItemInput): Promise<MaintenanceItem> {
      const name = normalizeName(input.name)
      assertNumber('sortOrder', input.sortOrder)
      const now = nowIso()
      return database.transaction('rw', database.maintenanceItems, async () => {
        await assertNameAvailable(input.vehicleId, name)
        const sortOrder = input.sortOrder ?? (await repository.nextSortOrder(input.vehicleId))
        const item: MaintenanceItem = {
          id: newId(),
          createdAt: now,
          updatedAt: now,
          vehicleId: input.vehicleId,
          name,
          sortOrder,
          isArchived: false,
        }
        await database.maintenanceItems.add(item)
        return item
      })
    },

    async getById(id: string): Promise<MaintenanceItem | undefined> {
      return database.maintenanceItems.get(id)
    },

    /**
     * 車両の項目一覧(並び順)。
     * 既定では**アーカイブ済みを除く**(S-05 の選択肢・S-10 の一覧はこれを使う)。
     * `includeArchived: true` は編集画面や履歴のラベル解決用。
     */
    async listByVehicle(
      vehicleId: string,
      options: { includeArchived?: boolean } = {},
    ): Promise<MaintenanceItem[]> {
      const items = await database.maintenanceItems.where('vehicleId').equals(vehicleId).toArray()
      return items.filter((item) => options.includeArchived || !item.isArchived).sort(byOrder)
    },

    /** 全車両の項目(エクスポート用・F-11)。車両ID → 並び順 */
    async listAll(): Promise<MaintenanceItem[]> {
      const items = await database.maintenanceItems.toArray()
      return items.sort((a, b) => a.vehicleId.localeCompare(b.vehicleId) || byOrder(a, b))
    },

    /** 末尾に追加するための sortOrder(既存の最大 + 1) */
    async nextSortOrder(vehicleId: string): Promise<number> {
      const items = await database.maintenanceItems.where('vehicleId').equals(vehicleId).toArray()
      return items.reduce((max, item) => Math.max(max, item.sortOrder + 1), 0)
    },

    /**
     * 項目を更新する。
     *
     * **項目名を変更すると、その項目のメンテ記録の `typeLabel`(表示名の写し)も
     * 同じトランザクションで書き換える** — 突き合わせキーは `customItemId` なので
     * リマインダーの判定は改名の影響を受けない(履歴の対応も切れない)。
     * 記録の `updatedAt` は動かさない(ユーザーが編集した値は変わっていないため)。
     */
    async update(id: string, patch: MaintenanceItemUpdate): Promise<MaintenanceItem> {
      assertNumber('sortOrder', patch.sortOrder)
      const name = patch.name === undefined ? undefined : normalizeName(patch.name)
      return database.transaction(
        'rw',
        database.maintenanceItems,
        database.maintenanceRecords,
        async () => {
          const current = await database.maintenanceItems.get(id)
          if (!current) throw new Error(`メンテ項目が見つかりません: ${id}`)
          if (name !== undefined && name !== current.name) {
            await assertNameAvailable(current.vehicleId, name, id)
          }
          await database.maintenanceItems.update(id, {
            ...(name !== undefined ? { name } : {}),
            ...(patch.sortOrder !== undefined ? { sortOrder: patch.sortOrder } : {}),
            ...(patch.isArchived !== undefined ? { isArchived: patch.isArchived } : {}),
            updatedAt: nowIso(),
          })
          if (name !== undefined && name !== current.name) {
            await repository.syncRecordLabels(id, name)
          }
          return (await database.maintenanceItems.get(id))!
        },
      )
    },

    /**
     * 項目名の写し(`MaintenanceRecord.typeLabel`)を記録側に反映する。
     * `update()` が自動で呼ぶため、通常は直接呼ばない。
     *
     * @returns 書き換えた記録の件数
     */
    async syncRecordLabels(itemId: string, name: string): Promise<number> {
      const item = await database.maintenanceItems.get(itemId)
      // 項目を消した後でも呼べるように、車両が分かる場合だけ索引を使って絞る
      const records = item
        ? await database.maintenanceRecords.where('vehicleId').equals(item.vehicleId).toArray()
        : await database.maintenanceRecords.toArray()
      const targets = records.filter((record) => record.customItemId === itemId)
      for (const record of targets) {
        await database.maintenanceRecords.update(record.id, { typeLabel: name })
      }
      return targets.length
    },

    /** この項目で記録されているメンテ記録の件数(削除可否の判断・UIの注記用) */
    async countRecords(itemId: string): Promise<number> {
      const item = await database.maintenanceItems.get(itemId)
      if (!item) return 0
      const records = await database.maintenanceRecords.where('vehicleId').equals(item.vehicleId).toArray()
      return records.filter((record) => record.customItemId === itemId).length
    },

    /** 使わなくなった項目を非表示にする(記録・履歴は保持。リマインダーも残る) */
    async archive(id: string): Promise<MaintenanceItem> {
      return repository.update(id, { isArchived: true })
    },

    /** アーカイブを解除する */
    async unarchive(id: string): Promise<MaintenanceItem> {
      return repository.update(id, { isArchived: false })
    },

    /**
     * S-10a「この項目を削除する」の実体。**UIからはこれを呼ぶ**。
     *
     * 履歴を失わないよう、記録の有無で振る舞いを変える:
     * - 記録が**0件**: 項目とそのリマインダーを完全に削除する(間違えて追加した項目)
     * - 記録が**ある**: 項目は**アーカイブ**して履歴の表示名を残し、
     *   リマインダーだけ削除する(= もう知らせないが、過去の記録は消えない)
     *
     * どちらになったかは戻り値で分かるので、UIの完了トーストを出し分けられる
     * (例: 「削除しました」/「リマインダーを削除しました(履歴は残ります)」)。
     */
    async discard(
      id: string,
    ): Promise<{ deleted: boolean; archived: boolean; recordCount: number }> {
      return database.transaction(
        'rw',
        database.maintenanceItems,
        database.maintenanceRecords,
        database.reminderRules,
        async () => {
          const item = await database.maintenanceItems.get(id)
          if (!item) throw new Error(`メンテ項目が見つかりません: ${id}`)
          const recordCount = await repository.countRecords(id)
          const rules = await database.reminderRules.toArray()
          await database.reminderRules.bulkDelete(
            rules.filter((rule) => rule.customItemId === id).map((rule) => rule.id),
          )
          if (recordCount === 0) {
            await database.maintenanceItems.delete(id)
            return { deleted: true, archived: false, recordCount }
          }
          await database.maintenanceItems.update(id, { isArchived: true, updatedAt: nowIso() })
          return { deleted: false, archived: true, recordCount }
        },
      )
    },

    /**
     * 項目を完全に削除する(**記録が1件も無い場合のみ**)。
     * 間違えて追加した項目の取り消し用。その項目のリマインダールールも一緒に消える。
     *
     * 記録がある項目は削除できない(履歴の表示名を失うため)。`archive()` を使うこと。
     *
     * @throws 記録が存在する場合
     */
    async remove(id: string): Promise<void> {
      await database.transaction(
        'rw',
        database.maintenanceItems,
        database.maintenanceRecords,
        database.reminderRules,
        async () => {
          const count = await repository.countRecords(id)
          if (count > 0) {
            throw new Error(
              `この項目には記録が${count}件あります。削除する代わりにアーカイブしてください`,
            )
          }
          const rules = await database.reminderRules.toArray()
          const ruleIds = rules.filter((rule) => rule.customItemId === id).map((rule) => rule.id)
          await database.reminderRules.bulkDelete(ruleIds)
          await database.maintenanceItems.delete(id)
        },
      )
    },
  }
  return repository
}

export type MaintenanceItemRepository = ReturnType<typeof createMaintenanceItemRepository>

/** アプリ本体で使うシングルトン */
export const maintenanceItemRepository = createMaintenanceItemRepository(db)
