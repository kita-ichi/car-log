/**
 * メンテ記録の同時実施(グループ記録・F-23)のデータ層テスト — fake-indexeddb 上で Dexie を実行
 * 参照: docs/要件定義書.md F-23 / §5.3 /
 *       docs/design/画面設計書.md S-05「種別の複数選択」・S-06・申し送り#1〜#7b・#11
 *
 * 重点(CLAUDE.md「計算処理には必ずテストを書く」):
 *   - 費用の付け替え(先頭を外しても金額が消えない = 申し送り#7b)
 *   - 項目の増減(1トランザクション・groupId の付け外し)
 *   - リマインダー(F-12)への影響(全項目のリセット・削除で元に戻る)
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
import { groupMaintenanceRecords, readWorkCost } from '../../logic/maintenanceGroup'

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
  }
}

/** 車両1台 + ユーザー追加項目2件(ドライブベルト・クラッチ) */
async function setupVehicle() {
  const ctx = setup()
  const vehicle = await ctx.vehicles.create({ name: 'ノート', initialOdo: 40000 })
  const belt = await ctx.maintenanceItems.create({ vehicleId: vehicle.id, name: 'ドライブベルト' })
  const clutch = await ctx.maintenanceItems.create({ vehicleId: vehicle.id, name: 'クラッチ' })
  return { ...ctx, vehicle, belt, clutch }
}

const work = {
  date: '2026-12-06',
  odo: 43200,
  shopName: 'レッドバロン',
  memo: '0W-20',
}

// ---------------------------------------------------------------------------
// 作成(createGroup)
// ---------------------------------------------------------------------------

describe('createGroup(まとめて記録する)', () => {
  it('項目ごとに1レコードを作り、共有の groupId / 日付 / ODO / 店舗 / メモを持つ', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    const records = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_filter' }, { type: 'oil_change' }],
      cost: 12800,
      ...work,
    })

    expect(records).toHaveLength(2)
    expect(new Set(records.map((r) => r.groupId)).size).toBe(1)
    expect(records[0].groupId).toBeTruthy()
    for (const record of records) {
      expect(record.date).toBe('2026-12-06')
      expect(record.odo).toBe(43200)
      expect(record.shopName).toBe('レッドバロン')
      expect(record.memo).toBe('0W-20')
    }
  })

  it('戻り値は表示順(§5.3 の type 順 → 追加項目 → その他)に並ぶ', async () => {
    const { maintenance, vehicle, belt, clutch } = await setupVehicle()
    const records = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [
        { type: 'other', typeLabel: 'エアコンフィルタ' },
        { type: 'other', customItemId: clutch.id },
        { type: 'other', customItemId: belt.id },
        { type: 'oil_change' },
      ],
      ...work,
    })
    expect(records.map((r) => r.typeLabel ?? r.type)).toEqual([
      'oil_change',
      'ドライブベルト',
      'クラッチ',
      'エアコンフィルタ',
    ])
  })

  it('費用は表示順の先頭だけが持ち、残りは null(素朴な合計で二重計上しない)', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    const records = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'tire_change' }, { type: 'oil_change' }, { type: 'oil_filter' }],
      cost: 12800,
      ...work,
    })
    expect(records.map((r) => r.cost)).toEqual([12800, null, null])
    expect(records.reduce((sum, r) => sum + (r.cost ?? 0), 0)).toBe(12800)
    expect(readWorkCost(records)).toBe(12800)
  })

  it('費用0円(先頭 0・残り null)と未入力(全部 null)を区別して保存する', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    const zero = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'oil_filter' }],
      cost: 0,
      ...work,
    })
    const empty = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'tire_change' }, { type: 'tire_rotation' }],
      ...work,
    })
    expect(zero.map((r) => r.cost)).toEqual([0, null])
    expect(empty.map((r) => r.cost)).toEqual([null, null])
    expect(readWorkCost(zero)).toBe(0)
    expect(readWorkCost(empty)).toBeNull()
  })

  it('1項目だけなら groupId を付けない(従来の単独記録と同じ形)', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    const [record] = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }],
      cost: 4800,
      ...work,
    })
    expect(record.groupId).toBeUndefined()
    expect(record.cost).toBe(4800)
  })

  it('ユーザー追加項目は customItemId で保存され、typeLabel に項目名が写る', async () => {
    const { maintenance, vehicle, belt } = await setupVehicle()
    const records = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'other', customItemId: belt.id, typeLabel: '無視される' }],
      ...work,
    })
    const custom = records.find((r) => r.customItemId === belt.id)!
    expect(custom.type).toBe('other')
    expect(custom.typeLabel).toBe('ドライブベルト') // 項目マスタが正
  })

  it('分類なしの「その他」は自由記述名を保持する(項目IDは持たない)', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    const records = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'other', typeLabel: 'エアコンフィルタ交換' }],
      ...work,
    })
    const other = records.find((r) => r.type === 'other')!
    expect(other.customItemId).toBeUndefined()
    expect(other.typeLabel).toBe('エアコンフィルタ交換')
  })

  it('項目が0件なら throw する(最低1項目)', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    await expect(
      maintenance.createGroup({ vehicleId: vehicle.id, targets: [], ...work }),
    ).rejects.toThrow()
  })

  it('同じ項目を二重に含むグループは作れない', async () => {
    const { maintenance, vehicle, belt } = await setupVehicle()
    await expect(
      maintenance.createGroup({
        vehicleId: vehicle.id,
        targets: [{ type: 'oil_change' }, { type: 'oil_change' }],
        ...work,
      }),
    ).rejects.toThrow()
    // 同じ追加項目の二重指定も不可
    await expect(
      maintenance.createGroup({
        vehicleId: vehicle.id,
        targets: [
          { type: 'other', customItemId: belt.id },
          { type: 'other', customItemId: belt.id },
        ],
        ...work,
      }),
    ).rejects.toThrow()
    // 分類なしの「その他」も1枠だけ(自由記述を1回の作業で2つは記録できない)
    await expect(
      maintenance.createGroup({
        vehicleId: vehicle.id,
        targets: [
          { type: 'other', typeLabel: 'A' },
          { type: 'other', typeLabel: 'B' },
        ],
        ...work,
      }),
    ).rejects.toThrow()
  })

  it('1件でも失敗したら1件も保存されない(全部成功か全部失敗か)', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    // 2件目が「存在しない項目」なのでトランザクションごと失敗する
    await expect(
      maintenance.createGroup({
        vehicleId: vehicle.id,
        targets: [{ type: 'oil_change' }, { type: 'other', customItemId: 'no-such-item' }],
        ...work,
      }),
    ).rejects.toThrow()
    expect(await maintenance.listByVehicle(vehicle.id)).toEqual([])
  })

  it('他車両の項目では記録できない / ODO・費用の不正値は保存前に弾く', async () => {
    const { maintenance, maintenanceItems, vehicles, vehicle } = await setupVehicle()
    const other = await vehicles.create({ name: 'MT-07' })
    const foreign = await maintenanceItems.create({ vehicleId: other.id, name: 'チェーン清掃' })
    await expect(
      maintenance.createGroup({
        vehicleId: vehicle.id,
        targets: [{ type: 'other', customItemId: foreign.id }],
        ...work,
      }),
    ).rejects.toThrow()
    await expect(
      maintenance.createGroup({
        vehicleId: vehicle.id,
        targets: [{ type: 'oil_change' }],
        ...work,
        odo: -1,
      }),
    ).rejects.toThrow()
    await expect(
      maintenance.createGroup({
        vehicleId: vehicle.id,
        targets: [{ type: 'oil_change' }],
        ...work,
        cost: -100,
      }),
    ).rejects.toThrow()
    expect(await maintenance.listByVehicle(vehicle.id)).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// 取得(getGroup / getWork / listWorksByVehicle)
// ---------------------------------------------------------------------------

describe('getGroup / getWork(作業の取得)', () => {
  it('groupId でメンバー全部を表示順で引ける', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    const created = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_filter' }, { type: 'oil_change' }],
      ...work,
    })
    const members = await maintenance.getGroup(created[0].groupId!)
    expect(members.map((r) => r.type)).toEqual(['oil_change', 'oil_filter'])
  })

  it('記録IDからでも作業の全メンバーが引ける(S-06 の行タップ)', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    const created = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'oil_filter' }, { type: 'tire_rotation' }],
      ...work,
    })
    // グループの2件目(費用を持たないレコード)から開いても作業全体が返る
    const members = await maintenance.getWork({ recordId: created[1].id })
    expect(members.map((r) => r.id).sort()).toEqual(created.map((r) => r.id).sort())
  })

  it('単独記録は記録IDでその1件が返る', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    const single = await maintenance.create({
      vehicleId: vehicle.id,
      type: 'wiper',
      date: '2026-10-01',
      odo: 41000,
    })
    expect(await maintenance.getWork({ recordId: single.id })).toEqual([single])
  })

  it('無い作業は空配列(エラーにしない)', async () => {
    const { maintenance } = await setupVehicle()
    expect(await maintenance.getGroup('no-such-group')).toEqual([])
    expect(await maintenance.getWork({ recordId: 'no-such-record' })).toEqual([])
  })
})

describe('listWorksByVehicle(作業単位の一覧)', () => {
  it('グループは1件に畳まれ、日付降順・作業単位で数えられる(S-06 / S-01)', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'oil_filter' }, { type: 'tire_rotation' }],
      cost: 12800,
      ...work,
    })
    await maintenance.create({
      vehicleId: vehicle.id,
      type: 'wiper',
      date: '2026-10-01',
      odo: 41000,
      cost: 1800,
    })

    const works = await maintenance.listWorksByVehicle(vehicle.id)
    expect(works).toHaveLength(2) // 4レコード → 2作業
    expect(works[0].itemCount).toBe(3)
    expect(works[0].isGroup).toBe(true)
    expect(works[0].cost).toBe(12800)
    expect(works[1].isGroup).toBe(false)
    expect(works[1].cost).toBe(1800)
    expect(works.map((w) => w.date)).toEqual(['2026-12-06', '2026-10-01'])
  })

  it('費用集計はレコードを素朴に合計してよい(グループの二重計上なし)', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'oil_filter' }],
      cost: 12800,
      ...work,
    })
    await maintenance.create({
      vehicleId: vehicle.id,
      type: 'wiper',
      date: '2026-10-01',
      odo: 41000,
      cost: 1800,
    })
    const records = await maintenance.listByVehicle(vehicle.id)
    const byRecord = records.reduce((sum, r) => sum + (r.cost ?? 0), 0)
    const byWork = (await maintenance.listWorksByVehicle(vehicle.id)).reduce(
      (sum, w) => sum + (w.cost ?? 0),
      0,
    )
    expect(byRecord).toBe(14600)
    expect(byWork).toBe(byRecord)
  })

  it('車両をまたいで混ざらない', async () => {
    const { maintenance, vehicles, vehicle } = await setupVehicle()
    const other = await vehicles.create({ name: 'MT-07' })
    await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'oil_filter' }],
      ...work,
    })
    await maintenance.createGroup({
      vehicleId: other.id,
      targets: [{ type: 'oil_change' }, { type: 'tire_change' }],
      ...work,
    })
    expect(await maintenance.listWorksByVehicle(vehicle.id)).toHaveLength(1)
    expect(await maintenance.listWorksByVehicle(other.id)).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// 更新(updateWork)— 共有フィールド・項目の増減・費用の付け替え
// ---------------------------------------------------------------------------

describe('updateWork(共有フィールドの編集)', () => {
  it('実施日・ODO・店舗・メモの変更がメンバー全部に反映される', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    const created = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'oil_filter' }],
      cost: 12800,
      ...work,
    })
    const updated = await maintenance.updateGroup(created[0].groupId!, {
      date: '2026-12-07',
      odo: 43250,
      shopName: 'オートバックス',
      memo: '次回は5,000kmで',
    })
    for (const record of updated) {
      expect(record.date).toBe('2026-12-07')
      expect(record.odo).toBe(43250)
      expect(record.shopName).toBe('オートバックス')
      expect(record.memo).toBe('次回は5,000kmで')
    }
    expect(readWorkCost(updated)).toBe(12800) // 費用は変えていない
  })

  it('店舗・メモは null でクリア・undefined で変更なし(update系の契約)', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    const created = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'oil_filter' }],
      ...work,
    })
    const groupId = created[0].groupId!
    const kept = await maintenance.updateGroup(groupId, { odo: 43300 })
    expect(kept.every((r) => r.shopName === 'レッドバロン')).toBe(true)

    const cleared = await maintenance.updateGroup(groupId, { shopName: null, memo: null })
    expect(cleared.every((r) => r.shopName === undefined && r.memo === undefined)).toBe(true)
  })

  it('費用を変更すると先頭だけが新しい金額を持つ / null でクリアできる', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    const created = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'oil_filter' }],
      cost: 12800,
      ...work,
    })
    const groupId = created[0].groupId!
    const changed = await maintenance.updateGroup(groupId, { cost: 9800 })
    expect(changed.map((r) => r.cost)).toEqual([9800, null])

    const zero = await maintenance.updateGroup(groupId, { cost: 0 })
    expect(zero.map((r) => r.cost)).toEqual([0, null])

    const cleared = await maintenance.updateGroup(groupId, { cost: null })
    expect(cleared.map((r) => r.cost)).toEqual([null, null])
    expect(readWorkCost(cleared)).toBeNull()
  })

  it('単独記録も同じAPIで編集できる(記録IDで指定)', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    const single = await maintenance.create({
      vehicleId: vehicle.id,
      type: 'wiper',
      date: '2026-10-01',
      odo: 41000,
      cost: 1800,
    })
    const updated = await maintenance.updateWork({ recordId: single.id }, { cost: 2000 })
    expect(updated).toHaveLength(1)
    expect(updated[0].cost).toBe(2000)
    expect(updated[0].groupId).toBeUndefined()
  })

  it('無い作業の編集は throw する', async () => {
    const { maintenance } = await setupVehicle()
    await expect(maintenance.updateGroup('no-such-group', { odo: 1 })).rejects.toThrow()
    await expect(
      maintenance.updateWork({ recordId: 'no-such-record' }, { odo: 1 }),
    ).rejects.toThrow()
  })
})

describe('updateWork(項目の増減)', () => {
  it('項目を足すとレコードが増え、共有値をそのまま持つ', async () => {
    const { maintenance, vehicle, belt } = await setupVehicle()
    const created = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'oil_filter' }],
      cost: 12800,
      ...work,
    })
    const groupId = created[0].groupId!
    const updated = await maintenance.updateGroup(groupId, {
      targets: [
        { type: 'oil_change' },
        { type: 'oil_filter' },
        { type: 'other', customItemId: belt.id },
      ],
    })
    expect(updated).toHaveLength(3)
    const added = updated.find((r) => r.customItemId === belt.id)!
    expect(added.groupId).toBe(groupId)
    expect(added.date).toBe('2026-12-06')
    expect(added.odo).toBe(43200)
    expect(added.shopName).toBe('レッドバロン')
    expect(added.memo).toBe('0W-20')
    expect(added.typeLabel).toBe('ドライブベルト')
    expect(added.cost).toBeNull() // 費用は先頭のまま
    expect(readWorkCost(updated)).toBe(12800)
  })

  it('項目を外すとそのレコードが削除される(残りはIDを保つ)', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    const created = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'oil_filter' }, { type: 'tire_rotation' }],
      cost: 12800,
      ...work,
    })
    const groupId = created[0].groupId!
    const removedRecord = created.find((r) => r.type === 'tire_rotation')!

    const updated = await maintenance.updateGroup(groupId, {
      targets: [{ type: 'oil_change' }, { type: 'oil_filter' }],
    })
    expect(updated).toHaveLength(2)
    expect(await maintenance.getById(removedRecord.id)).toBeUndefined()
    // 残ったレコードは作り直されていない(ID・createdAt が保たれる)
    expect(updated.map((r) => r.id)).toEqual(
      created.filter((r) => r.type !== 'tire_rotation').map((r) => r.id),
    )
  })

  it('1項目に減らすと groupId が外れる(内部挙動・申し送り#2)', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    const created = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'oil_filter' }],
      cost: 12800,
      ...work,
    })
    const updated = await maintenance.updateGroup(created[0].groupId!, {
      targets: [{ type: 'oil_filter' }],
    })
    expect(updated).toHaveLength(1)
    expect(updated[0].groupId).toBeUndefined()
    expect(updated[0].cost).toBe(12800) // 費用は残った1件へ移る
  })

  it('単独記録に項目を足すと groupId が付く(1項目 → グループ)', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    const single = await maintenance.create({
      vehicleId: vehicle.id,
      type: 'oil_change',
      date: '2026-12-06',
      odo: 43200,
      cost: 4800,
    })
    const updated = await maintenance.updateWork(
      { recordId: single.id },
      { targets: [{ type: 'oil_change' }, { type: 'oil_filter' }] },
    )
    expect(updated).toHaveLength(2)
    expect(new Set(updated.map((r) => r.groupId)).size).toBe(1)
    expect(updated[0].groupId).toBeTruthy()
    expect(updated.map((r) => r.cost)).toEqual([4800, null])
  })

  it('項目を全部外す編集は throw し、1件も変わらない(最低1項目)', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    const created = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'oil_filter' }],
      cost: 12800,
      ...work,
    })
    await expect(
      maintenance.updateGroup(created[0].groupId!, { targets: [] }),
    ).rejects.toThrow()
    expect(await maintenance.getGroup(created[0].groupId!)).toHaveLength(2)
  })

  it('同じ項目を二重に含む編集は throw する', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    const created = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'oil_filter' }],
      ...work,
    })
    await expect(
      maintenance.updateGroup(created[0].groupId!, {
        targets: [{ type: 'oil_change' }, { type: 'oil_change' }],
      }),
    ).rejects.toThrow()
  })

  it('項目の増減と共有値の変更を同時に1回で保存できる(申し送り#7)', async () => {
    const { maintenance, vehicle, belt } = await setupVehicle()
    const created = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'oil_filter' }],
      cost: 12800,
      ...work,
    })
    const updated = await maintenance.updateGroup(created[0].groupId!, {
      targets: [{ type: 'oil_filter' }, { type: 'other', customItemId: belt.id }],
      date: '2026-12-08',
      odo: 43500,
      cost: 15000,
      shopName: 'オートバックス',
    })
    expect(updated.map((r) => r.typeLabel ?? r.type)).toEqual(['oil_filter', 'ドライブベルト'])
    expect(updated.every((r) => r.date === '2026-12-08' && r.odo === 43500)).toBe(true)
    expect(updated.map((r) => r.cost)).toEqual([15000, null])
    expect(await maintenance.getById(created.find((r) => r.type === 'oil_change')!.id)).toBeUndefined()
  })

  it('途中で失敗したら項目の増減も共有値の変更も起きない(1トランザクション)', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    const created = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'oil_filter' }],
      cost: 12800,
      ...work,
    })
    const groupId = created[0].groupId!
    // 「オイルフィルタを外して、存在しない項目を足す」= 2件目の解決で失敗する
    await expect(
      maintenance.updateGroup(groupId, {
        targets: [{ type: 'oil_change' }, { type: 'other', customItemId: 'no-such-item' }],
        cost: 99999,
      }),
    ).rejects.toThrow()

    const after = await maintenance.getGroup(groupId)
    expect(after.map((r) => r.type)).toEqual(['oil_change', 'oil_filter'])
    expect(readWorkCost(after)).toBe(12800) // 費用だけ二重に残る状態を作らない
  })

  it('アーカイブ済み項目の記録を含むグループも編集できる(チップを復活させるケース)', async () => {
    const { maintenance, maintenanceItems, vehicle, belt } = await setupVehicle()
    const created = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'other', customItemId: belt.id }],
      cost: 12800,
      ...work,
    })
    await maintenanceItems.archive(belt.id)

    // アーカイブ済みでもそのまま保存し直せる(記録の customItemId は落ちない)
    const updated = await maintenance.updateGroup(created[0].groupId!, {
      targets: [{ type: 'oil_change' }, { type: 'other', customItemId: belt.id }],
      cost: 13000,
    })
    expect(updated.find((r) => r.customItemId === belt.id)).toBeTruthy()
    expect(updated.map((r) => r.cost)).toEqual([13000, null])
  })
})

// ---------------------------------------------------------------------------
// 費用の付け替え(申し送り#7b)— 最も踏みやすい落とし穴
// ---------------------------------------------------------------------------

describe('費用を持つ先頭レコードを外したとき(申し送り#7b)', () => {
  it('費用が新しい先頭レコードに移る(金額が勝手に消えない)', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    const created = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'oil_filter' }, { type: 'tire_rotation' }],
      cost: 12800,
      ...work,
    })
    expect(created[0].type).toBe('oil_change') // 費用を持つ先頭

    // 先頭(オイル交換)を外す。ユーザーは費用欄を触っていない
    const updated = await maintenance.updateGroup(created[0].groupId!, {
      targets: [{ type: 'oil_filter' }, { type: 'tire_rotation' }],
    })
    expect(updated.map((r) => r.type)).toEqual(['oil_filter', 'tire_rotation'])
    expect(updated.map((r) => r.cost)).toEqual([12800, null])
    expect(readWorkCost(updated)).toBe(12800)
  })

  it('費用0円でも先頭に移る(未入力に化けない)', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    const created = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'oil_filter' }],
      cost: 0,
      ...work,
    })
    const updated = await maintenance.updateGroup(created[0].groupId!, {
      targets: [{ type: 'oil_filter' }],
    })
    expect(updated[0].cost).toBe(0)
    expect(readWorkCost(updated)).toBe(0)
  })

  it('先頭を外しつつ項目を足しても、費用は新しい表示順の先頭1件だけが持つ', async () => {
    const { maintenance, vehicle, belt } = await setupVehicle()
    const created = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'other', customItemId: belt.id }],
      cost: 12800,
      ...work,
    })
    // オイル交換(先頭)を外し、タイヤ交換を足す → 新しい先頭はタイヤ交換
    const updated = await maintenance.updateGroup(created[0].groupId!, {
      targets: [{ type: 'tire_change' }, { type: 'other', customItemId: belt.id }],
    })
    expect(updated.map((r) => r.typeLabel ?? r.type)).toEqual(['tire_change', 'ドライブベルト'])
    expect(updated.map((r) => r.cost)).toEqual([12800, null])
    expect(updated.reduce((sum, r) => sum + (r.cost ?? 0), 0)).toBe(12800)
  })

  it('先頭を外した直後に費用も変更した場合は、新しい金額が新しい先頭に入る', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    const created = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'oil_filter' }],
      cost: 12800,
      ...work,
    })
    const updated = await maintenance.updateGroup(created[0].groupId!, {
      targets: [{ type: 'oil_filter' }],
      cost: 5000,
    })
    expect(updated.map((r) => r.cost)).toEqual([5000])
  })

  it('費用が未入力のまま先頭を外しても未入力のまま(0円に化けない)', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    const created = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'oil_filter' }],
      ...work,
    })
    const updated = await maintenance.updateGroup(created[0].groupId!, {
      targets: [{ type: 'oil_filter' }],
    })
    expect(updated[0].cost).toBeNull()
    expect(readWorkCost(updated)).toBeNull()
  })

  it('追加項目の順序が変わる改名・並び替えでも費用は1件だけ(合計が変わらない)', async () => {
    const { maintenance, maintenanceItems, vehicle, belt, clutch } = await setupVehicle()
    const created = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [
        { type: 'other', customItemId: clutch.id },
        { type: 'other', customItemId: belt.id },
      ],
      cost: 30000,
      ...work,
    })
    expect(created[0].customItemId).toBe(belt.id) // 追加順の先頭

    // 並び順を入れ替える(クラッチを先頭へ)
    await maintenanceItems.update(clutch.id, { sortOrder: -1 })
    const members = await maintenance.getGroup(created[0].groupId!)
    expect(members[0].customItemId).toBe(clutch.id) // 表示順の先頭が変わる
    // 保存上の cost は動いていないが、作業の費用は読み出しで一意に決まる
    expect(readWorkCost(members, await maintenanceItems.listByVehicle(vehicle.id))).toBe(30000)
    expect(members.reduce((sum, r) => sum + (r.cost ?? 0), 0)).toBe(30000)

    // 次の保存で新しい先頭に寄せ直される
    const updated = await maintenance.updateGroup(created[0].groupId!, { odo: 43300 })
    expect(updated[0].customItemId).toBe(clutch.id)
    expect(updated.map((r) => r.cost)).toEqual([30000, null])
  })
})

// ---------------------------------------------------------------------------
// 削除(removeWork / removeGroup)
// ---------------------------------------------------------------------------

describe('removeWork / removeGroup(作業ごとの削除)', () => {
  it('グループのメンバー全部が消える(件数を返す)', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    const created = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'oil_filter' }, { type: 'tire_rotation' }],
      cost: 12800,
      ...work,
    })
    const count = await maintenance.removeWork({ groupId: created[0].groupId! })
    expect(count).toBe(3)
    expect(await maintenance.listByVehicle(vehicle.id)).toEqual([])
  })

  it('記録IDからでも作業ごと削除できる(他の作業は残る)', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    const created = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'oil_filter' }],
      ...work,
    })
    const single = await maintenance.create({
      vehicleId: vehicle.id,
      type: 'wiper',
      date: '2026-10-01',
      odo: 41000,
    })
    await maintenance.removeWork({ recordId: created[1].id })
    const left = await maintenance.listByVehicle(vehicle.id)
    expect(left.map((r) => r.id)).toEqual([single.id])
  })

  it('単独記録の削除は1件だけ消える', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    const single = await maintenance.create({
      vehicleId: vehicle.id,
      type: 'wiper',
      date: '2026-10-01',
      odo: 41000,
    })
    expect(await maintenance.removeWork({ recordId: single.id })).toBe(1)
    expect(await maintenance.listByVehicle(vehicle.id)).toEqual([])
  })

  it('無い作業の削除は0件(エラーにしない)', async () => {
    const { maintenance } = await setupVehicle()
    expect(await maintenance.removeWork({ groupId: 'no-such-group' })).toBe(0)
    await expect(maintenance.removeGroup('no-such-group')).resolves.toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// 既存APIとの互換・突き合わせ(申し送り#1・#11)
// ---------------------------------------------------------------------------

describe('既存APIがグループのレコードでも正しく動く', () => {
  it('latestByType / latestByTarget がグループの各項目を最新として返す', async () => {
    const { maintenance, vehicle, belt } = await setupVehicle()
    await maintenance.create({
      vehicleId: vehicle.id,
      type: 'oil_change',
      date: '2026-06-01',
      odo: 38000,
    })
    await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'other', customItemId: belt.id }],
      cost: 12800,
      ...work,
    })

    const latestOil = await maintenance.latestByType(vehicle.id, 'oil_change')
    expect(latestOil?.date).toBe('2026-12-06') // グループのレコードが最新
    const latestBelt = await maintenance.latestByTarget(vehicle.id, {
      type: 'other',
      customItemId: belt.id,
    })
    expect(latestBelt?.date).toBe('2026-12-06')
    expect(latestBelt?.odo).toBe(43200)
  })

  it('listByVehicle(type) は従来どおりレコード単位で絞る(一覧は畳んでから絞る)', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'tire_change' }],
      ...work,
    })
    // レコード単位で絞ると同じグループの他の項目は手元に残らない(= 一覧では使わない理由)
    const oils = await maintenance.listByVehicle(vehicle.id, 'oil_change')
    expect(oils).toHaveLength(1)
    expect(groupMaintenanceRecords(oils)[0].itemCount).toBe(1)
    // 全件を読んで畳めば、作業の全項目が手元に残る
    const works = await maintenance.listWorksByVehicle(vehicle.id)
    expect(works[0].itemCount).toBe(2)
  })

  it('単独記録の create / update / remove は従来どおり動く(groupId は付かない)', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    const record = await maintenance.create({
      vehicleId: vehicle.id,
      type: 'oil_change',
      date: '2026-12-06',
      odo: 43200,
      cost: 4800,
    })
    expect(record.groupId).toBeUndefined()
    const updated = await maintenance.update(record.id, { cost: 5000 })
    expect(updated.cost).toBe(5000)
    expect(updated.groupId).toBeUndefined()
    await maintenance.remove(record.id)
    expect(await maintenance.getById(record.id)).toBeUndefined()
  })

  it('グループのレコードを単独APIで消しても残りは壊れない(1件だけのグループ扱い)', async () => {
    const { maintenance, vehicle } = await setupVehicle()
    const created = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'oil_filter' }],
      cost: 12800,
      ...work,
    })
    await maintenance.remove(created[1].id)
    const works = await maintenance.listWorksByVehicle(vehicle.id)
    expect(works).toHaveLength(1)
    expect(works[0].isGroup).toBe(false) // 1件だけのグループは単独記録として扱う
    expect(works[0].cost).toBe(12800)
  })
})

describe('リマインダー(F-12)への影響', () => {
  /** オイル交換(5,000km / 6ヶ月)と追加項目のルールを用意する */
  async function setupReminders() {
    const ctx = await setupVehicle()
    await ctx.reminders.ensureDefaultRules(ctx.vehicle.id)
    await ctx.reminders.create({
      vehicleId: ctx.vehicle.id,
      maintenanceType: 'other',
      customItemId: ctx.belt.id,
      intervalKm: 20000,
    })
    // 現在ODO = 最新の給油記録
    await ctx.fuelRecords.create({
      vehicleId: ctx.vehicle.id,
      date: '2026-12-07',
      odo: 43300,
      fuelAmount: 35,
    })
    return ctx
  }

  it('まとめて記録すると全項目のリマインダーがリセットされる(申し送り#11)', async () => {
    const { maintenance, reminders, vehicle, belt } = await setupReminders()
    const before = await reminders.evaluateForVehicle(vehicle.id, { today: '2026-12-07' })
    expect(before.judgements.find((j) => j.target.type === 'oil_change')?.reason).toBe('no_record')
    expect(before.judgements.find((j) => j.target.customItemId === belt.id)?.reason).toBe('no_record')

    await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [
        { type: 'oil_change' },
        { type: 'oil_filter' },
        { type: 'other', customItemId: belt.id },
      ],
      cost: 12800,
      ...work,
    })

    const after = await reminders.evaluateForVehicle(vehicle.id, { today: '2026-12-07' })
    const oil = after.judgements.find((j) => j.target.type === 'oil_change')!
    const filter = after.judgements.find((j) => j.target.type === 'oil_filter')!
    const beltJudge = after.judgements.find((j) => j.target.customItemId === belt.id)!
    // 3項目すべてが「この作業」を基点に次回目安を持つ
    for (const judgement of [oil, filter, beltJudge]) {
      expect(judgement.basis).toBe('record')
      expect(judgement.lastRecord?.odo).toBe(43200)
      expect(judgement.status).toBe('ok')
    }
    expect(oil.nextDueOdo).toBe(48200) // 43,200 + 5,000
    expect(filter.nextDueOdo).toBe(53200) // 43,200 + 10,000
    expect(beltJudge.nextDueOdo).toBe(63200) // 43,200 + 20,000
  })

  it('グループを削除すると全項目の判定が元に戻る', async () => {
    const { maintenance, reminders, vehicle, belt } = await setupReminders()
    const created = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [
        { type: 'oil_change' },
        { type: 'oil_filter' },
        { type: 'other', customItemId: belt.id },
      ],
      ...work,
    })
    await maintenance.removeGroup(created[0].groupId!)

    const after = await reminders.evaluateForVehicle(vehicle.id, { today: '2026-12-07' })
    for (const target of ['oil_change', 'oil_filter'] as const) {
      expect(after.judgements.find((j) => j.target.type === target)?.reason).toBe('no_record')
    }
    expect(after.judgements.find((j) => j.target.customItemId === belt.id)?.reason).toBe('no_record')
  })

  it('編集で項目を外すと、その項目だけ前の記録(または未記録)に戻る', async () => {
    const { maintenance, reminders, vehicle } = await setupReminders()
    // 6月に単独でオイル交換 → 12月にまとめて記録
    await maintenance.create({
      vehicleId: vehicle.id,
      type: 'oil_change',
      date: '2026-06-01',
      odo: 38000,
    })
    const created = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'oil_filter' }],
      ...work,
    })

    // 「オイル交換はしていなかった」= 項目を外す
    await maintenance.updateGroup(created[0].groupId!, { targets: [{ type: 'oil_filter' }] })

    const after = await reminders.evaluateForVehicle(vehicle.id, { today: '2026-12-07' })
    const oil = after.judgements.find((j) => j.target.type === 'oil_change')!
    const filter = after.judgements.find((j) => j.target.type === 'oil_filter')!
    expect(oil.lastRecord?.odo).toBe(38000) // 6月の記録に戻る
    expect(filter.lastRecord?.odo).toBe(43200) // 残した項目は作業の記録のまま
  })

  it('編集で項目を足すと、その項目のリマインダーもリセットされる', async () => {
    const { maintenance, reminders, vehicle, belt } = await setupReminders()
    const created = await maintenance.createGroup({
      vehicleId: vehicle.id,
      targets: [{ type: 'oil_change' }, { type: 'oil_filter' }],
      ...work,
    })
    await maintenance.updateGroup(created[0].groupId!, {
      targets: [
        { type: 'oil_change' },
        { type: 'oil_filter' },
        { type: 'other', customItemId: belt.id },
      ],
    })
    const after = await reminders.evaluateForVehicle(vehicle.id, { today: '2026-12-07' })
    const beltJudge = after.judgements.find((j) => j.target.customItemId === belt.id)!
    expect(beltJudge.lastRecord?.odo).toBe(43200)
    expect(beltJudge.nextDueOdo).toBe(63200)
  })
})

// ---------------------------------------------------------------------------
// DB v3 → v4 マイグレーション(groupId 索引の追加)
// ---------------------------------------------------------------------------

describe('DB v4 へのマイグレーション', () => {
  /** F-23 実装前(v3 スキーマ)のDBを作り、実データを入れて閉じる */
  async function createLegacyV3Database(name: string): Promise<{ vehicleId: string }> {
    const legacy = new Dexie(name)
    legacy.version(1).stores({
      vehicles: 'id',
      fuelRecords: 'id, vehicleId, [vehicleId+date]',
      maintenanceRecords: 'id, vehicleId, [vehicleId+date], [vehicleId+type]',
      settings: 'key',
    })
    legacy.version(2).stores({ vehiclePhotos: 'vehicleId' })
    legacy.version(3).stores({ maintenanceItems: 'id, vehicleId', reminderRules: 'id, vehicleId' })
    await legacy.open()
    const vehicleId = crypto.randomUUID()
    const itemId = crypto.randomUUID()
    const now = '2026-11-28T00:00:00.000Z'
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
    await legacy.table('maintenanceItems').add({
      id: itemId,
      createdAt: now,
      updatedAt: now,
      vehicleId,
      name: 'ドライブベルト',
      sortOrder: 0,
      isArchived: false,
    })
    await legacy.table('maintenanceRecords').bulkAdd([
      {
        id: crypto.randomUUID(),
        createdAt: now,
        updatedAt: now,
        vehicleId,
        type: 'oil_change',
        date: '2026-11-01',
        odo: 42000,
        cost: 4800,
        shopName: 'オートバックス',
      },
      {
        // ユーザー追加項目の記録(v3 まで = groupId を持たない)
        id: crypto.randomUUID(),
        createdAt: now,
        updatedAt: now,
        vehicleId,
        type: 'other',
        customItemId: itemId,
        typeLabel: 'ドライブベルト',
        date: '2026-10-01',
        odo: 41000,
        cost: null,
      },
    ])
    legacy.close()
    return { vehicleId }
  }

  it('既存のメンテ記録はそのまま読め、単独記録として扱われる(データ変換なし)', async () => {
    const name = `test-db-${crypto.randomUUID()}`
    const { vehicleId } = await createLegacyV3Database(name)

    // 新しいスキーマ(v4 = groupId 索引あり)で開き直す = アプリ更新相当
    const database = new AppDatabase(name)
    const maintenance = createMaintenanceRepository(database)

    const records = await maintenance.listByVehicle(vehicleId)
    expect(records).toHaveLength(2)
    expect(records.every((r) => r.groupId === undefined)).toBe(true)
    expect(records[0]).toMatchObject({ type: 'oil_change', odo: 42000, cost: 4800 })

    // 畳んでも1レコード = 1作業(既存データの見え方は変わらない)
    const works = await maintenance.listWorksByVehicle(vehicleId)
    expect(works).toHaveLength(2)
    expect(works.every((w) => w.isGroup === false && w.groupId === null)).toBe(true)
  })

  it('移行後にまとめて記録でき、groupId 索引で引ける', async () => {
    const name = `test-db-${crypto.randomUUID()}`
    const { vehicleId } = await createLegacyV3Database(name)
    const database = new AppDatabase(name)
    const maintenance = createMaintenanceRepository(database)

    const created = await maintenance.createGroup({
      vehicleId,
      targets: [{ type: 'oil_change' }, { type: 'oil_filter' }],
      date: '2026-12-06',
      odo: 43200,
      cost: 12800,
    })
    const members = await maintenance.getGroup(created[0].groupId!)
    expect(members).toHaveLength(2)
    // 既存の2件は索引に載らない(キーを持たない = 疎索引)ので混ざらない
    expect(await maintenance.listWorksByVehicle(vehicleId)).toHaveLength(3)
  })
})
