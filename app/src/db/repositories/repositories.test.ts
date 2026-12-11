/**
 * リポジトリ層の結合テスト(fake-indexeddb 上で Dexie を実行)
 * - CRUD・アーカイブ・燃費キャッシュの再計算(追加・編集・削除)を検証する
 */
import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { AppDatabase } from '../database'
import { createVehicleRepository } from './vehicleRepository'
import { createFuelRecordRepository } from './fuelRecordRepository'
import { createMaintenanceRepository } from './maintenanceRepository'
import { createSettingsRepository } from './settingsRepository'

/** テストごとに独立したDBとリポジトリ一式を作る */
function setup() {
  const database = new AppDatabase(`test-db-${crypto.randomUUID()}`)
  return {
    database,
    vehicles: createVehicleRepository(database),
    fuelRecords: createFuelRecordRepository(database),
    maintenance: createMaintenanceRepository(database),
    settings: createSettingsRepository(database),
  }
}

describe('vehicleRepository', () => {
  it('登録時に既定値(car / regular / isArchived=false)とタイムスタンプが付与される', async () => {
    const { vehicles } = setup()
    const vehicle = await vehicles.create({ name: 'ノート', initialOdo: 10000 })
    expect(vehicle.id).toBeTruthy()
    expect(vehicle.vehicleType).toBe('car')
    expect(vehicle.fuelType).toBe('regular')
    expect(vehicle.isArchived).toBe(false)
    expect(vehicle.createdAt).toBeTruthy()
    expect(await vehicles.getById(vehicle.id)).toEqual(vehicle)
  })

  it('バイクも登録できる(vehicleType: motorcycle)', async () => {
    const { vehicles } = setup()
    const bike = await vehicles.create({
      name: 'MT-07',
      initialOdo: 18000,
      vehicleType: 'motorcycle',
      tankCapacity: 14,
    })
    expect(bike.vehicleType).toBe('motorcycle')
    expect(bike.tankCapacity).toBe(14)
  })

  it('更新で updatedAt が変わり、指定フィールドだけ更新される', async () => {
    const { vehicles } = setup()
    const vehicle = await vehicles.create({ name: 'ノート', initialOdo: 10000 })
    const updated = await vehicles.update(vehicle.id, { name: 'ノート e-POWER' })
    expect(updated.name).toBe('ノート e-POWER')
    expect(updated.initialOdo).toBe(10000)
    expect(updated.createdAt).toBe(vehicle.createdAt)
  })

  it('任意項目は「値を設定 → null でクリア → 再取得で消えている」(update系の契約)', async () => {
    const { vehicles } = setup()
    const vehicle = await vehicles.create({
      name: 'ノート',
      initialOdo: 10000,
      maker: '日産',
      model: 'E13',
      firstRegistrationYm: '2021-03',
      tankCapacity: 41,
      inspectionExpiry: '2027-03-31',
    })

    await vehicles.update(vehicle.id, {
      initialOdo: null,
      maker: null,
      model: null,
      firstRegistrationYm: null,
      tankCapacity: null,
      inspectionExpiry: null,
    })

    const fetched = await vehicles.getById(vehicle.id)
    expect(fetched?.initialOdo).toBeUndefined()
    expect(fetched?.maker).toBeUndefined()
    expect(fetched?.model).toBeUndefined()
    expect(fetched?.firstRegistrationYm).toBeUndefined()
    expect(fetched?.tankCapacity).toBeUndefined()
    expect(fetched?.inspectionExpiry).toBeUndefined()
    expect(fetched?.name).toBe('ノート') // 未指定のフィールドは変わらない
  })

  it('登録時ODO(initialOdo)は任意 — 未設定で車両を作成できる(キー自体を保存しない)', async () => {
    const { vehicles } = setup()
    const vehicle = await vehicles.create({ name: 'ノート' })
    expect(vehicle.initialOdo).toBeUndefined()
    const fetched = await vehicles.getById(vehicle.id)
    expect(fetched && 'initialOdo' in fetched).toBe(false)
    // null 指定でも同じく「未設定」
    const vehicle2 = await vehicles.create({ name: 'MT-07', initialOdo: null })
    expect(vehicle2.initialOdo).toBeUndefined()
  })

  it('登録時ODOの update: undefined=変更なし / 設定時は0以上のみ許容', async () => {
    const { vehicles } = setup()
    const vehicle = await vehicles.create({ name: 'ノート', initialOdo: 10000 })
    await vehicles.update(vehicle.id, { name: 'ノート e-POWER' })
    expect((await vehicles.getById(vehicle.id))?.initialOdo).toBe(10000) // 変更なし
    await expect(vehicles.update(vehicle.id, { initialOdo: -1 })).rejects.toThrow()
    await expect(vehicles.update(vehicle.id, { initialOdo: Number.NaN })).rejects.toThrow()
  })

  it('undefined(キー省略)は「変更なし」— 任意項目の旧値が保持される', async () => {
    const { vehicles } = setup()
    const vehicle = await vehicles.create({ name: 'ノート', initialOdo: 10000, maker: '日産' })
    await vehicles.update(vehicle.id, { name: 'ノート e-POWER', maker: undefined })
    const fetched = await vehicles.getById(vehicle.id)
    expect(fetched?.maker).toBe('日産')
  })

  it('create で null の任意項目は「未設定」としてキー自体を保存しない', async () => {
    const { vehicles } = setup()
    const vehicle = await vehicles.create({
      name: 'ノート',
      initialOdo: 10000,
      maker: null,
      tankCapacity: null,
    })
    const fetched = await vehicles.getById(vehicle.id)
    expect(fetched?.maker).toBeUndefined()
    expect(fetched?.tankCapacity).toBeUndefined()
  })

  it('存在しない車両の更新はエラー', async () => {
    const { vehicles } = setup()
    await expect(vehicles.update('missing', { name: 'x' })).rejects.toThrow()
  })

  it('アーカイブで listActive から消えるが、データと記録は保持される', async () => {
    const { vehicles, fuelRecords } = setup()
    const car = await vehicles.create({ name: 'ノート', initialOdo: 10000 })
    const bike = await vehicles.create({ name: 'MT-07', initialOdo: 18000 })
    await fuelRecords.create({
      vehicleId: car.id,
      date: '2026-07-01',
      odo: 10100,
      fuelAmount: 30,
    })

    await vehicles.archive(car.id)

    const active = await vehicles.listActive()
    expect(active.map((v) => v.id)).toEqual([bike.id])
    // データ本体と記録は消えない
    expect((await vehicles.getById(car.id))?.isArchived).toBe(true)
    expect(await fuelRecords.listByVehicle(car.id)).toHaveLength(1)
    expect((await vehicles.listAll()).length).toBe(2)

    // 復元も可能
    await vehicles.unarchive(car.id)
    expect((await vehicles.listActive()).length).toBe(2)
  })
})

describe('vehicleRepository: 愛車の写真(F-22)', () => {
  /** 中身が判別できるダミー画像(JPEG のシグネチャ + 任意のバイト列) */
  const makePhoto = (marker: number, size = 64): Blob =>
    new Blob([new Uint8Array([0xff, 0xd8, 0xff, marker, ...new Array<number>(size - 4).fill(marker)])], {
      type: 'image/jpeg',
    })

  const readBytes = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer())

  it('登録と同時に写真を設定でき、photoUpdatedAt が付く', async () => {
    const { vehicles } = setup()
    const photo = makePhoto(0x11)
    const vehicle = await vehicles.create({ name: 'ノート', photo })

    expect(vehicle.photoUpdatedAt).toBeTruthy()
    const stored = await vehicles.getPhoto(vehicle.id)
    expect(stored?.vehicleId).toBe(vehicle.id)
    expect(stored?.mimeType).toBe('image/jpeg')
    expect(stored?.byteSize).toBe(photo.size)
    expect(stored?.updatedAt).toBe(vehicle.photoUpdatedAt)
    expect(await readBytes(stored!.blob)).toEqual(await readBytes(photo))
  })

  it('写真なしで登録した車両は photoUpdatedAt キー自体を持たない', async () => {
    const { vehicles } = setup()
    const vehicle = await vehicles.create({ name: 'ノート' })
    expect(vehicle.photoUpdatedAt).toBeUndefined()
    expect('photoUpdatedAt' in vehicle).toBe(false)
    expect(await vehicles.getPhoto(vehicle.id)).toBeUndefined()
  })

  it('後から設定・差し替えができ、差し替えで photoUpdatedAt が変わる', async () => {
    const { vehicles } = setup()
    const vehicle = await vehicles.create({ name: 'ノート' })

    const first = await vehicles.setPhoto(vehicle.id, makePhoto(0x11))
    expect(first.photoUpdatedAt).toBeTruthy()

    const second = await vehicles.setPhoto(vehicle.id, makePhoto(0x22))
    expect(second.photoUpdatedAt).not.toBe(first.photoUpdatedAt)

    // 差し替え後は新しい画像だけが残る(1車両1枚)
    const stored = await vehicles.getPhoto(vehicle.id)
    expect((await readBytes(stored!.blob))[3]).toBe(0x22)
    expect(await vehicles.listAllPhotos()).toHaveLength(1)
  })

  it('幅・高さ・MIMEタイプのメタ情報も保存できる(processVehiclePhoto の戻り値をそのまま渡す形)', async () => {
    const { vehicles } = setup()
    const vehicle = await vehicles.create({ name: 'ノート' })
    await vehicles.setPhoto(vehicle.id, {
      blob: makePhoto(0x33),
      width: 1280,
      height: 960,
      mimeType: 'image/jpeg',
    })
    const stored = await vehicles.getPhoto(vehicle.id)
    expect(stored?.width).toBe(1280)
    expect(stored?.height).toBe(960)
  })

  it('update(id, { photo: null }) で写真が消える(update系の null=クリア契約)', async () => {
    const { vehicles } = setup()
    const vehicle = await vehicles.create({ name: 'ノート', photo: makePhoto(0x11) })

    const cleared = await vehicles.update(vehicle.id, { photo: null })
    expect(cleared.photoUpdatedAt).toBeUndefined()
    expect('photoUpdatedAt' in cleared).toBe(false)
    expect(await vehicles.getPhoto(vehicle.id)).toBeUndefined()
    expect(await vehicles.listAllPhotos()).toHaveLength(0)
    // 車両自体は残る
    expect((await vehicles.getById(vehicle.id))?.name).toBe('ノート')
  })

  it('removePhoto() も同じ結果になる', async () => {
    const { vehicles } = setup()
    const vehicle = await vehicles.create({ name: 'ノート', photo: makePhoto(0x11) })
    await vehicles.removePhoto(vehicle.id)
    expect(await vehicles.getPhoto(vehicle.id)).toBeUndefined()
    expect((await vehicles.getById(vehicle.id))?.photoUpdatedAt).toBeUndefined()
  })

  it('写真なしの車両に removePhoto しても壊れない', async () => {
    const { vehicles } = setup()
    const vehicle = await vehicles.create({ name: 'ノート' })
    await expect(vehicles.removePhoto(vehicle.id)).resolves.toBeTruthy()
    expect(await vehicles.getPhoto(vehicle.id)).toBeUndefined()
  })

  it('photo を省略した update では写真も photoUpdatedAt も変わらない(undefined=変更なし)', async () => {
    const { vehicles } = setup()
    const vehicle = await vehicles.create({ name: 'ノート', photo: makePhoto(0x11) })
    const renamed = await vehicles.update(vehicle.id, { name: 'ノート e-POWER' })

    expect(renamed.photoUpdatedAt).toBe(vehicle.photoUpdatedAt)
    expect((await vehicles.getPhoto(vehicle.id))?.byteSize).toBe(64)
  })

  it('車両一覧(listActive / listAll)は画像バイト列を含まない(一覧で全画像を読まない)', async () => {
    const { vehicles } = setup()
    await vehicles.create({ name: 'ノート', photo: makePhoto(0x11) })
    await vehicles.create({ name: 'MT-07', photo: makePhoto(0x22) })

    for (const v of await vehicles.listActive()) {
      expect(v.photoUpdatedAt).toBeTruthy() // 写真の有無は一覧だけで判定できる
      expect(Object.values(v).some((value) => value instanceof Blob)).toBe(false)
    }
    expect((await vehicles.listAll()).some((v) => 'blob' in v)).toBe(false)
  })

  it('アーカイブしても写真は保持される', async () => {
    const { vehicles } = setup()
    const vehicle = await vehicles.create({ name: 'ノート', photo: makePhoto(0x11) })
    await vehicles.archive(vehicle.id)
    expect((await vehicles.getById(vehicle.id))?.photoUpdatedAt).toBeTruthy()
    expect(await vehicles.getPhoto(vehicle.id)).toBeDefined()
  })

  it('写真は車両ごとに独立している', async () => {
    const { vehicles } = setup()
    const car = await vehicles.create({ name: 'ノート', photo: makePhoto(0x11) })
    const bike = await vehicles.create({ name: 'MT-07', photo: makePhoto(0x22) })

    await vehicles.removePhoto(car.id)
    expect(await vehicles.getPhoto(car.id)).toBeUndefined()
    expect((await readBytes((await vehicles.getPhoto(bike.id))!.blob))[3]).toBe(0x22)
  })

  it('getPhotos で複数車両の写真をまとめて取得できる(写真なしは結果に含まれない)', async () => {
    const { vehicles } = setup()
    const car = await vehicles.create({ name: 'ノート', photo: makePhoto(0x11) })
    const bike = await vehicles.create({ name: 'MT-07', photo: makePhoto(0x22) })
    const noPhoto = await vehicles.create({ name: 'ジムニー' })

    const photos = await vehicles.getPhotos([car.id, bike.id, noPhoto.id, 'missing'])
    expect(photos.size).toBe(2)
    expect((await readBytes(photos.get(car.id)!.blob))[3]).toBe(0x11)
    expect((await readBytes(photos.get(bike.id)!.blob))[3]).toBe(0x22)
    expect(photos.has(noPhoto.id)).toBe(false)

    expect((await vehicles.getPhotos([])).size).toBe(0)
  })

  it('getPhotoStorageSummary で枚数と合計バイト数が取れる', async () => {
    const { vehicles } = setup()
    expect(await vehicles.getPhotoStorageSummary()).toEqual({ count: 0, totalBytes: 0 })

    await vehicles.create({ name: 'ノート', photo: makePhoto(0x11, 100) })
    await vehicles.create({ name: 'MT-07', photo: makePhoto(0x22, 200) })
    expect(await vehicles.getPhotoStorageSummary()).toEqual({ count: 2, totalBytes: 300 })
  })

  it('空の Blob・Blob以外は保存前に弾かれ、車両も作られない', async () => {
    const { vehicles, database } = setup()
    await expect(
      vehicles.create({ name: 'ノート', photo: new Blob([], { type: 'image/jpeg' }) }),
    ).rejects.toThrow(/空/)
    expect(await database.vehicles.count()).toBe(0)

    const vehicle = await vehicles.create({ name: 'ノート' })
    await expect(
      vehicles.setPhoto(vehicle.id, { blob: 'not-a-blob' as unknown as Blob }),
    ).rejects.toThrow(/Blob/)
    expect((await vehicles.getById(vehicle.id))?.photoUpdatedAt).toBeUndefined()
  })

  it('存在しない車両への写真設定はエラーになり、写真も残らない', async () => {
    const { vehicles } = setup()
    await expect(vehicles.setPhoto('missing', makePhoto(0x11))).rejects.toThrow(/見つかりません/)
    expect(await vehicles.listAllPhotos()).toHaveLength(0)
  })

  /* ---- 表示調整(F-22b) ---- */

  /** 写真つきの車両を1台作る */
  const withPhoto = async (vehicles: ReturnType<typeof setup>['vehicles']) =>
    vehicles.create({ name: 'ノート', photo: makePhoto(0x11) })

  const ADJUST = { zoom: 1.5, focusX: 0.2, focusY: 0.8 }

  it('setPhotoAdjust で調整値が保存され、getById で読める', async () => {
    const { vehicles } = setup()
    const vehicle = await withPhoto(vehicles)
    const updated = await vehicles.setPhotoAdjust(vehicle.id, ADJUST)

    expect(updated.photoAdjust).toEqual(ADJUST)
    expect((await vehicles.getById(vehicle.id))?.photoAdjust).toEqual(ADJUST)
  })

  it('調整値を保存しても photoUpdatedAt は変わらない(画像を読み直させない)', async () => {
    const { vehicles } = setup()
    const vehicle = await withPhoto(vehicles)
    const updated = await vehicles.setPhotoAdjust(vehicle.id, ADJUST)

    // UI はこの値を ObjectURL のキャッシュキーにしている。変わらない = 読み直しが起きない
    expect(updated.photoUpdatedAt).toBe(vehicle.photoUpdatedAt)
    // 写真レコード側も無変更(画像バイト列に触っていない)
    const stored = await vehicles.getPhoto(vehicle.id)
    expect(stored?.updatedAt).toBe(vehicle.photoUpdatedAt)
    expect(await readBytes(stored!.blob)).toEqual(await readBytes(makePhoto(0x11)))
  })

  it('調整前の車両は photoAdjust キー自体を持たない(= 既定値 / 従来の見え方)', async () => {
    const { vehicles } = setup()
    const vehicle = await withPhoto(vehicles)
    expect(vehicle.photoAdjust).toBeUndefined()
    expect('photoAdjust' in vehicle).toBe(false)
  })

  it('既定値と同じ値を保存するとキーごと消える(「調整なし」の表し方を1つに保つ)', async () => {
    const { vehicles } = setup()
    const vehicle = await withPhoto(vehicles)
    await vehicles.setPhotoAdjust(vehicle.id, ADJUST)

    const reset = await vehicles.setPhotoAdjust(vehicle.id, { zoom: 1, focusX: 0.5, focusY: 0.5 })
    expect(reset.photoAdjust).toBeUndefined()
    expect('photoAdjust' in reset).toBe(false)
  })

  it('resetPhotoAdjust / null 指定で既定値に戻る', async () => {
    const { vehicles } = setup()
    const vehicle = await withPhoto(vehicles)
    await vehicles.setPhotoAdjust(vehicle.id, ADJUST)

    expect((await vehicles.resetPhotoAdjust(vehicle.id)).photoAdjust).toBeUndefined()
  })

  it('保存時に小数が丸められる(6桁)', async () => {
    const { vehicles } = setup()
    const vehicle = await withPhoto(vehicles)
    const saved = await vehicles.setPhotoAdjust(vehicle.id, {
      zoom: 1.23456789,
      focusX: 0.123456789,
      focusY: 0.5,
    })
    expect(saved.photoAdjust).toEqual({ zoom: 1.234568, focusX: 0.123457, focusY: 0.5 })
  })

  it('範囲外・壊れた調整値は保存されずエラーになる', async () => {
    const { vehicles } = setup()
    const vehicle = await withPhoto(vehicles)

    await expect(vehicles.setPhotoAdjust(vehicle.id, { zoom: 99, focusX: 0.5, focusY: 0.5 })).rejects.toThrow(
      /zoom/,
    )
    await expect(vehicles.setPhotoAdjust(vehicle.id, { zoom: 1, focusX: 1.5, focusY: 0.5 })).rejects.toThrow(
      /focusX/,
    )
    await expect(
      vehicles.setPhotoAdjust(vehicle.id, { zoom: NaN, focusX: 0.5, focusY: 0.5 }),
    ).rejects.toThrow(/zoom/)
    expect((await vehicles.getById(vehicle.id))?.photoAdjust).toBeUndefined()
  })

  it('写真が無い車両には調整値を保存できない', async () => {
    const { vehicles } = setup()
    const vehicle = await vehicles.create({ name: '写真なし' })
    await expect(vehicles.setPhotoAdjust(vehicle.id, ADJUST)).rejects.toThrow(/写真が設定されていない/)
    await expect(vehicles.setPhotoAdjust('missing', ADJUST)).rejects.toThrow(/見つかりません/)
  })

  it('写真を差し替えると調整値は既定値に戻る(前の写真の構図を引き継がない)', async () => {
    const { vehicles } = setup()
    const vehicle = await withPhoto(vehicles)
    await vehicles.setPhotoAdjust(vehicle.id, ADJUST)

    const replaced = await vehicles.setPhoto(vehicle.id, makePhoto(0x22))
    expect(replaced.photoAdjust).toBeUndefined()
    expect(replaced.photoUpdatedAt).not.toBe(vehicle.photoUpdatedAt) // 画像は差し替わっている
  })

  it('写真を削除すると調整値も消える', async () => {
    const { vehicles } = setup()
    const vehicle = await withPhoto(vehicles)
    await vehicles.setPhotoAdjust(vehicle.id, ADJUST)

    const removed = await vehicles.removePhoto(vehicle.id)
    expect(removed.photoAdjust).toBeUndefined()
    expect(removed.photoUpdatedAt).toBeUndefined()
  })

  it('写真と調整値を同時に指定した場合はその調整値が使われる(リセットに負けない)', async () => {
    const { vehicles } = setup()
    const vehicle = await withPhoto(vehicles)

    const updated = await vehicles.update(vehicle.id, { photo: makePhoto(0x22), photoAdjust: ADJUST })
    expect(updated.photoAdjust).toEqual(ADJUST)
  })

  it('登録と同時に写真＋調整値を設定できる', async () => {
    const { vehicles } = setup()
    const vehicle = await vehicles.create({ name: 'ノート', photo: makePhoto(0x11), photoAdjust: ADJUST })
    expect(vehicle.photoAdjust).toEqual(ADJUST)
    expect((await vehicles.getById(vehicle.id))?.photoAdjust).toEqual(ADJUST)
  })

  it('写真なしで登録するときは調整値を指定しても保存されない(適用先が無い)', async () => {
    const { vehicles } = setup()
    const vehicle = await vehicles.create({ name: 'ノート', photoAdjust: ADJUST })
    expect(vehicle.photoAdjust).toBeUndefined()
  })

  it('他の項目を更新しても調整値は保たれる(undefined=変更なし)', async () => {
    const { vehicles } = setup()
    const vehicle = await withPhoto(vehicles)
    await vehicles.setPhotoAdjust(vehicle.id, ADJUST)

    const renamed = await vehicles.update(vehicle.id, { name: 'ノート e-POWER' })
    expect(renamed.photoAdjust).toEqual(ADJUST)

    await vehicles.archive(vehicle.id)
    expect((await vehicles.getById(vehicle.id))?.photoAdjust).toEqual(ADJUST)
  })

  it('調整値は車両ごとに独立している', async () => {
    const { vehicles } = setup()
    const a = await withPhoto(vehicles)
    const b = await vehicles.create({ name: 'ジムニー', photo: makePhoto(0x22) })
    await vehicles.setPhotoAdjust(a.id, ADJUST)

    expect((await vehicles.getById(b.id))?.photoAdjust).toBeUndefined()
  })
})

describe('fuelRecordRepository', () => {
  it('総額入力時は単価が自動算出されて保存される', async () => {
    const { fuelRecords } = setup()
    const record = await fuelRecords.create({
      vehicleId: 'v1',
      date: '2026-07-01',
      odo: 10000,
      fuelAmount: 40,
      totalPrice: 6000,
    })
    expect(record.totalPrice).toBe(6000)
    expect(record.unitPrice).toBe(150)
    expect(record.isFullTank).toBe(true) // 既定値
  })

  it('単価側から入力した場合は総額が逆算される', async () => {
    const { fuelRecords } = setup()
    const record = await fuelRecords.create({
      vehicleId: 'v1',
      date: '2026-07-01',
      odo: 10000,
      fuelAmount: 40,
      unitPrice: 150,
    })
    expect(record.totalPrice).toBe(6000)
    expect(record.unitPrice).toBe(150)
  })

  it('金額未入力なら totalPrice / unitPrice とも null(燃費は計算される)', async () => {
    const { fuelRecords } = setup()
    await fuelRecords.create({
      vehicleId: 'v1',
      date: '2026-07-01',
      odo: 10000,
      fuelAmount: 40,
    })
    const second = await fuelRecords.create({
      vehicleId: 'v1',
      date: '2026-07-15',
      odo: 10500,
      fuelAmount: 25,
    })
    expect(second.totalPrice).toBeNull()
    expect(second.unitPrice).toBeNull()
    expect(second.fuelEconomy).toBe(20) // 金額なしでも燃費は確定する
  })

  it('追加のたびに燃費キャッシュが再計算される(部分給油の積算を含む)', async () => {
    const { fuelRecords } = setup()
    const first = await fuelRecords.create({
      vehicleId: 'v1',
      date: '2026-06-01',
      odo: 10000,
      fuelAmount: 40,
    })
    expect(first.fuelEconomy).toBeNull() // 初回は基準なし

    const partial = await fuelRecords.create({
      vehicleId: 'v1',
      date: '2026-06-10',
      odo: 10300,
      fuelAmount: 10,
      isFullTank: false,
    })
    expect(partial.fuelEconomy).toBeNull() // 計算待ち

    const full = await fuelRecords.create({
      vehicleId: 'v1',
      date: '2026-06-20',
      odo: 10600,
      fuelAmount: 20,
    })
    expect(full.fuelEconomy).toBe(20) // 600 ÷ (10+20)
  })

  it('中間記録の編集で影響区間の燃費が再計算される', async () => {
    const { fuelRecords } = setup()
    await fuelRecords.create({ vehicleId: 'v1', date: '2026-06-01', odo: 10000, fuelAmount: 40 })
    const partial = await fuelRecords.create({
      vehicleId: 'v1',
      date: '2026-06-10',
      odo: 10300,
      fuelAmount: 10,
      isFullTank: false,
    })
    const full = await fuelRecords.create({
      vehicleId: 'v1',
      date: '2026-06-20',
      odo: 10600,
      fuelAmount: 20,
    })
    expect(full.fuelEconomy).toBe(20)

    // 部分給油の量を 10L → 20L に修正 → 満タン記録の燃費が変わる
    await fuelRecords.update(partial.id, { fuelAmount: 20 })
    const updatedFull = await fuelRecords.getById(full.id)
    expect(updatedFull?.fuelEconomy).toBe(15) // 600 ÷ (20+20)
  })

  it('記録の削除で前後区間の燃費が再計算される', async () => {
    const { fuelRecords } = setup()
    await fuelRecords.create({ vehicleId: 'v1', date: '2026-06-01', odo: 10000, fuelAmount: 40 })
    const middle = await fuelRecords.create({
      vehicleId: 'v1',
      date: '2026-06-10',
      odo: 10400,
      fuelAmount: 20,
    })
    const last = await fuelRecords.create({
      vehicleId: 'v1',
      date: '2026-06-20',
      odo: 10800,
      fuelAmount: 20,
    })
    expect((await fuelRecords.getById(last.id))?.fuelEconomy).toBe(20)

    await fuelRecords.remove(middle.id)
    // 区間が統合され 800km ÷ 20L = 40 km/L
    expect((await fuelRecords.getById(last.id))?.fuelEconomy).toBe(40)
    expect(await fuelRecords.getById(middle.id)).toBeUndefined()
  })

  it('満タンフラグの変更でも再計算される', async () => {
    const { fuelRecords } = setup()
    await fuelRecords.create({ vehicleId: 'v1', date: '2026-06-01', odo: 10000, fuelAmount: 40 })
    const middle = await fuelRecords.create({
      vehicleId: 'v1',
      date: '2026-06-10',
      odo: 10400,
      fuelAmount: 20,
    })
    const last = await fuelRecords.create({
      vehicleId: 'v1',
      date: '2026-06-20',
      odo: 10800,
      fuelAmount: 20,
    })

    await fuelRecords.update(middle.id, { isFullTank: false })
    expect((await fuelRecords.getById(middle.id))?.fuelEconomy).toBeNull()
    // last: (10800-10000) ÷ (20+20) = 20
    expect((await fuelRecords.getById(last.id))?.fuelEconomy).toBe(20)
  })

  it('金額の編集: 総額変更で単価再計算、金額クリアで両方 null', async () => {
    const { fuelRecords } = setup()
    const record = await fuelRecords.create({
      vehicleId: 'v1',
      date: '2026-07-01',
      odo: 10000,
      fuelAmount: 40,
      totalPrice: 6000,
    })

    const changed = await fuelRecords.update(record.id, { totalPrice: 6400 })
    expect(changed.unitPrice).toBe(160)

    const cleared = await fuelRecords.update(record.id, { totalPrice: null })
    expect(cleared.totalPrice).toBeNull()
    expect(cleared.unitPrice).toBeNull()
  })

  it('単価側の編集で総額が逆算される', async () => {
    const { fuelRecords } = setup()
    const record = await fuelRecords.create({
      vehicleId: 'v1',
      date: '2026-07-01',
      odo: 10000,
      fuelAmount: 40,
      totalPrice: 6000,
    })
    const changed = await fuelRecords.update(record.id, { unitPrice: 155 })
    expect(changed.totalPrice).toBe(6200)
    expect(changed.unitPrice).toBe(155)
  })

  it('給油量のみ編集した場合も単価が再計算される(総額は維持)', async () => {
    const { fuelRecords } = setup()
    const record = await fuelRecords.create({
      vehicleId: 'v1',
      date: '2026-07-01',
      odo: 10000,
      fuelAmount: 40,
      totalPrice: 6000, // 単価 150
    })
    const changed = await fuelRecords.update(record.id, { fuelAmount: 30 })
    expect(changed.totalPrice).toBe(6000)
    expect(changed.unitPrice).toBe(200) // 6000 ÷ 30
  })

  it('給油所名・メモは「値を設定 → null でクリア → 再取得で消えている」(update系の契約)', async () => {
    const { fuelRecords } = setup()
    const record = await fuelRecords.create({
      vehicleId: 'v1',
      date: '2026-07-01',
      odo: 10000,
      fuelAmount: 40,
      stationName: 'ENEOS 環状店',
      memo: '高速走行多め',
    })

    const cleared = await fuelRecords.update(record.id, { stationName: null, memo: null })
    expect(cleared.stationName).toBeUndefined()
    expect(cleared.memo).toBeUndefined()

    const fetched = await fuelRecords.getById(record.id)
    expect(fetched?.stationName).toBeUndefined()
    expect(fetched?.memo).toBeUndefined()
  })

  it('給油所名・メモは undefined(キー省略)なら変更されない', async () => {
    const { fuelRecords } = setup()
    const record = await fuelRecords.create({
      vehicleId: 'v1',
      date: '2026-07-01',
      odo: 10000,
      fuelAmount: 40,
      stationName: 'ENEOS 環状店',
    })
    const updated = await fuelRecords.update(record.id, { odo: 10001 })
    expect(updated.stationName).toBe('ENEOS 環状店')
  })

  it('ある車両の記録の追加・削除が別車両の燃費キャッシュに影響しない', async () => {
    const { fuelRecords } = setup()
    // v1(車): 確定燃費 20 km/L
    await fuelRecords.create({ vehicleId: 'v1', date: '2026-06-01', odo: 10000, fuelAmount: 40 })
    const v1full = await fuelRecords.create({
      vehicleId: 'v1',
      date: '2026-06-15',
      odo: 10500,
      fuelAmount: 25,
    })
    // v2(バイク): 確定燃費 25 km/L
    await fuelRecords.create({ vehicleId: 'v2', date: '2026-06-05', odo: 18000, fuelAmount: 10 })
    const v2full = await fuelRecords.create({
      vehicleId: 'v2',
      date: '2026-06-20',
      odo: 18250,
      fuelAmount: 10,
    })
    expect(v1full.fuelEconomy).toBe(20)
    expect(v2full.fuelEconomy).toBe(25)

    // v2 の基準記録を削除 → v2 は未確定に戻るが、v1 は変化しない
    const v2first = (await fuelRecords.listByVehicle('v2', 'asc'))[0]
    await fuelRecords.remove(v2first.id)
    expect((await fuelRecords.getById(v2full.id))?.fuelEconomy).toBeNull()
    expect((await fuelRecords.getById(v1full.id))?.fuelEconomy).toBe(20)
  })

  it('記録を別車両へ移すと移動元・移動先の両方の燃費が再計算される', async () => {
    const { fuelRecords } = setup()
    await fuelRecords.create({ vehicleId: 'v1', date: '2026-06-01', odo: 10000, fuelAmount: 40 })
    const moved = await fuelRecords.create({
      vehicleId: 'v1',
      date: '2026-06-15',
      odo: 10500,
      fuelAmount: 25,
    })
    const v1last = await fuelRecords.create({
      vehicleId: 'v1',
      date: '2026-06-30',
      odo: 10900,
      fuelAmount: 20,
    })
    expect(moved.fuelEconomy).toBe(20) // 500/25
    expect(v1last.fuelEconomy).toBe(20) // 400/20

    // 中間の満タン記録を v2 へ移動(誤記録の付け替え)
    await fuelRecords.update(moved.id, { vehicleId: 'v2' })

    // 移動先: v2 には基準が無いので未確定に
    expect((await fuelRecords.getById(moved.id))?.fuelEconomy).toBeNull()
    // 移動元: v1 の最終記録は区間統合で再計算(900km ÷ 20L = 45)
    expect((await fuelRecords.getById(v1last.id))?.fuelEconomy).toBe(45)
    // 一覧も混ざらない
    expect((await fuelRecords.listByVehicle('v1')).map((r) => r.id)).not.toContain(moved.id)
    expect((await fuelRecords.listByVehicle('v2')).map((r) => r.id)).toEqual([moved.id])
  })

  it('同一日付・同一ODOの重複記録も保存でき、燃費計算が壊れない', async () => {
    const { fuelRecords } = setup()
    await fuelRecords.create({ vehicleId: 'v1', date: '2026-06-01', odo: 10000, fuelAmount: 40 })
    const dup1 = await fuelRecords.create({
      vehicleId: 'v1',
      date: '2026-06-10',
      odo: 10300,
      fuelAmount: 10,
      isFullTank: false,
    })
    const dup2 = await fuelRecords.create({
      vehicleId: 'v1',
      date: '2026-06-10',
      odo: 10300,
      fuelAmount: 10,
      isFullTank: false,
    })
    const full = await fuelRecords.create({
      vehicleId: 'v1',
      date: '2026-06-20',
      odo: 10600,
      fuelAmount: 10,
    })
    expect(await fuelRecords.listByVehicle('v1')).toHaveLength(4)
    expect(dup1.fuelEconomy).toBeNull()
    expect(dup2.fuelEconomy).toBeNull()
    expect(full.fuelEconomy).toBe(20) // 600 ÷ (10+10+10)
  })

  it('一覧は日付降順(既定)・昇順も選択可。車両ごとに分離される', async () => {
    const { fuelRecords } = setup()
    await fuelRecords.create({ vehicleId: 'v1', date: '2026-06-01', odo: 10000, fuelAmount: 40 })
    await fuelRecords.create({ vehicleId: 'v1', date: '2026-06-20', odo: 10600, fuelAmount: 20 })
    await fuelRecords.create({ vehicleId: 'v2', date: '2026-06-10', odo: 5000, fuelAmount: 10 })

    const desc = await fuelRecords.listByVehicle('v1')
    expect(desc.map((r) => r.date)).toEqual(['2026-06-20', '2026-06-01'])
    const asc = await fuelRecords.listByVehicle('v1', 'asc')
    expect(asc.map((r) => r.date)).toEqual(['2026-06-01', '2026-06-20'])

    const latest = await fuelRecords.latestByVehicle('v1')
    expect(latest?.date).toBe('2026-06-20')
    expect((await fuelRecords.listByVehicle('v2')).length).toBe(1)
  })
})

describe('maintenanceRepository', () => {
  it('CRUD一式と種別フィルタ・最新取得が動作する', async () => {
    const { maintenance } = setup()
    const oil1 = await maintenance.create({
      vehicleId: 'v1',
      type: 'oil_change',
      date: '2026-01-10',
      odo: 8000,
      cost: 5000,
      shopName: 'オートバックス',
    })
    await maintenance.create({
      vehicleId: 'v1',
      type: 'oil_change',
      date: '2026-06-15',
      odo: 10200,
      cost: 5200,
    })
    await maintenance.create({
      vehicleId: 'v1',
      type: 'tire_rotation',
      date: '2026-03-01',
      odo: 9000,
    })

    // 一覧は日付降順
    const all = await maintenance.listByVehicle('v1')
    expect(all.map((r) => r.date)).toEqual(['2026-06-15', '2026-03-01', '2026-01-10'])

    // 種別フィルタ
    const oils = await maintenance.listByVehicle('v1', 'oil_change')
    expect(oils).toHaveLength(2)

    // 「前回オイル交換いつ?」
    const latestOil = await maintenance.latestByType('v1', 'oil_change')
    expect(latestOil?.date).toBe('2026-06-15')

    // 更新・削除
    const updated = await maintenance.update(oil1.id, { cost: 5500 })
    expect(updated.cost).toBe(5500)
    await maintenance.remove(oil1.id)
    expect(await maintenance.getById(oil1.id)).toBeUndefined()
  })

  it('費用は未入力(null)・0円を許容する', async () => {
    const { maintenance } = setup()
    const free = await maintenance.create({
      vehicleId: 'v1',
      type: 'wiper',
      date: '2026-07-01',
      odo: 10500,
    })
    expect(free.cost).toBeNull()
    const zero = await maintenance.create({
      vehicleId: 'v1',
      type: 'wiper',
      date: '2026-07-02',
      odo: 10510,
      cost: 0,
    })
    expect(zero.cost).toBe(0)
  })

  it('店舗・メモ・typeLabel は「値を設定 → null でクリア → 再取得で消えている」(update系の契約)', async () => {
    const { maintenance } = setup()
    const record = await maintenance.create({
      vehicleId: 'v1',
      type: 'other',
      typeLabel: 'ドラレコ取付',
      date: '2026-07-01',
      odo: 10500,
      shopName: 'オートバックス',
      memo: '前後2カメラ',
    })

    await maintenance.update(record.id, { typeLabel: null, shopName: null, memo: null })

    const fetched = await maintenance.getById(record.id)
    expect(fetched?.typeLabel).toBeUndefined()
    expect(fetched?.shopName).toBeUndefined()
    expect(fetched?.memo).toBeUndefined()
    expect(fetched?.type).toBe('other') // 未指定のフィールドは変わらない
  })

  it('種別を「その他」→ 他種別に変更したとき typeLabel: null で旧ラベルが消える', async () => {
    const { maintenance } = setup()
    const record = await maintenance.create({
      vehicleId: 'v1',
      type: 'other',
      typeLabel: 'ドラレコ取付',
      date: '2026-07-01',
      odo: 10500,
    })

    await maintenance.update(record.id, { type: 'oil_change', typeLabel: null })

    const fetched = await maintenance.getById(record.id)
    expect(fetched?.type).toBe('oil_change')
    expect(fetched?.typeLabel).toBeUndefined() // 旧ラベルが残らない
  })

  it('店舗・メモは undefined(キー省略)なら変更されない', async () => {
    const { maintenance } = setup()
    const record = await maintenance.create({
      vehicleId: 'v1',
      type: 'oil_change',
      date: '2026-07-01',
      odo: 10500,
      shopName: 'オートバックス',
    })
    const updated = await maintenance.update(record.id, { cost: 5000 })
    expect(updated.shopName).toBe('オートバックス')
  })

  it('type=other は typeLabel を保持する', async () => {
    const { maintenance } = setup()
    const record = await maintenance.create({
      vehicleId: 'v1',
      type: 'other',
      typeLabel: 'ドラレコ取付',
      date: '2026-07-01',
      odo: 10500,
    })
    expect(record.typeLabel).toBe('ドラレコ取付')
  })
})

describe('リポジトリ入口の値チェック(不正データは保存前に throw)', () => {
  const validFuel = { vehicleId: 'v1', date: '2026-07-01', odo: 10000, fuelAmount: 40 }

  it('給油記録: fuelAmount は 0 以下・NaN を拒否する', async () => {
    const { fuelRecords } = setup()
    await expect(fuelRecords.create({ ...validFuel, fuelAmount: 0 })).rejects.toThrow()
    await expect(fuelRecords.create({ ...validFuel, fuelAmount: -5 })).rejects.toThrow()
    await expect(fuelRecords.create({ ...validFuel, fuelAmount: NaN })).rejects.toThrow()
  })

  it('給油記録: odo はマイナス・NaN を拒否(0は許容)', async () => {
    const { fuelRecords } = setup()
    await expect(fuelRecords.create({ ...validFuel, odo: -1 })).rejects.toThrow()
    await expect(fuelRecords.create({ ...validFuel, odo: NaN })).rejects.toThrow()
    await expect(fuelRecords.create({ ...validFuel, odo: 0 })).resolves.toBeTruthy()
  })

  it('給油記録: 金額はマイナスを拒否(null=未入力は許容)', async () => {
    const { fuelRecords } = setup()
    await expect(fuelRecords.create({ ...validFuel, totalPrice: -100 })).rejects.toThrow()
    await expect(fuelRecords.create({ ...validFuel, totalPrice: null })).resolves.toBeTruthy()
  })

  it('給油記録: update でも同じ不変条件で弾かれる(DBは変更されない)', async () => {
    const { fuelRecords } = setup()
    const record = await fuelRecords.create(validFuel)
    await expect(fuelRecords.update(record.id, { fuelAmount: 0 })).rejects.toThrow()
    await expect(fuelRecords.update(record.id, { odo: -1 })).rejects.toThrow()
    expect((await fuelRecords.getById(record.id))?.fuelAmount).toBe(40) // 旧値のまま
  })

  it('メンテ記録: odo マイナス・cost マイナスを拒否(cost 0円・null は許容)', async () => {
    const { maintenance } = setup()
    const valid = { vehicleId: 'v1', type: 'oil_change' as const, date: '2026-07-01', odo: 10000 }
    await expect(maintenance.create({ ...valid, odo: -1 })).rejects.toThrow()
    await expect(maintenance.create({ ...valid, cost: -1 })).rejects.toThrow()
    await expect(maintenance.create({ ...valid, cost: 0 })).resolves.toBeTruthy()
    const record = await maintenance.create(valid)
    await expect(maintenance.update(record.id, { cost: -500 })).rejects.toThrow()
  })

  it('車両: initialOdo マイナス・tankCapacity 0以下・空の車両名を拒否する', async () => {
    const { vehicles } = setup()
    await expect(vehicles.create({ name: 'ノート', initialOdo: -1 })).rejects.toThrow()
    await expect(
      vehicles.create({ name: 'ノート', initialOdo: 0, tankCapacity: 0 }),
    ).rejects.toThrow()
    await expect(vehicles.create({ name: '  ', initialOdo: 0 })).rejects.toThrow()

    const vehicle = await vehicles.create({ name: 'ノート', initialOdo: 0 })
    await expect(vehicles.update(vehicle.id, { tankCapacity: -10 })).rejects.toThrow()
    await expect(vehicles.update(vehicle.id, { name: '' })).rejects.toThrow()
    // tankCapacity: null はクリアとして許容
    await expect(vehicles.update(vehicle.id, { tankCapacity: null })).resolves.toBeTruthy()
  })
})

describe('settingsRepository', () => {
  it('選択中の車両IDを保存・復元・クリアできる', async () => {
    const { settings } = setup()
    expect(await settings.getSelectedVehicleId()).toBeNull() // 初期状態

    await settings.setSelectedVehicleId('v1')
    expect(await settings.getSelectedVehicleId()).toBe('v1')
    expect(await settings.getAppSettings()).toEqual({
      selectedVehicleId: 'v1',
      lastBackupAt: null,
      reminderSeededVehicleIds: [],
      itemSeededVehicleIds: [],
    })

    await settings.setSelectedVehicleId(null)
    expect(await settings.getSelectedVehicleId()).toBeNull()
  })

  it('選択中の車両IDは上書き保存される(車両切り替え)', async () => {
    const { settings } = setup()
    await settings.setSelectedVehicleId('v1')
    await settings.setSelectedVehicleId('v2')
    expect(await settings.getSelectedVehicleId()).toBe('v2')
  })

  it('DBを開き直しても選択中の車両IDが復元される(再起動相当)', async () => {
    const dbName = `test-db-${crypto.randomUUID()}`
    const db1 = new AppDatabase(dbName)
    await createSettingsRepository(db1).setSelectedVehicleId('v1')
    db1.close()

    // 同名DBを開き直す = アプリ再起動相当
    const db2 = new AppDatabase(dbName)
    expect(await createSettingsRepository(db2).getSelectedVehicleId()).toBe('v1')
  })
})
