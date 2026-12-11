/**
 * リマインダー(F-12)のデータ層テスト — fake-indexeddb 上で Dexie を実行
 * - メンテ項目マスタ(§5.3b)の CRUD・改名時の表示名同期
 * - メンテ記録の項目指定(customItemId)
 * - リマインダールールの CRUD・既定ルールのシード(§6.2)・判定
 */
import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { AppDatabase } from '../database'
import { createVehicleRepository } from './vehicleRepository'
import { createFuelRecordRepository } from './fuelRecordRepository'
import { createMaintenanceRepository } from './maintenanceRepository'
import { createMaintenanceItemRepository } from './maintenanceItemRepository'
import { createReminderRepository } from './reminderRepository'
import { createSettingsRepository } from './settingsRepository'
import { DEFAULT_ITEM_NAMES, itemPresetsFor } from '../../logic/reminderPresets'

/** テストごとに独立したDBとリポジトリ一式を作る */
function setup() {
  const database = new AppDatabase(`test-db-${crypto.randomUUID()}`)
  return {
    database,
    vehicles: createVehicleRepository(database),
    fuelRecords: createFuelRecordRepository(database),
    maintenance: createMaintenanceRepository(database),
    maintenanceItems: createMaintenanceItemRepository(database),
    reminders: createReminderRepository(database),
    settings: createSettingsRepository(database),
  }
}

// ---------------------------------------------------------------------------
// メンテ項目マスタ(§5.3b)
// ---------------------------------------------------------------------------

describe('maintenanceItemRepository', () => {
  it('項目を追加できる(名前の前後の空白は除去・末尾に並ぶ)', async () => {
    const { vehicles, maintenanceItems } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    const belt = await maintenanceItems.create({ vehicleId: v.id, name: '  ベルト交換  ' })
    const pad = await maintenanceItems.create({ vehicleId: v.id, name: 'ブレーキパッド' })

    expect(belt.name).toBe('ベルト交換')
    expect(belt.isArchived).toBe(false)
    expect(belt.sortOrder).toBe(0)
    expect(pad.sortOrder).toBe(1)
    expect((await maintenanceItems.listByVehicle(v.id)).map((i) => i.name)).toEqual([
      'ベルト交換',
      'ブレーキパッド',
    ])
  })

  it('空の項目名・同一車両内の重複名は拒否する', async () => {
    const { vehicles, maintenanceItems } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    await maintenanceItems.create({ vehicleId: v.id, name: 'ベルト交換' })

    await expect(maintenanceItems.create({ vehicleId: v.id, name: '   ' })).rejects.toThrow(
      '項目名は空にできません',
    )
    await expect(maintenanceItems.create({ vehicleId: v.id, name: 'ベルト交換' })).rejects.toThrow(
      'すでにあります',
    )
    // 別の車両なら同じ名前を使える
    const other = await vehicles.create({ name: 'CB400' })
    await expect(
      maintenanceItems.create({ vehicleId: other.id, name: 'ベルト交換' }),
    ).resolves.toBeTruthy()
  })

  it('車両ごとに項目が分かれる(他車両の項目は一覧に出ない)', async () => {
    const { vehicles, maintenanceItems } = setup()
    const car = await vehicles.create({ name: 'ノート' })
    const bike = await vehicles.create({ name: 'CB400' })
    await maintenanceItems.create({ vehicleId: car.id, name: 'ベルト交換' })
    await maintenanceItems.create({ vehicleId: bike.id, name: 'チェーン調整' })

    expect((await maintenanceItems.listByVehicle(car.id)).map((i) => i.name)).toEqual(['ベルト交換'])
    expect((await maintenanceItems.listByVehicle(bike.id)).map((i) => i.name)).toEqual([
      'チェーン調整',
    ])
    expect(await maintenanceItems.listAll()).toHaveLength(2)
  })

  it('アーカイブすると一覧から外れる(includeArchived で取得できる)', async () => {
    const { vehicles, maintenanceItems } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    const item = await maintenanceItems.create({ vehicleId: v.id, name: 'ベルト交換' })

    await maintenanceItems.archive(item.id)
    expect(await maintenanceItems.listByVehicle(v.id)).toEqual([])
    expect(await maintenanceItems.listByVehicle(v.id, { includeArchived: true })).toHaveLength(1)

    await maintenanceItems.unarchive(item.id)
    expect(await maintenanceItems.listByVehicle(v.id)).toHaveLength(1)
  })

  it('項目名を変えると記録の表示名(typeLabel)も追従し、突き合わせキーは変わらない', async () => {
    const { vehicles, maintenance, maintenanceItems } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    const item = await maintenanceItems.create({ vehicleId: v.id, name: 'ベルト交換' })
    const rec = await maintenance.create({
      vehicleId: v.id,
      type: 'other',
      customItemId: item.id,
      date: '2026-01-01',
      odo: 50000,
    })
    expect(rec.typeLabel).toBe('ベルト交換')

    await maintenanceItems.update(item.id, { name: 'タイミングベルト交換' })
    const updated = await maintenance.getById(rec.id)
    expect(updated?.typeLabel).toBe('タイミングベルト交換')
    expect(updated?.customItemId).toBe(item.id) // キーは不変
    expect(updated?.updatedAt).toBe(rec.updatedAt) // 表示名の写しだけの更新
  })

  it('項目名の変更は他の項目・他車両の記録に影響しない', async () => {
    const { vehicles, maintenance, maintenanceItems } = setup()
    const car = await vehicles.create({ name: 'ノート' })
    const bike = await vehicles.create({ name: 'CB400' })
    const belt = await maintenanceItems.create({ vehicleId: car.id, name: 'ベルト交換' })
    const pad = await maintenanceItems.create({ vehicleId: car.id, name: 'ブレーキパッド' })
    const chain = await maintenanceItems.create({ vehicleId: bike.id, name: 'チェーン調整' })
    const padRec = await maintenance.create({
      vehicleId: car.id,
      type: 'other',
      customItemId: pad.id,
      date: '2026-01-01',
      odo: 50000,
    })
    const chainRec = await maintenance.create({
      vehicleId: bike.id,
      type: 'other',
      customItemId: chain.id,
      date: '2026-01-01',
      odo: 18000,
    })

    await maintenanceItems.update(belt.id, { name: 'Vベルト交換' })
    expect((await maintenance.getById(padRec.id))?.typeLabel).toBe('ブレーキパッド')
    expect((await maintenance.getById(chainRec.id))?.typeLabel).toBe('チェーン調整')
  })

  it('記録がある項目は削除できない(アーカイブを案内する)', async () => {
    const { vehicles, maintenance, maintenanceItems } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    const item = await maintenanceItems.create({ vehicleId: v.id, name: 'ベルト交換' })
    await maintenance.create({
      vehicleId: v.id,
      type: 'other',
      customItemId: item.id,
      date: '2026-01-01',
      odo: 50000,
    })

    expect(await maintenanceItems.countRecords(item.id)).toBe(1)
    await expect(maintenanceItems.remove(item.id)).rejects.toThrow('アーカイブ')
    expect(await maintenanceItems.getById(item.id)).toBeTruthy()
  })

  it('discard: 記録が無い項目は完全に削除される(S-10a の「この項目を削除する」)', async () => {
    const { vehicles, maintenanceItems, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    const item = await maintenanceItems.create({ vehicleId: v.id, name: 'ベルト交換' })
    await reminders.create({
      vehicleId: v.id,
      maintenanceType: 'other',
      customItemId: item.id,
      intervalKm: 50000,
    })

    expect(await maintenanceItems.discard(item.id)).toEqual({
      deleted: true,
      archived: false,
      recordCount: 0,
    })
    expect(await maintenanceItems.getById(item.id)).toBeUndefined()
    expect(await reminders.listByVehicle(v.id)).toEqual([])
  })

  it('discard: 記録がある項目はアーカイブされ、リマインダーだけ消える(履歴は残る)', async () => {
    const { vehicles, maintenance, maintenanceItems, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    const item = await maintenanceItems.create({ vehicleId: v.id, name: 'ベルト交換' })
    await reminders.create({
      vehicleId: v.id,
      maintenanceType: 'other',
      customItemId: item.id,
      intervalKm: 50000,
    })
    const rec = await maintenance.create({
      vehicleId: v.id,
      type: 'other',
      customItemId: item.id,
      date: '2026-01-01',
      odo: 50000,
    })

    expect(await maintenanceItems.discard(item.id)).toEqual({
      deleted: false,
      archived: true,
      recordCount: 1,
    })
    expect(await reminders.listByVehicle(v.id)).toEqual([]) // もう知らせない
    expect((await maintenanceItems.getById(item.id))?.isArchived).toBe(true)
    // 履歴は残り、表示名も引ける
    const kept = await maintenance.getById(rec.id)
    expect(kept?.customItemId).toBe(item.id)
    expect(kept?.typeLabel).toBe('ベルト交換')
  })

  it('記録が無い項目は削除でき、その項目のリマインダーも一緒に消える', async () => {
    const { vehicles, maintenanceItems, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    const item = await maintenanceItems.create({ vehicleId: v.id, name: 'ベルト交換' })
    await reminders.create({
      vehicleId: v.id,
      maintenanceType: 'other',
      customItemId: item.id,
      intervalKm: 50000,
    })

    await maintenanceItems.remove(item.id)
    expect(await maintenanceItems.getById(item.id)).toBeUndefined()
    expect(await reminders.listByVehicle(v.id)).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// メンテ記録の項目指定(customItemId)
// ---------------------------------------------------------------------------

describe('maintenanceRepository(ユーザー追加項目)', () => {
  it('項目IDを指定して記録でき、表示名は項目名から自動で埋まる', async () => {
    const { vehicles, maintenance, maintenanceItems } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    const item = await maintenanceItems.create({ vehicleId: v.id, name: 'ベルト交換' })

    const rec = await maintenance.create({
      vehicleId: v.id,
      type: 'other',
      customItemId: item.id,
      // 渡した typeLabel は無視され、項目名が入る(マスタが正)
      typeLabel: '手入力のラベル',
      date: '2026-01-01',
      odo: 50000,
      cost: 12000,
    })
    expect(rec.customItemId).toBe(item.id)
    expect(rec.typeLabel).toBe('ベルト交換')
    expect(await maintenance.getById(rec.id)).toEqual(rec)
  })

  it('項目IDは「その他」以外に指定できない / 存在しない項目・他車両の項目は拒否', async () => {
    const { vehicles, maintenance, maintenanceItems } = setup()
    const car = await vehicles.create({ name: 'ノート' })
    const bike = await vehicles.create({ name: 'CB400' })
    const item = await maintenanceItems.create({ vehicleId: bike.id, name: 'チェーン調整' })

    await expect(
      maintenance.create({
        vehicleId: car.id,
        type: 'oil_change',
        customItemId: item.id,
        date: '2026-01-01',
        odo: 1,
      }),
    ).rejects.toThrow('その他')
    await expect(
      maintenance.create({
        vehicleId: car.id,
        type: 'other',
        customItemId: 'missing',
        date: '2026-01-01',
        odo: 1,
      }),
    ).rejects.toThrow('メンテ項目が見つかりません')
    await expect(
      maintenance.create({
        vehicleId: car.id,
        type: 'other',
        customItemId: item.id,
        date: '2026-01-01',
        odo: 1,
      }),
    ).rejects.toThrow('他の車両')
  })

  it('項目ID無しの「その他」(旧データ相当)は従来どおり自由記述で記録できる', async () => {
    const { vehicles, maintenance } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    const rec = await maintenance.create({
      vehicleId: v.id,
      type: 'other',
      typeLabel: 'エアコンフィルタ',
      date: '2026-01-01',
      odo: 50000,
    })
    expect(rec.customItemId).toBeUndefined()
    expect(rec.typeLabel).toBe('エアコンフィルタ')
  })

  it('種別を既定種別に変えると項目IDと表示名が自動で消える', async () => {
    const { vehicles, maintenance, maintenanceItems } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    const item = await maintenanceItems.create({ vehicleId: v.id, name: 'ベルト交換' })
    const rec = await maintenance.create({
      vehicleId: v.id,
      type: 'other',
      customItemId: item.id,
      date: '2026-01-01',
      odo: 50000,
    })

    const updated = await maintenance.update(rec.id, { type: 'oil_change' })
    expect(updated.type).toBe('oil_change')
    expect(updated.customItemId).toBeUndefined()
    expect(updated.typeLabel).toBeUndefined()
  })

  it('項目を付け替えると表示名も付け替わる / null で自由記述に戻せる', async () => {
    const { vehicles, maintenance, maintenanceItems } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    const belt = await maintenanceItems.create({ vehicleId: v.id, name: 'ベルト交換' })
    const pad = await maintenanceItems.create({ vehicleId: v.id, name: 'ブレーキパッド' })
    const rec = await maintenance.create({
      vehicleId: v.id,
      type: 'other',
      customItemId: belt.id,
      date: '2026-01-01',
      odo: 50000,
    })

    const updated = await maintenance.update(rec.id, { customItemId: pad.id })
    expect(updated.customItemId).toBe(pad.id)
    expect(updated.typeLabel).toBe('ブレーキパッド')

    const cleared = await maintenance.update(rec.id, {
      customItemId: null,
      typeLabel: 'その他作業',
    })
    expect(cleared.customItemId).toBeUndefined()
    expect(cleared.typeLabel).toBe('その他作業')
  })

  it('対象を変えない編集では項目IDと表示名が保たれる', async () => {
    const { vehicles, maintenance, maintenanceItems } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    const item = await maintenanceItems.create({ vehicleId: v.id, name: 'ベルト交換' })
    const rec = await maintenance.create({
      vehicleId: v.id,
      type: 'other',
      customItemId: item.id,
      date: '2026-01-01',
      odo: 50000,
    })

    const updated = await maintenance.update(rec.id, { cost: 20000, memo: '純正品' })
    expect(updated.customItemId).toBe(item.id)
    expect(updated.typeLabel).toBe('ベルト交換')
    expect(updated.cost).toBe(20000)
  })

  it('latestByTarget は項目ごとに最新の記録を返す(「その他」で混ざらない)', async () => {
    const { vehicles, maintenance, maintenanceItems } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    const belt = await maintenanceItems.create({ vehicleId: v.id, name: 'ベルト交換' })
    const pad = await maintenanceItems.create({ vehicleId: v.id, name: 'ブレーキパッド' })
    await maintenance.create({
      vehicleId: v.id,
      type: 'other',
      customItemId: belt.id,
      date: '2024-01-01',
      odo: 40000,
    })
    await maintenance.create({
      vehicleId: v.id,
      type: 'other',
      customItemId: pad.id,
      date: '2026-01-01',
      odo: 80000,
    })
    await maintenance.create({
      vehicleId: v.id,
      type: 'other',
      typeLabel: '分類なし',
      date: '2026-06-01',
      odo: 85000,
    })

    expect(
      (await maintenance.latestByTarget(v.id, { type: 'other', customItemId: belt.id }))?.odo,
    ).toBe(40000)
    expect(
      (await maintenance.latestByTarget(v.id, { type: 'other', customItemId: pad.id }))?.odo,
    ).toBe(80000)
    // 項目ID無しの「その他」(分類なし)だけを拾う
    expect((await maintenance.latestByTarget(v.id, { type: 'other' }))?.odo).toBe(85000)
    // 種別フィルタだけだと最新の「その他」が返る(項目が混ざる)
    expect((await maintenance.latestByType(v.id, 'other'))?.odo).toBe(85000)
  })
})

// ---------------------------------------------------------------------------
// リマインダールールの CRUD
// ---------------------------------------------------------------------------

describe('reminderRepository(CRUD)', () => {
  it('ルールを追加できる(既定で有効)', async () => {
    const { vehicles, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    const rule = await reminders.create({
      vehicleId: v.id,
      maintenanceType: 'oil_change',
      intervalKm: 5000,
      intervalMonths: 6,
    })
    expect(rule.isEnabled).toBe(true)
    expect(rule.intervalKm).toBe(5000)
    expect(rule.customItemId).toBeUndefined()
    expect(await reminders.getById(rule.id)).toEqual(rule)
  })

  it('距離・期間の両方が未設定なら拒否する', async () => {
    const { vehicles, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    await expect(reminders.create({ vehicleId: v.id, maintenanceType: 'oil_change' })).rejects.toThrow(
      'どちらか一方は必須',
    )
  })

  it('不正な間隔(0以下・小数の月数)を拒否する', async () => {
    const { vehicles, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    await expect(
      reminders.create({ vehicleId: v.id, maintenanceType: 'oil_change', intervalKm: 0 }),
    ).rejects.toThrow('intervalKm')
    await expect(
      reminders.create({ vehicleId: v.id, maintenanceType: 'oil_change', intervalMonths: 1.5 }),
    ).rejects.toThrow('整数')
  })

  it('「その他」は項目IDが必須・既定種別には項目IDを指定できない', async () => {
    const { vehicles, maintenanceItems, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    const item = await maintenanceItems.create({ vehicleId: v.id, name: 'ベルト交換' })

    await expect(
      reminders.create({ vehicleId: v.id, maintenanceType: 'other', intervalKm: 50000 }),
    ).rejects.toThrow('項目')
    await expect(
      reminders.create({
        vehicleId: v.id,
        maintenanceType: 'oil_change',
        customItemId: item.id,
        intervalKm: 5000,
      }),
    ).rejects.toThrow('既定の種別')
  })

  it('他車両の項目・存在しない項目は対象にできない', async () => {
    const { vehicles, maintenanceItems, reminders } = setup()
    const car = await vehicles.create({ name: 'ノート' })
    const bike = await vehicles.create({ name: 'CB400' })
    const item = await maintenanceItems.create({ vehicleId: bike.id, name: 'チェーン調整' })

    await expect(
      reminders.create({
        vehicleId: car.id,
        maintenanceType: 'other',
        customItemId: item.id,
        intervalKm: 1000,
      }),
    ).rejects.toThrow('他の車両')
    await expect(
      reminders.create({
        vehicleId: car.id,
        maintenanceType: 'other',
        customItemId: 'missing',
        intervalKm: 1000,
      }),
    ).rejects.toThrow('見つかりません')
  })

  it('同じ対象のルールは2件作れない(車両 × 項目で1件)', async () => {
    const { vehicles, maintenanceItems, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    const item = await maintenanceItems.create({ vehicleId: v.id, name: 'ベルト交換' })
    await reminders.create({ vehicleId: v.id, maintenanceType: 'oil_change', intervalKm: 5000 })
    await reminders.create({
      vehicleId: v.id,
      maintenanceType: 'other',
      customItemId: item.id,
      intervalKm: 50000,
    })

    await expect(
      reminders.create({ vehicleId: v.id, maintenanceType: 'oil_change', intervalMonths: 6 }),
    ).rejects.toThrow('すでにあります')
    await expect(
      reminders.create({
        vehicleId: v.id,
        maintenanceType: 'other',
        customItemId: item.id,
        intervalKm: 40000,
      }),
    ).rejects.toThrow('すでにあります')
    // 別の車両なら同じ種別で作れる
    const other = await vehicles.create({ name: 'CB400' })
    await expect(
      reminders.create({ vehicleId: other.id, maintenanceType: 'oil_change', intervalKm: 3000 }),
    ).resolves.toBeTruthy()
  })

  it('間隔の変更・null でのクリアができる(最後の1つは消せない)', async () => {
    const { vehicles, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    const rule = await reminders.create({
      vehicleId: v.id,
      maintenanceType: 'oil_change',
      intervalKm: 5000,
      intervalMonths: 6,
    })

    const kmOnly = await reminders.update(rule.id, { intervalMonths: null })
    expect(kmOnly.intervalKm).toBe(5000)
    expect(kmOnly.intervalMonths).toBeUndefined()

    expect((await reminders.update(rule.id, { intervalKm: 3000 })).intervalKm).toBe(3000)
    await expect(reminders.update(rule.id, { intervalKm: null })).rejects.toThrow(
      'どちらか一方は必須',
    )
  })

  it('対象を既定種別へ変えると項目IDが自動で消える', async () => {
    const { vehicles, maintenanceItems, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    const item = await maintenanceItems.create({ vehicleId: v.id, name: 'ベルト交換' })
    const rule = await reminders.create({
      vehicleId: v.id,
      maintenanceType: 'other',
      customItemId: item.id,
      intervalKm: 50000,
    })

    const updated = await reminders.update(rule.id, { maintenanceType: 'tire_change' })
    expect(updated.maintenanceType).toBe('tire_change')
    expect(updated.customItemId).toBeUndefined()
  })

  it('有効 / 無効を切り替えても一覧には残る(S-10)', async () => {
    const { vehicles, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    const rule = await reminders.create({
      vehicleId: v.id,
      maintenanceType: 'oil_change',
      intervalKm: 5000,
    })

    expect((await reminders.setEnabled(rule.id, false)).isEnabled).toBe(false)
    expect(await reminders.listByVehicle(v.id)).toHaveLength(1)
    expect((await reminders.setEnabled(rule.id, true)).isEnabled).toBe(true)
  })

  it('一覧は既定種別の定義順 → ユーザー追加項目の順に並ぶ', async () => {
    const { vehicles, maintenanceItems, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    const item = await maintenanceItems.create({ vehicleId: v.id, name: 'ベルト交換' })
    await reminders.create({
      vehicleId: v.id,
      maintenanceType: 'other',
      customItemId: item.id,
      intervalKm: 50000,
    })
    await reminders.create({ vehicleId: v.id, maintenanceType: 'shaken', intervalMonths: 24 })
    await reminders.create({ vehicleId: v.id, maintenanceType: 'oil_change', intervalKm: 5000 })

    expect((await reminders.listByVehicle(v.id)).map((r) => r.maintenanceType)).toEqual([
      'oil_change',
      'shaken',
      'other',
    ])
  })

  it('車両ごとにルールが分かれる / 削除できる', async () => {
    const { vehicles, reminders } = setup()
    const car = await vehicles.create({ name: 'ノート' })
    const bike = await vehicles.create({ name: 'CB400' })
    const carRule = await reminders.create({
      vehicleId: car.id,
      maintenanceType: 'oil_change',
      intervalKm: 5000,
    })
    await reminders.create({ vehicleId: bike.id, maintenanceType: 'oil_change', intervalKm: 3000 })

    expect(await reminders.listByVehicle(car.id)).toHaveLength(1)
    expect(await reminders.listAll()).toHaveLength(2)

    await reminders.remove(carRule.id)
    expect(await reminders.listByVehicle(car.id)).toEqual([])
    expect(await reminders.listByVehicle(bike.id)).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// 既定ルールのシード(§6.2)
// ---------------------------------------------------------------------------

describe('reminderRepository(既定ルールのシード)', () => {
  it('車両に既定ルール7件をセットする(§6.2 の既定値表)', async () => {
    const { vehicles, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート' })

    const created = await reminders.ensureDefaultRules(v.id)
    expect(created).toHaveLength(7)
    const rules = await reminders.listByVehicle(v.id)
    expect(rules.map((r) => r.maintenanceType)).toEqual([
      'oil_change',
      'oil_filter',
      'tire_rotation',
      'shaken',
      'legal_inspection',
      'battery',
      'wiper',
    ])
    const oil = rules.find((r) => r.maintenanceType === 'oil_change')!
    expect(oil.intervalKm).toBe(5000)
    expect(oil.intervalMonths).toBe(6)
    expect(oil.isEnabled).toBe(true)
    const rotation = rules.find((r) => r.maintenanceType === 'tire_rotation')!
    expect(rotation.intervalKm).toBe(5000)
    expect(rotation.intervalMonths).toBeUndefined() // 期間間隔なし
    const shaken = rules.find((r) => r.maintenanceType === 'shaken')!
    expect(shaken.intervalKm).toBeUndefined()
    expect(shaken.intervalMonths).toBe(24)
  })

  it('2回呼んでも二重にシードしない', async () => {
    const { vehicles, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート' })

    await reminders.ensureDefaultRules(v.id)
    expect(await reminders.ensureDefaultRules(v.id)).toEqual([])
    expect(await reminders.listByVehicle(v.id)).toHaveLength(7)
  })

  it('ユーザーが削除したルールはシードで復活しない', async () => {
    const { vehicles, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    await reminders.ensureDefaultRules(v.id)

    for (const rule of await reminders.listByVehicle(v.id)) await reminders.remove(rule.id)
    expect(await reminders.ensureDefaultRules(v.id)).toEqual([])
    expect(await reminders.ensureDefaultRulesForAllVehicles()).toEqual(new Map())
    expect(await reminders.listByVehicle(v.id)).toEqual([])
  })

  it('ユーザーが変更した既定ルールを上書きしない', async () => {
    const { vehicles, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    await reminders.ensureDefaultRules(v.id)
    const oil = (await reminders.listByVehicle(v.id)).find((r) => r.maintenanceType === 'oil_change')!
    await reminders.update(oil.id, { intervalKm: 3000, isEnabled: false })

    await reminders.ensureDefaultRules(v.id)
    const after = (await reminders.listByVehicle(v.id)).find(
      (r) => r.maintenanceType === 'oil_change',
    )!
    expect(after.intervalKm).toBe(3000)
    expect(after.isEnabled).toBe(false)
  })

  it('手動で作ったルールと同じ対象はスキップしてシードする', async () => {
    const { vehicles, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    await reminders.create({ vehicleId: v.id, maintenanceType: 'oil_change', intervalKm: 3000 })

    expect(await reminders.ensureDefaultRules(v.id)).toHaveLength(6) // oil_change は除く
    expect(await reminders.listByVehicle(v.id)).toHaveLength(7)
  })

  it('登録済みの既存車両にも遡って一度だけシードされる(アーカイブ車両も含む)', async () => {
    const { vehicles, reminders } = setup()
    const car = await vehicles.create({ name: 'ノート' }) // F-12 実装前に登録済みの車両相当
    const bike = await vehicles.create({ name: 'CB400' })
    await vehicles.archive(bike.id)

    const first = await reminders.ensureDefaultRulesForAllVehicles()
    expect(first.get(car.id)).toBe(7)
    expect(first.get(bike.id)).toBe(7)

    // 2回目(次回起動相当)は何もしない
    expect(await reminders.ensureDefaultRulesForAllVehicles()).toEqual(new Map())
    expect(await reminders.listAll()).toHaveLength(14)
  })

  it('シード済みの印が設定に残る(バックアップに含まれる)', async () => {
    const { vehicles, reminders, settings } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    expect(await settings.getReminderSeededVehicleIds()).toEqual([])

    await reminders.ensureDefaultRules(v.id)
    expect(await settings.getReminderSeededVehicleIds()).toEqual([v.id])
    expect((await settings.getAppSettings()).reminderSeededVehicleIds).toEqual([v.id])
  })

  it('印を復元してあればシードが走らない(インポート後の復活防止)', async () => {
    const { vehicles, reminders, settings } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    // インポート(F-15)がバックアップの印を書き戻した状態
    await settings.setReminderSeededVehicleIds([v.id])

    expect(await reminders.ensureDefaultRules(v.id)).toEqual([])
    expect(await reminders.listByVehicle(v.id)).toEqual([])
  })

  it('存在しない車両にはシードしない', async () => {
    const { reminders } = setup()
    await expect(reminders.ensureDefaultRules('missing')).rejects.toThrow('車両が見つかりません')
  })
})

// ---------------------------------------------------------------------------
// 車両タイプごとの既定項目のシード(§6.2b / F-12b)
// ---------------------------------------------------------------------------

describe('reminderRepository(既定メンテ項目のシード)', () => {
  const bikeDefaults = DEFAULT_ITEM_NAMES.motorcycle

  it('バイクには既定項目が並び、ルールも付く(間隔は候補チップと同じ)', async () => {
    const { vehicles, reminders, maintenanceItems } = setup()
    const bike = await vehicles.create({ name: 'PCX', vehicleType: 'motorcycle' })

    const created = await reminders.ensureDefaultItems(bike.id)
    expect(created.items.map((i) => i.name)).toEqual([...bikeDefaults])
    // 項目1件につきルール1件(1:1・同じ並び)
    expect(created.itemRules).toHaveLength(created.items.length)
    created.itemRules.forEach((rule, i) => {
      expect(rule.maintenanceType).toBe('other')
      expect(rule.customItemId).toBe(created.items[i].id)
      expect(rule.isEnabled).toBe(true)
    })
    // 間隔は候補チップの値をそのまま使う(値の二重管理をしない)
    const presets = itemPresetsFor('motorcycle')
    for (const rule of created.itemRules) {
      const item = created.items.find((i) => i.id === rule.customItemId)!
      const preset = presets.find((p) => p.name === item.name)!
      expect(rule.intervalKm).toBe(preset.intervalKm)
      expect(rule.intervalMonths).toBe(preset.intervalMonths)
    }
    // 画面から見える状態になっている
    expect((await maintenanceItems.listByVehicle(bike.id)).map((i) => i.name)).toEqual([
      ...bikeDefaults,
    ])
  })

  it('車には既定項目を作らず、印も付けない(後でバイクに変えたら入る)', async () => {
    const { vehicles, reminders, settings, maintenanceItems } = setup()
    const car = await vehicles.create({ name: 'ノート' })

    expect((await reminders.ensureDefaultItems(car.id)).items).toEqual([])
    // 印を付けてしまうと車両タイプを変えたときに何も入らなくなる
    expect(await settings.getItemSeededVehicleIds()).toEqual([])

    await vehicles.update(car.id, { vehicleType: 'motorcycle' })
    expect((await reminders.ensureDefaultItems(car.id)).items).toHaveLength(bikeDefaults.length)
    expect(await maintenanceItems.listByVehicle(car.id)).toHaveLength(bikeDefaults.length)
  })

  it('2回呼んでも二重にシードしない', async () => {
    const { vehicles, reminders, maintenanceItems } = setup()
    const bike = await vehicles.create({ name: 'PCX', vehicleType: 'motorcycle' })

    await reminders.ensureDefaultItems(bike.id)
    expect((await reminders.ensureDefaultItems(bike.id)).items).toEqual([])
    expect(await maintenanceItems.listByVehicle(bike.id)).toHaveLength(bikeDefaults.length)
  })

  it('ユーザーが削除した既定項目はシードで復活しない', async () => {
    const { vehicles, reminders, maintenanceItems } = setup()
    const bike = await vehicles.create({ name: 'PCX', vehicleType: 'motorcycle' })
    const created = await reminders.ensureDefaultItems(bike.id)

    // 記録が無いので完全に消える(アーカイブではない)
    await maintenanceItems.discard(created.items[0].id)
    expect((await reminders.ensureDefaultItems(bike.id)).items).toEqual([])
    expect(await maintenanceItems.listByVehicle(bike.id)).toHaveLength(bikeDefaults.length - 1)
  })

  it('同名の項目をすでに持っていたら作らない(ルールも足さない)', async () => {
    const { vehicles, reminders, maintenanceItems } = setup()
    const bike = await vehicles.create({ name: 'PCX', vehicleType: 'motorcycle' })
    // ユーザーが手で追加済み(リマインダーは付けていない)
    await maintenanceItems.create({ vehicleId: bike.id, name: 'ドライブベルト' })

    const created = await reminders.ensureDefaultItems(bike.id)
    expect(created.items.map((i) => i.name)).not.toContain('ドライブベルト')
    expect(created.items).toHaveLength(bikeDefaults.length - 1)
    // 同名をスキップした項目にルールを足さない(消したリマインダーの復活と同じになる)
    const ruleNames = (await reminders.listByVehicle(bike.id))
      .filter((r) => r.customItemId)
      .map((r) => created.items.find((i) => i.id === r.customItemId)?.name)
    expect(ruleNames).not.toContain('ドライブベルト')
    // 項目名は車両内で一意のまま(二重に増えていない)
    const names = (await maintenanceItems.listByVehicle(bike.id)).map((i) => i.name)
    expect(names.filter((n) => n === 'ドライブベルト')).toHaveLength(1)
  })

  it('既定ルールだけシード済みの古い車両にも遡って既定項目が入る', async () => {
    const { vehicles, reminders, maintenanceItems } = setup()
    const bike = await vehicles.create({ name: 'PCX', vehicleType: 'motorcycle' })
    // F-12b 実装前の状態: 既定ルールはシード済み・既定項目は未シード
    await reminders.ensureDefaultRules(bike.id)
    expect(await maintenanceItems.listByVehicle(bike.id)).toEqual([])

    const seeded = await reminders.ensureDefaultsForAllVehicles()
    expect(seeded.get(bike.id)).toEqual({ rules: 0, items: bikeDefaults.length })
    expect(await maintenanceItems.listByVehicle(bike.id)).toHaveLength(bikeDefaults.length)

    // 次回起動相当では何もしない
    expect(await reminders.ensureDefaultsForAllVehicles()).toEqual(new Map())
  })

  it('印を復元してあればシードが走らない(インポート後の復活防止)', async () => {
    const { vehicles, reminders, settings, maintenanceItems } = setup()
    const bike = await vehicles.create({ name: 'PCX', vehicleType: 'motorcycle' })
    // インポート(F-15)がバックアップの印を書き戻した状態
    await settings.setItemSeededVehicleIds([bike.id])

    expect((await reminders.ensureDefaultItems(bike.id)).items).toEqual([])
    expect(await maintenanceItems.listByVehicle(bike.id)).toEqual([])
  })

  it('存在しない車両にはシードしない', async () => {
    const { reminders } = setup()
    await expect(reminders.ensureDefaultItems('missing')).rejects.toThrow('車両が見つかりません')
  })
})

// ---------------------------------------------------------------------------
// 判定(§6.2)
// ---------------------------------------------------------------------------

describe('reminderRepository(判定)', () => {
  it('最新の給油記録のODOを現在ODOとして判定する', async () => {
    const { vehicles, fuelRecords, maintenance, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート', initialOdo: 10000 })
    await maintenance.create({ vehicleId: v.id, type: 'oil_change', date: '2026-01-01', odo: 10000 })
    await reminders.create({ vehicleId: v.id, maintenanceType: 'oil_change', intervalKm: 5000 })
    await fuelRecords.create({ vehicleId: v.id, date: '2026-02-01', odo: 14800, fuelAmount: 30 })

    const status = await reminders.evaluateForVehicle(v.id, { today: '2026-02-01' })
    expect(status.currentOdo).toBe(14800)
    expect(status.judgements).toHaveLength(1)
    expect(status.judgements[0].status).toBe('soon')
    expect(status.judgements[0].remainingKm).toBe(200)
    expect(status.summary.alerts).toBe(1)
  })

  it('給油記録が無ければ車両の initialOdo を使う', async () => {
    const { vehicles, maintenance, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート', initialOdo: 14600 })
    await maintenance.create({ vehicleId: v.id, type: 'oil_change', date: '2026-01-01', odo: 10000 })
    await reminders.create({ vehicleId: v.id, maintenanceType: 'oil_change', intervalKm: 5000 })

    const status = await reminders.evaluateForVehicle(v.id, { today: '2026-02-01' })
    expect(status.currentOdo).toBe(14600)
    expect(status.judgements[0].remainingKm).toBe(400)
    expect(status.judgements[0].status).toBe('soon')
  })

  it('給油記録も initialOdo も無ければ距離判定は不可(unknown / no_odo)', async () => {
    const { vehicles, maintenance, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート' }) // initialOdo 未設定
    await maintenance.create({ vehicleId: v.id, type: 'oil_change', date: '2026-01-01', odo: 10000 })
    await reminders.create({ vehicleId: v.id, maintenanceType: 'oil_change', intervalKm: 5000 })

    const status = await reminders.evaluateForVehicle(v.id, { today: '2026-02-01' })
    expect(status.currentOdo).toBeNull()
    expect(status.judgements[0].status).toBe('unknown')
    expect(status.judgements[0].reason).toBe('no_odo')
    expect(status.judgements[0].nextDueOdo).toBe(15000) // 次回目安は表示できる
  })

  it('記録が無いルールは判定不可(unknown / no_record)', async () => {
    const { vehicles, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート', initialOdo: 10000 })
    await reminders.ensureDefaultRules(v.id)

    const status = await reminders.evaluateForVehicle(v.id, { today: '2026-02-01' })
    expect(status.judgements).toHaveLength(7)
    expect(status.judgements.every((j) => j.status === 'unknown' && j.reason === 'no_record')).toBe(
      true,
    )
    expect(status.summary).toEqual({ overdue: 0, soon: 0, ok: 0, unknown: 7, alerts: 0 })
  })

  it('車検は記録が無くても車両の車検満了日で判定する(S-01 の例外)', async () => {
    const { vehicles, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート', inspectionExpiry: '2026-02-10' })
    await reminders.ensureDefaultRules(v.id)

    const status = await reminders.evaluateForVehicle(v.id, { today: '2026-02-01' })
    const shaken = status.judgements.find((j) => j.targetKey === 'builtin:shaken')
    expect(shaken).toMatchObject({
      status: 'soon',
      basis: 'inspection_expiry',
      lastRecord: null,
      nextDueDate: '2026-02-10',
      remainingDays: 9,
    })
    // 車検以外の6項目は記録が無いので未記録のまま(警告は車検の1件だけ)
    expect(status.summary).toEqual({ overdue: 0, soon: 1, ok: 0, unknown: 6, alerts: 1 })
  })

  it('車検のメンテ記録があれば満了日より記録を優先する', async () => {
    const { vehicles, maintenance, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート', inspectionExpiry: '2026-02-10' })
    await reminders.create({ vehicleId: v.id, maintenanceType: 'shaken', intervalMonths: 24 })
    await maintenance.create({ vehicleId: v.id, type: 'shaken', date: '2025-08-01', odo: 40000 })

    const status = await reminders.evaluateForVehicle(v.id, { today: '2026-02-01' })
    expect(status.judgements[0]).toMatchObject({
      status: 'ok',
      basis: 'record',
      nextDueDate: '2027-08-01',
    })
  })

  it('車検満了日が未設定の車両では車検も未記録のまま', async () => {
    const { vehicles, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート' }) // inspectionExpiry 未設定
    await reminders.create({ vehicleId: v.id, maintenanceType: 'shaken', intervalMonths: 24 })

    const status = await reminders.evaluateForVehicle(v.id, { today: '2026-02-01' })
    expect(status.judgements[0]).toMatchObject({
      status: 'unknown',
      reason: 'no_record',
      basis: null,
    })
  })

  it('無効なルールは判定結果に含まれない', async () => {
    const { vehicles, maintenance, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート', initialOdo: 20000 })
    await maintenance.create({ vehicleId: v.id, type: 'oil_change', date: '2026-01-01', odo: 10000 })
    const rule = await reminders.create({
      vehicleId: v.id,
      maintenanceType: 'oil_change',
      intervalKm: 5000,
    })

    expect((await reminders.evaluateForVehicle(v.id)).judgements).toHaveLength(1)
    await reminders.setEnabled(rule.id, false)
    expect((await reminders.evaluateForVehicle(v.id)).judgements).toEqual([])
  })

  it('ユーザー追加項目のリマインダーが記録で満たされる', async () => {
    const { vehicles, maintenance, maintenanceItems, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート', initialOdo: 100000 })
    const belt = await maintenanceItems.create({ vehicleId: v.id, name: 'ベルト交換' })
    const pad = await maintenanceItems.create({ vehicleId: v.id, name: 'ブレーキパッド' })
    await reminders.create({
      vehicleId: v.id,
      maintenanceType: 'other',
      customItemId: belt.id,
      intervalKm: 50000,
    })
    await reminders.create({
      vehicleId: v.id,
      maintenanceType: 'other',
      customItemId: pad.id,
      intervalKm: 20000,
    })
    // ベルトは40,000kmで交換済み(次回90,000km → 現在100,000kmなので超過)
    await maintenance.create({
      vehicleId: v.id,
      type: 'other',
      customItemId: belt.id,
      date: '2024-01-01',
      odo: 40000,
    })

    const before = await reminders.evaluateForVehicle(v.id, { today: '2026-02-01' })
    expect(before.judgements.find((j) => j.target.customItemId === belt.id)?.status).toBe('overdue')
    expect(before.judgements.find((j) => j.target.customItemId === pad.id)?.reason).toBe('no_record')

    // ベルトを交換して記録 → リセットされる
    await maintenance.create({
      vehicleId: v.id,
      type: 'other',
      customItemId: belt.id,
      date: '2026-02-01',
      odo: 100000,
    })
    const after = await reminders.evaluateForVehicle(v.id, { today: '2026-02-01' })
    const beltAfter = after.judgements.find((j) => j.target.customItemId === belt.id)!
    expect(beltAfter.status).toBe('ok')
    expect(beltAfter.nextDueOdo).toBe(150000)
  })

  it('項目名を変えてもリマインダーの判定は保たれる(突き合わせはIDで行う)', async () => {
    const { vehicles, maintenance, maintenanceItems, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート', initialOdo: 100000 })
    const belt = await maintenanceItems.create({ vehicleId: v.id, name: 'ベルト交換' })
    await reminders.create({
      vehicleId: v.id,
      maintenanceType: 'other',
      customItemId: belt.id,
      intervalKm: 50000,
    })
    await maintenance.create({
      vehicleId: v.id,
      type: 'other',
      customItemId: belt.id,
      date: '2024-01-01',
      odo: 60000,
    })

    await maintenanceItems.update(belt.id, { name: 'タイミングベルト交換' })
    const status = await reminders.evaluateForVehicle(v.id, { today: '2026-02-01' })
    const judge = status.judgements[0]
    expect(judge.lastRecord?.odo).toBe(60000)
    expect(judge.nextDueOdo).toBe(110000)
    expect(judge.status).toBe('ok')
  })

  it('アーカイブした項目のリマインダーも判定される(非表示はUI側の判断)', async () => {
    const { vehicles, maintenance, maintenanceItems, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート', initialOdo: 100000 })
    const belt = await maintenanceItems.create({ vehicleId: v.id, name: 'ベルト交換' })
    await reminders.create({
      vehicleId: v.id,
      maintenanceType: 'other',
      customItemId: belt.id,
      intervalKm: 50000,
    })
    await maintenance.create({
      vehicleId: v.id,
      type: 'other',
      customItemId: belt.id,
      date: '2024-01-01',
      odo: 60000,
    })
    await maintenanceItems.archive(belt.id)

    const status = await reminders.evaluateForVehicle(v.id, { today: '2026-02-01' })
    expect(status.judgements).toHaveLength(1)
    expect(status.judgements[0].target.customItemId).toBe(belt.id)
  })

  it('車両ごとに独立して判定される(記録・給油が混ざらない)', async () => {
    const { vehicles, fuelRecords, maintenance, reminders } = setup()
    const car = await vehicles.create({ name: 'ノート' })
    const bike = await vehicles.create({ name: 'CB400' })
    for (const v of [car, bike]) {
      await reminders.create({ vehicleId: v.id, maintenanceType: 'oil_change', intervalKm: 5000 })
    }
    await maintenance.create({
      vehicleId: car.id,
      type: 'oil_change',
      date: '2026-01-01',
      odo: 10000,
    })
    await fuelRecords.create({ vehicleId: car.id, date: '2026-02-01', odo: 16000, fuelAmount: 30 })

    const carStatus = await reminders.evaluateForVehicle(car.id, { today: '2026-02-01' })
    const bikeStatus = await reminders.evaluateForVehicle(bike.id, { today: '2026-02-01' })
    expect(carStatus.currentOdo).toBe(16000)
    expect(carStatus.judgements[0].status).toBe('overdue')
    // バイク側は自車の記録が無いので判定不可(車の記録・給油を基点にしない)
    expect(bikeStatus.currentOdo).toBeNull()
    expect(bikeStatus.judgements[0].reason).toBe('no_record')
  })

  it('期間だけのルールは現在ODOが無くても判定できる', async () => {
    const { vehicles, maintenance, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    await maintenance.create({ vehicleId: v.id, type: 'shaken', date: '2024-04-01', odo: 30000 })
    await reminders.create({ vehicleId: v.id, maintenanceType: 'shaken', intervalMonths: 24 })

    const status = await reminders.evaluateForVehicle(v.id, { today: '2026-03-25' })
    expect(status.currentOdo).toBeNull()
    expect(status.judgements[0].nextDueDate).toBe('2026-04-01')
    expect(status.judgements[0].status).toBe('soon')
    expect(status.judgements[0].dueBy).toBe('date')
  })

  it('ルールが無い車両は空の結果を返す', async () => {
    const { vehicles, reminders } = setup()
    const v = await vehicles.create({ name: 'ノート' })
    const status = await reminders.evaluateForVehicle(v.id, { today: '2026-02-01' })
    expect(status.judgements).toEqual([])
    expect(status.summary.alerts).toBe(0)
    expect(status.today).toBe('2026-02-01')
  })
})

// ---------------------------------------------------------------------------
// 車両タイプごとの出し分け(バイクのタイヤ交換・ワイパー交換)
// ---------------------------------------------------------------------------

describe('reminderRepository(車両タイプごとの出し分け)', () => {
  /** バイク1台 + タイヤ交換/ワイパー交換のルールを手で作った状態 */
  async function setupBike() {
    const s = setup()
    const bike = await s.vehicles.create({ name: 'テストバイク', vehicleType: 'motorcycle' })
    await s.reminders.create({
      vehicleId: bike.id,
      maintenanceType: 'tire_change',
      intervalKm: 15000,
    })
    await s.reminders.create({ vehicleId: bike.id, maintenanceType: 'wiper', intervalMonths: 12 })
    await s.reminders.create({
      vehicleId: bike.id,
      maintenanceType: 'oil_change',
      intervalKm: 3000,
    })
    return { ...s, bike }
  }

  it('バイクの既定ルールは6件(ワイパー交換を作らない・ローテーションは作る)', async () => {
    const { vehicles, reminders } = setup()
    const bike = await vehicles.create({ name: 'テストバイク', vehicleType: 'motorcycle' })

    const created = await reminders.ensureDefaultRules(bike.id)
    expect(created).toHaveLength(6)
    expect(created.map((r) => r.maintenanceType)).toEqual([
      'oil_change',
      'oil_filter',
      'tire_rotation', // 前後を入れ替える人がいるので残す
      'shaken',
      'legal_inspection',
      'battery',
    ])
    expect(created.map((r) => r.maintenanceType)).not.toContain('wiper')
  })

  it('車の既定ルールは従来どおり7件(ワイパー交換を含む)', async () => {
    const { vehicles, reminders } = setup()
    const car = await vehicles.create({ name: 'ノート' })

    const created = await reminders.ensureDefaultRules(car.id)
    expect(created).toHaveLength(7)
    expect(created.map((r) => r.maintenanceType)).toContain('wiper')
  })

  it('バイクの一覧・判定からタイヤ交換とワイパー交換のルールを除く', async () => {
    const { bike, reminders } = await setupBike()

    const visible = await reminders.listVisibleByVehicle(bike.id)
    expect(visible.map((r) => r.maintenanceType)).toEqual(['oil_change'])

    const status = await reminders.evaluateForVehicle(bike.id, { today: '2026-02-01' })
    expect(status.judgements.map((j) => j.target.type)).toEqual(['oil_change'])
  })

  it('保存されたルールは消さない(listByVehicle / listAll は隠さない)', async () => {
    const { bike, reminders } = await setupBike()

    // S-10a の重複チェック・バックアップ(F-11)は保存されている全ルールを見る
    expect(await reminders.listByVehicle(bike.id)).toHaveLength(3)
    expect(await reminders.listAll()).toHaveLength(3)
  })

  it('その種別の記録があるルールは除かない(逃げ道)', async () => {
    const { bike, maintenance, reminders } = await setupBike()
    // バイクにワイパー交換の記録がある状態(隠す前に記録してしまったケース)
    await maintenance.create({
      vehicleId: bike.id,
      type: 'wiper',
      date: '2026-01-10',
      odo: 8000,
    })

    const visible = await reminders.listVisibleByVehicle(bike.id)
    expect(visible.map((r) => r.maintenanceType)).toEqual(['oil_change', 'wiper'])

    const status = await reminders.evaluateForVehicle(bike.id, { today: '2026-02-01' })
    const wiper = status.judgements.find((j) => j.target.type === 'wiper')
    expect(wiper?.lastRecord?.date).toBe('2026-01-10')
    expect(wiper?.nextDueDate).toBe('2027-01-10')
    // タイヤ交換は記録が無いので隠れたまま
    expect(status.judgements.map((j) => j.target.type)).not.toContain('tire_change')
  })

  it('他の車両の記録では逃げ道にならない(車両をまたいで混ざらない)', async () => {
    const { bike, vehicles, maintenance, reminders } = await setupBike()
    const car = await vehicles.create({ name: 'ノート' })
    await maintenance.create({ vehicleId: car.id, type: 'wiper', date: '2026-01-10', odo: 8000 })

    const visible = await reminders.listVisibleByVehicle(bike.id)
    expect(visible.map((r) => r.maintenanceType)).toEqual(['oil_change'])
  })

  it('ユーザー追加項目のルールは車両タイプで絞らない', async () => {
    const { bike, maintenanceItems, reminders } = await setupBike()
    const belt = await maintenanceItems.create({ vehicleId: bike.id, name: 'ドライブベルト' })
    await reminders.create({
      vehicleId: bike.id,
      maintenanceType: 'other',
      customItemId: belt.id,
      intervalKm: 20000,
    })

    const visible = await reminders.listVisibleByVehicle(bike.id)
    expect(visible.map((r) => r.customItemId)).toContain(belt.id)
  })

  it('車両タイプを後から変えると出し分けが切り替わる(ルールは消さない)', async () => {
    const { vehicles, reminders } = setup()
    // 車として登録 → 既定7件(ワイパー交換つき)
    const v = await vehicles.create({ name: 'ノート' })
    await reminders.ensureDefaultRules(v.id)
    expect((await reminders.listVisibleByVehicle(v.id)).map((r) => r.maintenanceType)).toContain(
      'wiper',
    )

    // バイクに変更 → 表示・判定からは消えるが、ルール自体は残っている
    await vehicles.update(v.id, { vehicleType: 'motorcycle' })
    expect(
      (await reminders.listVisibleByVehicle(v.id)).map((r) => r.maintenanceType),
    ).not.toContain('wiper')
    expect(await reminders.listByVehicle(v.id)).toHaveLength(7)

    // 車に戻せばまた出る(無言で消していないことの確認)
    await vehicles.update(v.id, { vehicleType: 'car' })
    expect((await reminders.listVisibleByVehicle(v.id)).map((r) => r.maintenanceType)).toContain(
      'wiper',
    )
  })
})

// ---------------------------------------------------------------------------
// DB v2 → v3 マイグレーション(既存の実データを壊さないこと)
// ---------------------------------------------------------------------------

describe('DB v3 へのマイグレーション', () => {
  /** F-12 実装前(v2 スキーマ)のDBを作り、実データを入れて閉じる */
  async function createLegacyV2Database(name: string): Promise<{ vehicleId: string }> {
    const legacy = new Dexie(name)
    legacy.version(1).stores({
      vehicles: 'id',
      fuelRecords: 'id, vehicleId, [vehicleId+date]',
      maintenanceRecords: 'id, vehicleId, [vehicleId+date], [vehicleId+type]',
      settings: 'key',
    })
    legacy.version(2).stores({ vehiclePhotos: 'vehicleId' })
    await legacy.open()
    const vehicleId = crypto.randomUUID()
    const now = '2026-07-10T00:00:00.000Z'
    await legacy.table('vehicles').add({
      id: vehicleId,
      createdAt: now,
      updatedAt: now,
      vehicleType: 'car',
      fuelType: 'regular',
      name: 'ノート',
      initialOdo: 42000,
      isArchived: false,
    })
    await legacy.table('maintenanceRecords').bulkAdd([
      {
        id: crypto.randomUUID(),
        createdAt: now,
        updatedAt: now,
        vehicleId,
        type: 'oil_change',
        date: '2026-07-01',
        odo: 42000,
        cost: 4800,
      },
      {
        // 旧データの「その他」(自由記述のみ・項目IDなし)
        id: crypto.randomUUID(),
        createdAt: now,
        updatedAt: now,
        vehicleId,
        type: 'other',
        typeLabel: 'ベルト交換',
        date: '2026-06-01',
        odo: 41000,
        cost: null,
      },
    ])
    await legacy.table('fuelRecords').add({
      id: crypto.randomUUID(),
      createdAt: now,
      updatedAt: now,
      vehicleId,
      date: '2026-07-20',
      odo: 44800,
      fuelAmount: 35,
      totalPrice: null,
      unitPrice: null,
      isFullTank: true,
      fuelEconomy: null,
    })
    legacy.close()
    return { vehicleId }
  }

  it('既存のメンテ記録・給油記録・車両がそのまま読める(データ変換なし)', async () => {
    const name = `test-db-${crypto.randomUUID()}`
    const { vehicleId } = await createLegacyV2Database(name)

    // 新しいスキーマ(v3)で開き直す = アプリ更新相当
    const database = new AppDatabase(name)
    const maintenance = createMaintenanceRepository(database)
    const records = await maintenance.listByVehicle(vehicleId)

    expect(records).toHaveLength(2)
    expect(await createVehicleRepository(database).getById(vehicleId)).toMatchObject({
      name: 'ノート',
      initialOdo: 42000,
    })
    expect(await createFuelRecordRepository(database).listByVehicle(vehicleId)).toHaveLength(1)
    // 旧「その他」記録は項目IDを持たないまま(表示名は従来どおり)
    const other = records.find((r) => r.type === 'other')!
    expect(other.customItemId).toBeUndefined()
    expect(other.typeLabel).toBe('ベルト交換')
    // 新テーブルは空で始まる
    expect(await createMaintenanceItemRepository(database).listAll()).toEqual([])
    expect(await createReminderRepository(database).listAll()).toEqual([])
  })

  it('既存車両に既定ルールを遡ってシードでき、既存の記録が判定に使われる', async () => {
    const name = `test-db-${crypto.randomUUID()}`
    const { vehicleId } = await createLegacyV2Database(name)
    const database = new AppDatabase(name)
    const reminders = createReminderRepository(database)

    const seeded = await reminders.ensureDefaultRulesForAllVehicles()
    expect(seeded.get(vehicleId)).toBe(7)

    const status = await reminders.evaluateForVehicle(vehicleId, { today: '2026-07-25' })
    expect(status.currentOdo).toBe(44800) // 既存の給油記録のODO
    const oil = status.judgements.find((j) => j.target.type === 'oil_change')!
    expect(oil.lastRecord?.odo).toBe(42000) // 既存のオイル交換記録が基点
    expect(oil.nextDueOdo).toBe(47000)
    expect(oil.status).toBe('ok')
  })

  it('旧「その他」記録のある車両でも、新しい項目として記録し直せば判定が始まる', async () => {
    const name = `test-db-${crypto.randomUUID()}`
    const { vehicleId } = await createLegacyV2Database(name)
    const database = new AppDatabase(name)
    const items = createMaintenanceItemRepository(database)
    const maintenance = createMaintenanceRepository(database)
    const reminders = createReminderRepository(database)

    const belt = await items.create({ vehicleId, name: 'ベルト交換' })
    const rule = await reminders.create({
      vehicleId,
      maintenanceType: 'other',
      customItemId: belt.id,
      intervalKm: 50000,
    })

    // 旧データ(項目IDなし)は基点にならない
    const before = await reminders.evaluateForVehicle(vehicleId, { today: '2026-07-25' })
    expect(before.judgements.find((j) => j.ruleId === rule.id)?.reason).toBe('no_record')

    // 項目として記録すれば判定が始まる
    await maintenance.create({
      vehicleId,
      type: 'other',
      customItemId: belt.id,
      date: '2026-07-25',
      odo: 44800,
    })
    const after = await reminders.evaluateForVehicle(vehicleId, { today: '2026-07-25' })
    const judge = after.judgements.find((j) => j.ruleId === rule.id)!
    expect(judge.status).toBe('ok')
    expect(judge.nextDueOdo).toBe(94800)
  })
})
