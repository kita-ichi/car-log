/**
 * リマインダールールのリポジトリ(§5.4 ReminderRule / F-12 / 画面 S-10・S-01)
 *
 * - ルールは「車両 × 項目」につき1件(同じ対象のルールは重複して作れない)
 * - 対象は既定9種(`maintenanceType`)か、ユーザー追加項目
 *   (`maintenanceType: 'other'` + `customItemId` → §5.3b MaintenanceItem)
 * - 判定(次回目安・ステータス)は保存しない。`evaluateForVehicle()` が
 *   `logic/reminder.ts` の純粋関数で都度計算する
 */
import { db, type AppDatabase } from '../database'
import type { MaintenanceItem, MaintenanceType, ReminderRule } from '../../types/models'
import {
  DEFAULT_REMINDER_RULES,
  estimateCurrentOdo,
  evaluateReminders,
  localToday,
  maintenanceTargetKey,
  ruleTarget,
  summarizeReminders,
  type ReminderJudgement,
  type ReminderSummary,
} from '../../logic/reminder'
import { MAINTENANCE_TYPE_ORDER } from '../../logic/labels'
import {
  isMaintenanceTypeAvailable,
  visibleReminderRules,
} from '../../logic/maintenanceTypeAvailability'
import { defaultItemPresetsFor } from '../../logic/reminderPresets'
import { assertNumber, newId, nowIso, stripAbsent, toUpdatePatch } from './helpers'
import { createFuelRecordRepository } from './fuelRecordRepository'
import { createMaintenanceRepository } from './maintenanceRepository'
import {
  KEY_ITEM_SEEDED_VEHICLE_IDS,
  KEY_REMINDER_SEEDED_VEHICLE_IDS,
  readVehicleIdList,
} from './settingsRepository'

/** ルールの新規作成入力 */
export interface ReminderRuleInput {
  vehicleId: string
  /** 対象のメンテ種別。ユーザー追加項目なら 'other' */
  maintenanceType: MaintenanceType
  /** maintenanceType === 'other' のときは必須(その項目のID) */
  customItemId?: string | null
  /** 距離間隔(km)。intervalMonths と少なくとも一方は必須 */
  intervalKm?: number | null
  /** 期間間隔(月・整数) */
  intervalMonths?: number | null
  /** 省略時 true */
  isEnabled?: boolean
}

/**
 * 編集可能なフィールド。
 * 任意項目(customItemId / intervalKm / intervalMonths)は null 指定で
 * 「クリア(値の削除)」、undefined(キー省略)で「変更なし」(§update系の共通契約)。
 *
 * 対象を既定種別に変えた場合(`maintenanceType` が 'other' 以外)は
 * `customItemId` を自動でクリアする。
 */
export interface ReminderRuleUpdate {
  maintenanceType?: MaintenanceType
  customItemId?: string | null
  intervalKm?: number | null
  intervalMonths?: number | null
  isEnabled?: boolean
}

/** null 指定で「キー削除」扱いにする任意項目 */
const CLEARABLE_KEYS = ['customItemId', 'intervalKm', 'intervalMonths'] as const

/** 車両1台のリマインダー判定結果(S-01 ホーム・S-10 設定一覧) */
export interface VehicleReminderStatus {
  vehicleId: string
  /** 判定の基準日 'YYYY-MM-DD' */
  today: string
  /** 判定に使った現在ODO(§6.2 の推定。null = 距離判定不可) */
  currentOdo: number | null
  /** 有効なルールの判定結果(緊急度順) */
  judgements: ReminderJudgement[]
  /** ステータス別の件数 */
  summary: ReminderSummary
}

/**
 * 車両タイプごとの既定項目のシード結果(F-12b)。
 * `items` と `itemRules` は**同じ並びで1:1**(項目1件につきルール1件)。
 */
export interface DefaultItemSeedResult {
  /** 新しく作られたメンテ項目(§5.3b) */
  items: MaintenanceItem[]
  /** その項目に付けたリマインダールール */
  itemRules: ReminderRule[]
}

/** `ensureDefaults()` の結果(既定ルール + 既定項目) */
export interface DefaultSeedResult extends DefaultItemSeedResult {
  /** 新しく作られた既定の種別ルール(§6.2 の既定値表) */
  rules: ReminderRule[]
}

/** 一覧の並び: 既定9種の定義順 → ユーザー追加項目(作成順) */
function byTypeOrder(a: ReminderRule, b: ReminderRule): number {
  const rank = (rule: ReminderRule): number => {
    // ユーザー追加項目(other + customItemId)は既定種別の後ろにまとめる
    if (rule.customItemId) return MAINTENANCE_TYPE_ORDER.length
    const index = MAINTENANCE_TYPE_ORDER.indexOf(rule.maintenanceType)
    return index < 0 ? MAINTENANCE_TYPE_ORDER.length : index
  }
  return rank(a) - rank(b) || a.createdAt.localeCompare(b.createdAt)
}

/** 間隔の不変条件チェック(§6.1 不正データはこの層で弾く) */
function assertIntervals(values: { intervalKm?: number | null; intervalMonths?: number | null }): void {
  assertNumber('intervalKm', values.intervalKm, { greaterThan: 0, nullable: true })
  assertNumber('intervalMonths', values.intervalMonths, { greaterThan: 0, nullable: true })
  // 期間は月単位の整数のみ(次回目安日の算出 addMonths が月数の整数を前提にしている)
  if (
    values.intervalMonths !== undefined &&
    values.intervalMonths !== null &&
    !Number.isInteger(values.intervalMonths)
  ) {
    throw new Error(`intervalMonths は月単位の整数で指定してください: ${values.intervalMonths}`)
  }
}

export function createReminderRepository(database: AppDatabase) {
  const fuelRecords = createFuelRecordRepository(database)
  const maintenance = createMaintenanceRepository(database)

  /** 対象(種別 / ユーザー追加項目)の整合性チェック */
  async function assertTarget(
    maintenanceType: MaintenanceType,
    customItemId: string | undefined,
    vehicleId: string,
  ): Promise<void> {
    if (maintenanceType === 'other') {
      if (!customItemId) {
        throw new Error(
          '「その他」をリマインダーの対象にするには項目(customItemId)を指定してください',
        )
      }
      const item = await database.maintenanceItems.get(customItemId)
      if (!item) throw new Error(`メンテ項目が見つかりません: ${customItemId}`)
      if (item.vehicleId !== vehicleId) {
        throw new Error('他の車両のメンテ項目はリマインダーの対象にできません')
      }
    } else if (customItemId) {
      throw new Error('既定の種別に customItemId は指定できません')
    }
  }

  /** 同じ対象のルールが既にないか(1車両 × 1項目で1件) */
  async function assertTargetAvailable(
    vehicleId: string,
    maintenanceType: MaintenanceType,
    customItemId: string | undefined,
    exceptId?: string,
  ): Promise<void> {
    const key = maintenanceTargetKey({ type: maintenanceType, customItemId })
    const existing = await database.reminderRules.where('vehicleId').equals(vehicleId).toArray()
    if (existing.some((rule) => rule.id !== exceptId && maintenanceTargetKey(ruleTarget(rule)) === key)) {
      throw new Error('この項目のリマインダーはすでにあります')
    }
  }

  const repository = {
    /** ルールを追加して追加後のエンティティを返す(S-10) */
    async create(input: ReminderRuleInput): Promise<ReminderRule> {
      assertIntervals(input)
      const customItemId = input.customItemId ?? undefined
      if (input.intervalKm == null && input.intervalMonths == null) {
        throw new Error('距離間隔(km)と期間間隔(月)のどちらか一方は必須です')
      }
      const now = nowIso()
      return database.transaction(
        'rw',
        database.reminderRules,
        database.maintenanceItems,
        async () => {
          await assertTarget(input.maintenanceType, customItemId, input.vehicleId)
          await assertTargetAvailable(input.vehicleId, input.maintenanceType, customItemId)
          const rule: ReminderRule = {
            id: newId(),
            createdAt: now,
            updatedAt: now,
            vehicleId: input.vehicleId,
            maintenanceType: input.maintenanceType,
            isEnabled: input.isEnabled ?? true,
            ...stripAbsent({
              customItemId,
              intervalKm: input.intervalKm,
              intervalMonths: input.intervalMonths,
            }),
          }
          await database.reminderRules.add(rule)
          return rule
        },
      )
    },

    async getById(id: string): Promise<ReminderRule | undefined> {
      return database.reminderRules.get(id)
    },

    /**
     * 車両のルール一覧(既定種別の定義順 → ユーザー追加項目)。
     * **無効(isEnabled: false)のルールも含む**(S-10 は有効/無効を切り替える画面)。
     *
     * **車両タイプでの出し分けはしない**(保存されているルールをそのまま返す)。
     * 画面に出す一覧は `listVisibleByVehicle()` を使うこと。
     */
    async listByVehicle(vehicleId: string): Promise<ReminderRule[]> {
      const rules = await database.reminderRules.where('vehicleId').equals(vehicleId).toArray()
      return rules.sort(byTypeOrder)
    },

    /**
     * **画面に出すルール一覧**(S-10 リマインダー設定)。
     *
     * `listByVehicle()` から、**その車両タイプに当てはまらない既定種別**のルールを除く
     * (バイクのタイヤ交換・ワイパー交換。`logic/maintenanceTypeAvailability.ts`)。
     * ただし**その種別のメンテ記録がある**ルールは除かない — 隠したせいで既存の記録の
     * 次回目安が見えなくなってはいけないため(逃げ道)。
     *
     * **ルールは消さない**(マイグレーションしない)。そのため車両タイプを後から
     * 変えれば、現在の `vehicleType` に従って表示が切り替わる。
     */
    async listVisibleByVehicle(vehicleId: string): Promise<ReminderRule[]> {
      const [rules, records, vehicle] = await Promise.all([
        repository.listByVehicle(vehicleId),
        maintenance.listByVehicle(vehicleId),
        database.vehicles.get(vehicleId),
      ])
      // 車両が見つからない場合は絞り込みの根拠が無いのでそのまま返す
      if (!vehicle) return rules
      return visibleReminderRules(rules, vehicle.vehicleType, records)
    },

    /** 全車両のルール(エクスポート用・F-11)。車両ID → 並び順 */
    async listAll(): Promise<ReminderRule[]> {
      const rules = await database.reminderRules.toArray()
      return rules.sort((a, b) => a.vehicleId.localeCompare(b.vehicleId) || byTypeOrder(a, b))
    },

    /** ルールを更新して更新後のエンティティを返す(S-10) */
    async update(id: string, patch: ReminderRuleUpdate): Promise<ReminderRule> {
      assertIntervals(patch)
      return database.transaction(
        'rw',
        database.reminderRules,
        database.maintenanceItems,
        async () => {
          const current = await database.reminderRules.get(id)
          if (!current) throw new Error(`リマインダーが見つかりません: ${id}`)

          const maintenanceType = patch.maintenanceType ?? current.maintenanceType
          // 既定種別に変えたら項目IDは意味を失うので自動でクリアする
          const customItemId =
            maintenanceType !== 'other'
              ? undefined
              : patch.customItemId === undefined
                ? current.customItemId
                : (patch.customItemId ?? undefined)
          const intervalKm =
            patch.intervalKm === undefined ? current.intervalKm : (patch.intervalKm ?? undefined)
          const intervalMonths =
            patch.intervalMonths === undefined
              ? current.intervalMonths
              : (patch.intervalMonths ?? undefined)
          if (intervalKm == null && intervalMonths == null) {
            throw new Error('距離間隔(km)と期間間隔(月)のどちらか一方は必須です')
          }

          await assertTarget(maintenanceType, customItemId, current.vehicleId)
          if (maintenanceTargetKey({ type: maintenanceType, customItemId }) !==
            maintenanceTargetKey(ruleTarget(current))) {
            await assertTargetAvailable(current.vehicleId, maintenanceType, customItemId, id)
          }

          // null=クリア / undefined=変更なし の契約を Dexie パッチへ変換
          const changes = toUpdatePatch(
            {
              maintenanceType: patch.maintenanceType,
              // 自動クリアを効かせるため、算出後の値を null/値 で渡す
              customItemId: customItemId ?? null,
              intervalKm: intervalKm ?? null,
              intervalMonths: intervalMonths ?? null,
              isEnabled: patch.isEnabled,
              updatedAt: nowIso(),
            },
            CLEARABLE_KEYS,
          ) as Partial<ReminderRule>
          await database.reminderRules.update(id, changes)
          return (await database.reminderRules.get(id))!
        },
      )
    },

    /** 有効 / 無効を切り替える(S-10 のトグル) */
    async setEnabled(id: string, isEnabled: boolean): Promise<ReminderRule> {
      return repository.update(id, { isEnabled })
    },

    /** ルールを削除する。**削除したルールはシードで復活しない** */
    async remove(id: string): Promise<void> {
      await database.reminderRules.delete(id)
    },

    // -----------------------------------------------------------------------
    // 既定ルールのシード(§6.2 初期ルール既定値)
    // -----------------------------------------------------------------------

    /**
     * 車両に既定ルール(§6.2 の既定値表)を**一度だけ**セットする。
     *
     * - 2回目以降の呼び出しは何もしない(`AppSettings.reminderSeededVehicleIds` の印で判定)。
     *   **ルールの有無では判定しない** — ユーザーが削除・全消ししたルールが
     *   起動のたびに復活してしまうため
     * - 既に同じ対象のルールがある場合はその項目だけスキップする
     * - **その車両タイプに当てはまらない種別のルールは作らない**(バイクのワイパー交換。
     *   `logic/maintenanceTypeAvailability.ts`)。バイクは6件になる
     * - 車両登録(`vehicleRepository.create()`)の直後に呼ぶこと。
     *   呼び忘れても `ensureDefaultRulesForAllVehicles()` が後から補完する
     *
     * **車両タイプを後から変えてもシードはやり直さない**(印が付いているため)。
     * バイク → 車に変えた場合にワイパー交換のルールは生えてこないが、これは
     * 「削除・変更したルールを復活させない」というシードの約束と同じ扱いで、
     * 必要なら S-10a の「よく使う項目」から既定種別ルールとして追加できる。
     *
     * @returns 新しく作られたルール(シード済み・既存ありなら空配列)
     */
    async ensureDefaultRules(vehicleId: string): Promise<ReminderRule[]> {
      const now = nowIso()
      return database.transaction(
        'rw',
        database.reminderRules,
        database.settings,
        database.vehicles,
        async () => {
          const vehicle = await database.vehicles.get(vehicleId)
          if (!vehicle) throw new Error(`車両が見つかりません: ${vehicleId}`)

          const entry = await database.settings.get(KEY_REMINDER_SEEDED_VEHICLE_IDS)
          const seeded = readVehicleIdList(entry?.value)
          if (seeded.includes(vehicleId)) return []

          const existing = await database.reminderRules.where('vehicleId').equals(vehicleId).toArray()
          const taken = new Set(existing.map((rule) => maintenanceTargetKey(ruleTarget(rule))))
          const created: ReminderRule[] = DEFAULT_REMINDER_RULES.filter(
            (preset) =>
              // その車両タイプに当てはまらない種別のルールは**作らない**
              // (バイクのワイパー交換。logic/maintenanceTypeAvailability.ts)
              isMaintenanceTypeAvailable(preset.maintenanceType, vehicle.vehicleType) &&
              !taken.has(maintenanceTargetKey({ type: preset.maintenanceType })),
          ).map((preset) => ({
            id: newId(),
            createdAt: now,
            updatedAt: now,
            vehicleId,
            maintenanceType: preset.maintenanceType,
            isEnabled: true,
            ...stripAbsent({ intervalKm: preset.intervalKm, intervalMonths: preset.intervalMonths }),
          }))

          if (created.length > 0) await database.reminderRules.bulkAdd(created)
          // 印はルールを作らなかった場合も必ず付ける(次回以降シードを試みない)
          await database.settings.put({
            key: KEY_REMINDER_SEEDED_VEHICLE_IDS,
            value: [...seeded, vehicleId],
          })
          return created
        },
      )
    },

    /**
     * まだシードしていない**全車両**(アーカイブ済みを含む)に既定ルールをセットする。
     * アプリ起動時に1回呼ぶ想定 —
     * **すでに登録済みの既存車両にも遡って一度だけシードする**ための入口。
     *
     * @returns 車両IDごとに作られたルール数(1件も作らなかった車両は含まない)
     */
    async ensureDefaultRulesForAllVehicles(): Promise<Map<string, number>> {
      const vehicles = await database.vehicles.toArray()
      const result = new Map<string, number>()
      for (const vehicle of vehicles) {
        const created = await repository.ensureDefaultRules(vehicle.id)
        if (created.length > 0) result.set(vehicle.id, created.length)
      }
      return result
    },

    /**
     * 車両タイプごとの**既定メンテ項目**(§6.2b / F-12b)を**一度だけ**作る。
     *
     * バイクには「フロントタイヤ」「ドライブベルト」のように**必ず替える部品**があり、
     * S-10a の候補チップのままでは手で追加するまでどこにも現れない。そこで
     * `logic/reminderPresets.ts` の `DEFAULT_ITEM_NAMES` に挙げた項目を
     * **メンテ項目(§5.3b)+ ルール(§5.4)の組**として作り、追加操作なしで
     * リマインダー設定(S-10)にも S-05 の種別チップにも並ぶ状態にする。
     *
     * 守っている約束(既定ルールのシードと同じ):
     * - **印で判定する**(`AppSettings.itemSeededVehicleIds`)。項目・ルールの有無では
     *   判定しない — **ユーザーが削除した既定項目が起動のたびに復活する**ため
     * - **同名の項目がすでにあるものは作らない**(ユーザーが手で追加済みのケース。
     *   項目名は車両内で一意)。アーカイブ済みの項目も同名として扱う。
     *   その場合**ルールも作らない** — 既存の項目にルールを足すのは、ユーザーが
     *   消したリマインダーを復活させるのと同じになるため
     * - 間隔は候補チップと同じ推奨値(`defaultItemPresetsFor()`)。ユーザーは
     *   S-10a で変更・オフ・削除でき、削除したものは復活しない
     *
     * **既定項目が無い車両タイプ(車)には印を付けない**: 作る物が無いので印の意味が
     * なく、付けてしまうと**後からバイクに変えたときに何も入らない**。車のまま
     * 何度呼んでも 0件を返すだけ(書き込みもしない)。
     *
     * @returns 新しく作られた項目とそのルール(シード済み・全部同名ありなら空配列)
     */
    async ensureDefaultItems(vehicleId: string): Promise<DefaultItemSeedResult> {
      const empty: DefaultItemSeedResult = { items: [], itemRules: [] }
      const now = nowIso()
      return database.transaction(
        'rw',
        database.maintenanceItems,
        database.reminderRules,
        database.settings,
        database.vehicles,
        async () => {
          const vehicle = await database.vehicles.get(vehicleId)
          if (!vehicle) throw new Error(`車両が見つかりません: ${vehicleId}`)

          const presets = defaultItemPresetsFor(vehicle.vehicleType)
          // 既定項目を持たない車両タイプ(車)は印を付けずに抜ける(上のコメント参照)
          if (presets.length === 0) return empty

          const entry = await database.settings.get(KEY_ITEM_SEEDED_VEHICLE_IDS)
          const seeded = readVehicleIdList(entry?.value)
          if (seeded.includes(vehicleId)) return empty

          const existing = await database.maintenanceItems
            .where('vehicleId')
            .equals(vehicleId)
            .toArray()
          // 同名の項目(アーカイブ済みを含む)がある候補は作らない
          const taken = new Set(existing.map((item) => item.name))
          // 既存の項目の後ろに並べる(maintenanceItemRepository.nextSortOrder と同じ計算)
          const baseOrder = existing.reduce((max, item) => Math.max(max, item.sortOrder + 1), 0)

          const result: DefaultItemSeedResult = { items: [], itemRules: [] }
          for (const preset of presets.filter((p) => !taken.has(p.name))) {
            const item: MaintenanceItem = {
              id: newId(),
              createdAt: now,
              updatedAt: now,
              vehicleId,
              name: preset.name,
              sortOrder: baseOrder + result.items.length,
              isArchived: false,
            }
            result.items.push(item)
            result.itemRules.push({
              id: newId(),
              createdAt: now,
              updatedAt: now,
              vehicleId,
              // ユーザー追加項目のルールは 'other' + customItemId(§5.4)
              maintenanceType: 'other',
              customItemId: item.id,
              isEnabled: true,
              ...stripAbsent({
                intervalKm: preset.intervalKm,
                intervalMonths: preset.intervalMonths,
              }),
            })
          }

          if (result.items.length > 0) {
            await database.maintenanceItems.bulkAdd(result.items)
            await database.reminderRules.bulkAdd(result.itemRules)
          }
          // 印は項目を作らなかった場合も必ず付ける(次回以降シードを試みない)
          await database.settings.put({
            key: KEY_ITEM_SEEDED_VEHICLE_IDS,
            value: [...seeded, vehicleId],
          })
          return result
        },
      )
    },

    /**
     * 車両の既定値を**まとめて**セットする(**UI からはこれを呼ぶ**):
     * 既定の種別ルール(§6.2)+ 車両タイプごとの既定項目(§6.2b)。
     *
     * 2つのシードは**別々の印**で管理する(世代が違う。`AppSettings` の
     * `reminderSeededVehicleIds` / `itemSeededVehicleIds` 参照)。そのため
     * 「既定ルールはシード済みだが既定項目は未シード」という既存の車両にも、
     * 既定項目だけが後から入る。
     */
    async ensureDefaults(vehicleId: string): Promise<DefaultSeedResult> {
      const rules = await repository.ensureDefaultRules(vehicleId)
      const items = await repository.ensureDefaultItems(vehicleId)
      return { rules, ...items }
    },

    /**
     * まだシードしていない**全車両**(アーカイブ済みを含む)に既定ルールと既定項目を
     * セットする。**アプリ起動時に1回呼ぶ**想定 —
     * すでに登録済みの車両にも**遡って一度だけ**シードするための入口。
     *
     * @returns 車両IDごとに作られた件数(1件も作らなかった車両は含まない)
     */
    async ensureDefaultsForAllVehicles(): Promise<Map<string, { rules: number; items: number }>> {
      const vehicles = await database.vehicles.toArray()
      const result = new Map<string, { rules: number; items: number }>()
      for (const vehicle of vehicles) {
        const created = await repository.ensureDefaults(vehicle.id)
        if (created.rules.length > 0 || created.items.length > 0) {
          result.set(vehicle.id, { rules: created.rules.length, items: created.items.length })
        }
      }
      return result
    },

    // -----------------------------------------------------------------------
    // 判定(§6.2)
    // -----------------------------------------------------------------------

    /**
     * 車両のリマインダーを判定する(S-01 の警告・S-10 の一覧表示)。
     *
     * 現在ODOは §6.2 の推定(最新の給油記録のODO → 車両の initialOdo → 不明)。
     * 車検(shaken)は記録が無い場合に車両の `inspectionExpiry`(車検満了日)を
     * 期限の代用にする(設計書 S-01 の例外)。
     * 無効なルールは結果に含まれない。並びは緊急度順。
     *
     * **その車両タイプに当てはまらない既定種別のルールは判定しない**
     * (バイクのタイヤ交換・ワイパー交換。`listVisibleByVehicle()` と同じ絞り込みで、
     * その種別の記録があるものは判定する)。
     *
     * @param options.today 基準日 'YYYY-MM-DD'(省略時は端末ローカルの今日)
     */
    async evaluateForVehicle(
      vehicleId: string,
      options: { today?: string } = {},
    ): Promise<VehicleReminderStatus> {
      const today = options.today ?? localToday()
      const [rules, records, latestFuel, vehicle] = await Promise.all([
        repository.listByVehicle(vehicleId),
        maintenance.listByVehicle(vehicleId),
        fuelRecords.latestByVehicle(vehicleId),
        database.vehicles.get(vehicleId),
      ])
      const currentOdo = estimateCurrentOdo({
        latestFuelOdo: latestFuel?.odo ?? null,
        initialOdo: vehicle?.initialOdo ?? null,
      })
      const judgements = evaluateReminders(
        // その車両タイプに当てはまらない既定種別は**判定もしない**
        // (記録があるものは残す = 逃げ道。`listVisibleByVehicle()` と同じ絞り込み)
        vehicle ? visibleReminderRules(rules, vehicle.vehicleType, records) : rules,
        records,
        {
          vehicleId,
          currentOdo,
          today,
          inspectionExpiry: vehicle?.inspectionExpiry ?? null,
        },
      )
      return { vehicleId, today, currentOdo, judgements, summary: summarizeReminders(judgements) }
    },
  }
  return repository
}

export type ReminderRepository = ReturnType<typeof createReminderRepository>

/** アプリ本体で使うシングルトン */
export const reminderRepository = createReminderRepository(db)
