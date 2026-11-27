/**
 * S-05 メンテナンス入力 / S-06 メンテナンス履歴一覧(+詳細・編集)
 * - 種別はチップのグリッド選択(既定8種 + リマインダーのユーザー追加項目 + その他)。
 *   **ユーザー追加項目は `customItemId` を付けて保存する**(これがリマインダーのリセット条件)
 * - 「その他」(分類なし)選択時は名称入力欄を追加表示
 * - ODOヒントに「最新の給油記録: ◯km」
 * - バリデーションは validateMaintenanceRecord()(種別・ODO・日付必須。ODO警告は保存可)
 */
import { useEffect, useMemo, useState } from 'react'
import type {
  MaintenanceItem,
  MaintenanceRecord,
  MaintenanceType,
  Vehicle,
} from '../../types/models'
import {
  fuelRecordRepository,
  maintenanceItemRepository,
  maintenanceRepository,
  vehicleRepository,
} from '../../db/repositories'
import { validateMaintenanceRecord } from '../../logic/validation'
import {
  OTHER_CHIP_KEY,
  isChipAvailable,
  maintenanceChips,
  visibleMaintenanceChips,
} from '../../logic/maintenanceChips'
import { maintenanceTargetKey } from '../../logic/reminder'
import { useApp } from '../AppContext'
import {
  ConfirmDialog,
  Fab,
  ListAppBar,
  ModalAppBar,
  TargetVehicleRow,
  WarnChips,
} from '../components'
import { ChevronRightIcon } from '../icons'
import { fmtDateFull, fmtKm, fmtYen, maintenanceLabel, todayString } from '../format'

interface FormState {
  type: MaintenanceType | null
  /**
   * ユーザー追加項目のID(§5.3b)。**これを付けないとリマインダーがリセットされない**。
   * 分類なしの「その他」と既定種別では null
   */
  customItemId: string | null
  typeLabel: string
  date: string
  odo: string
  cost: string
  shopName: string
  memo: string
}

const toNum = (s: string): number | null => (s.trim() === '' ? null : Number(s))

/** フォームの選択状態をチップのキーに変換する(未選択は null) */
const selectedChipKey = (form: FormState): string | null =>
  form.type === null
    ? null
    : maintenanceTargetKey({
        type: form.type,
        ...(form.customItemId ? { customItemId: form.customItemId } : {}),
      })

/** フォーム本体(S-05 / 詳細・編集で共通) */
function MaintFormFields({
  form,
  setForm,
  latestFuelOdo,
  fixedVehicle,
  items,
}: {
  form: FormState
  setForm: React.Dispatch<React.SetStateAction<FormState>>
  /** 最新の給油記録のODO(ヒント表示・逆行警告に使用)。無ければ null */
  latestFuelOdo: number | null
  /** 編集時(S-06 詳細): 記録の車両を表示専用で出す(切り替え不可)。新規時は undefined */
  fixedVehicle?: Vehicle | null
  /** この記録の車両のユーザー追加項目(§5.3b)。チップとして既定8種の後に並べる */
  items: MaintenanceItem[]
}) {
  /** チップが16個を超えたときに全部出すか(同画面内で展開。閉じる操作は不要) */
  const [chipsExpanded, setChipsExpanded] = useState(false)
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((f) => ({ ...f, [key]: value }))

  const result = useMemo(
    () =>
      validateMaintenanceRecord(
        { type: form.type, date: form.date, odo: toNum(form.odo), cost: toNum(form.cost) },
        { previousOdo: latestFuelOdo },
      ),
    [form.type, form.date, form.odo, form.cost, latestFuelOdo],
  )

  const chips = useMemo(() => maintenanceChips(items), [items])
  const selectedKey = selectedChipKey(form)
  const { visible, hiddenCount } = visibleMaintenanceChips(chips, {
    expanded: chipsExpanded,
    selectedKey,
  })

  return (
    <>
      <TargetVehicleRow vehicle={fixedVehicle} />

      <div className="card card-pad">
        <h2 className="card-h">
          種別 <span style={{ color: 'var(--c-danger)' }}>*</span>
        </h2>
        <div className="typegrid">
          {visible.map((chip) => (
            <button
              key={chip.key}
              type="button"
              className={`chip${selectedKey === chip.key ? ' active' : ''}`}
              onClick={() =>
                setForm((f) => ({
                  ...f,
                  type: chip.type,
                  customItemId: chip.customItemId ?? null,
                  // 分類なしの「その他」以外に切り替えたら自由記述の名称は捨てる
                  typeLabel: chip.key === OTHER_CHIP_KEY ? f.typeLabel : '',
                }))
              }
            >
              {chip.label}
            </button>
          ))}
          {hiddenCount > 0 && (
            <button type="button" className="chip" onClick={() => setChipsExpanded(true)}>
              + ほか{hiddenCount}件を表示
            </button>
          )}
        </div>
      </div>

      {/* 名称欄は「分類なしのその他」のときだけ。追加項目のチップでは項目名が自動で入る */}
      {form.type === 'other' && form.customItemId === null && (
        <div className="field">
          <label htmlFor="m-typelabel">名称(その他)</label>
          <input
            id="m-typelabel"
            type="text"
            className="txt"
            placeholder="例: エアコンフィルタ交換"
            value={form.typeLabel}
            onChange={(e) => set('typeLabel', e.target.value)}
          />
        </div>
      )}

      <div className="field">
        <label htmlFor="m-date">実施日</label>
        <input
          id="m-date"
          type="date"
          value={form.date}
          onChange={(e) => set('date', e.target.value)}
        />
        <WarnChips warnings={result.warnings} field="date" />
      </div>

      <div className="field">
        <label htmlFor="m-odo">
          ODOメーター <span className="req">*</span>
        </label>
        <div className="inrow">
          <input
            id="m-odo"
            type="number"
            inputMode="numeric"
            className="num-lg"
            placeholder={latestFuelOdo !== null ? String(latestFuelOdo) : '0'}
            value={form.odo}
            onChange={(e) => set('odo', e.target.value)}
          />
          <span className="unit">km</span>
        </div>
        {latestFuelOdo !== null && (
          <div className="hint">
            最新の給油記録: <span className="num">{fmtKm(latestFuelOdo)}</span> km
          </div>
        )}
        <WarnChips warnings={result.warnings} field="odo" />
      </div>

      <div className="field">
        <label htmlFor="m-cost">
          費用 <span className="opt">任意 ・ 0円可</span>
        </label>
        <div className="inrow">
          <input
            id="m-cost"
            type="number"
            inputMode="numeric"
            className="num-lg"
            placeholder="0"
            value={form.cost}
            onChange={(e) => set('cost', e.target.value)}
          />
          <span className="unit">円</span>
        </div>
        <WarnChips warnings={result.warnings} field="cost" />
      </div>

      <div className="field">
        <label htmlFor="m-shop">
          実施店舗 <span className="opt">任意</span>
        </label>
        <input
          id="m-shop"
          type="text"
          className="txt"
          placeholder="例: オートバックス環状店"
          value={form.shopName}
          onChange={(e) => set('shopName', e.target.value)}
        />
      </div>

      <div className="field">
        <label htmlFor="m-memo">
          メモ <span className="opt">任意</span>
        </label>
        <input
          id="m-memo"
          type="text"
          className="txt"
          placeholder="オイル銘柄・交換部品など"
          value={form.memo}
          onChange={(e) => set('memo', e.target.value)}
        />
      </div>
    </>
  )
}

/** 保存ボタン下の案内(必須: 種別・ODO) */
const missingNote = (form: FormState): string | null => {
  const missing = [form.type === null, form.odo.trim() === ''].filter(Boolean).length
  return missing > 0 ? `あと${missing}項目(必須は種別・ODOです)` : null
}

/* ================================================== S-05 メンテナンス入力 */

export function MaintNewScreen({
  preset,
  from,
}: {
  /** 種別を選択済みで開く(ホームのリマインダーバー / S-10a の「前回の実施を記録する」) */
  preset?: { type: MaintenanceType; customItemId?: string }
  /** ✕ の戻り先(呼び出し元)。省略時は S-06 メンテ履歴 */
  from?: 'home' | 'reminders'
}) {
  const { selectedVehicle, navigate, showToast } = useApp()
  const [form, setForm] = useState<FormState>({
    // リマインダーから開いた場合は種別をプリセット(他のチップに変更可・ロックしない)
    type: preset?.type ?? null,
    customItemId: preset?.customItemId ?? null,
    typeLabel: '',
    date: todayString(),
    odo: '',
    cost: '',
    shopName: '',
    memo: '',
  })
  const [latestFuelOdo, setLatestFuelOdo] = useState<number | null>(null)
  const [items, setItems] = useState<MaintenanceItem[]>([])
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!selectedVehicle) return
    let cancelled = false
    void (async () => {
      const [latest, list] = await Promise.all([
        fuelRecordRepository.latestByVehicle(selectedVehicle.id),
        // アーカイブ済みは選択肢に出さない(§5.3c (5))
        maintenanceItemRepository.listByVehicle(selectedVehicle.id),
      ])
      if (cancelled) return
      setLatestFuelOdo(latest?.odo ?? null)
      setItems(list)
      // 車両を切り替えたとき、選択中のチップが新しい車両に無ければ選択を解除する
      // (保存ボタンも無効に戻る。デザインガイド5.14 と同じ流儀)
      setForm((f) => {
        const key = selectedChipKey(f)
        if (key === null || isChipAvailable(maintenanceChips(list), key)) return f
        return { ...f, type: null, customItemId: null, typeLabel: '' }
      })
    })()
    return () => {
      cancelled = true
    }
  }, [selectedVehicle])

  /** ✕ の戻り先: 呼び出し元(ホーム / S-10)。既定は S-06 */
  const closeRoute = () =>
    from === 'home'
      ? navigate({ name: 'home' })
      : from === 'reminders'
        ? navigate({ name: 'reminders' })
        : navigate({ name: 'maint-list' })

  if (!selectedVehicle) return null

  const result = validateMaintenanceRecord(
    { type: form.type, date: form.date, odo: toNum(form.odo), cost: toNum(form.cost) },
    { previousOdo: latestFuelOdo },
  )

  const handleSave = async () => {
    if (!result.canSave || saving) return
    setSaving(true)
    try {
      await maintenanceRepository.create({
        vehicleId: selectedVehicle.id,
        type: form.type!,
        // ユーザー追加項目はIDで保存する(これがリマインダーのリセット条件。§5.3c ハマりどころ)。
        // typeLabel は項目名が自動で入るので渡さない
        customItemId: form.customItemId ?? undefined,
        typeLabel:
          form.type === 'other' && form.customItemId === null
            ? form.typeLabel.trim() || undefined
            : undefined,
        date: form.date,
        odo: toNum(form.odo)!,
        cost: toNum(form.cost),
        shopName: form.shopName.trim() || undefined,
        memo: form.memo.trim() || undefined,
      })
      // リマインダーは次回目安が自動で更新されるため、追加の確認やリセット操作は不要
      showToast('メンテ記録を保存しました')
      navigate({ name: 'maint-list' })
    } catch (err) {
      console.error('メンテ記録の保存に失敗:', err)
      showToast('保存に失敗しました。もう一度お試しください')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="screen">
      <ModalAppBar title="メンテを記録" icon="close" onClose={closeRoute} />
      <div className="body-pad" style={{ gap: 12 }}>
        <MaintFormFields
          form={form}
          setForm={setForm}
          latestFuelOdo={latestFuelOdo}
          items={items}
        />
      </div>
      <div className="savebar">
        <button
          className="btn primary"
          disabled={!result.canSave || saving}
          onClick={() => void handleSave()}
        >
          保存する
        </button>
        {missingNote(form) !== null && <p className="note">{missingNote(form)}</p>}
      </div>
    </section>
  )
}

/* ================================================== S-06 詳細・編集(S-04と同構成) */

export function MaintDetailScreen({ id }: { id: string }) {
  const { navigate, showToast } = useApp()
  const [record, setRecord] = useState<MaintenanceRecord | null>(null)
  /** この記録の対象車両(record.vehicleId)。選択中車両とは別物なので必ずこちらを使う */
  const [vehicle, setVehicle] = useState<Vehicle | null>(null)
  const [form, setForm] = useState<FormState | null>(null)
  const [latestFuelOdo, setLatestFuelOdo] = useState<number | null>(null)
  const [items, setItems] = useState<MaintenanceItem[]>([])
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const rec = await maintenanceRepository.getById(id)
      if (cancelled || !rec) {
        if (!rec) navigate({ name: 'maint-list' })
        return
      }
      const [latest, veh, list] = await Promise.all([
        fuelRecordRepository.latestByVehicle(rec.vehicleId),
        vehicleRepository.getById(rec.vehicleId),
        // チップは**この記録の車両**の項目(選択中車両ではない)
        maintenanceItemRepository.listByVehicle(rec.vehicleId),
      ])
      if (cancelled) return
      // 項目を削除(アーカイブ)した後はチップが無い。その場合は「その他」+ typeLabel で
      // 記録の内容を失わないように表示する(S-05「編集時」)
      const chipExists =
        rec.customItemId !== undefined && list.some((item) => item.id === rec.customItemId)
      setRecord(rec)
      setVehicle(veh ?? null)
      setLatestFuelOdo(latest?.odo ?? null)
      setItems(list)
      setForm({
        type: rec.type,
        customItemId: chipExists ? rec.customItemId! : null,
        typeLabel: rec.typeLabel ?? '',
        date: rec.date,
        odo: String(rec.odo),
        cost: rec.cost !== null ? String(rec.cost) : '',
        shopName: rec.shopName ?? '',
        memo: rec.memo ?? '',
      })
    })()
    return () => {
      cancelled = true
    }
  }, [id, navigate])

  if (!record || !form) {
    return (
      <section className="screen">
        <ModalAppBar
          title="メンテの詳細"
          icon="back"
          onClose={() => navigate({ name: 'maint-list' })}
        />
      </section>
    )
  }

  const result = validateMaintenanceRecord(
    { type: form.type, date: form.date, odo: toNum(form.odo), cost: toNum(form.cost) },
    { previousOdo: latestFuelOdo },
  )

  const handleSave = async () => {
    if (!result.canSave || saving) return
    setSaving(true)
    try {
      await maintenanceRepository.update(record.id, {
        type: form.type!,
        // 項目のチップを選び直したら付け替え、既定種別・分類なしに変えたら null でクリア
        customItemId: form.customItemId,
        // 空欄 = null で「クリア」。undefined は「変更なし」になり旧値が残るので使わない。
        // 種別を「その他」→ 他種別に変えた場合も null で旧ラベルを確実に消す
        // (追加項目を選んだ場合は項目名がリポジトリ側で自動で入る)
        typeLabel:
          form.type === 'other' && form.customItemId === null
            ? form.typeLabel.trim() || null
            : null,
        date: form.date,
        odo: toNum(form.odo)!,
        cost: toNum(form.cost),
        shopName: form.shopName.trim() || null,
        memo: form.memo.trim() || null,
      })
      showToast('変更を保存しました')
      navigate({ name: 'maint-list' })
    } catch (err) {
      console.error('メンテ記録の更新に失敗:', err)
      showToast('保存に失敗しました。もう一度お試しください')
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    try {
      await maintenanceRepository.remove(record.id)
      setConfirmDelete(false)
      showToast('記録を削除しました')
      navigate({ name: 'maint-list' })
    } catch (err) {
      console.error('メンテ記録の削除に失敗:', err)
      setConfirmDelete(false)
      showToast('削除に失敗しました。もう一度お試しください')
    }
  }

  return (
    <section className="screen">
      <ModalAppBar
        title="メンテの詳細"
        icon="back"
        onClose={() => navigate({ name: 'maint-list' })}
      />
      <div className="body-pad" style={{ gap: 12 }}>
        <MaintFormFields
          form={form}
          setForm={(update) =>
            setForm((f) => (f === null ? f : typeof update === 'function' ? update(f) : update))
          }
          latestFuelOdo={latestFuelOdo}
          fixedVehicle={vehicle}
          items={items}
        />
        <button className="btn danger-text" onClick={() => setConfirmDelete(true)}>
          この記録を削除する
        </button>
      </div>
      <div className="savebar">
        <button
          className="btn primary"
          disabled={!result.canSave || saving}
          onClick={() => void handleSave()}
        >
          変更を保存
        </button>
      </div>

      <ConfirmDialog
        open={confirmDelete}
        title="このメンテ記録を削除しますか?"
        body={
          <>
            {maintenanceLabel(record.type, record.typeLabel)} ・ {fmtDateFull(record.date)} ・{' '}
            {fmtYen(record.cost)}
          </>
        }
        confirmLabel="削除する"
        onConfirm={() => void handleDelete()}
        onCancel={() => setConfirmDelete(false)}
      />
    </section>
  )
}

/* ================================================== S-06 メンテナンス履歴一覧 */

/** 種別フィルタ(§S-06): すべて / オイル / タイヤ / 車検・点検 / その他 */
const FILTERS: { key: string; label: string; types: MaintenanceType[] | null }[] = [
  { key: 'all', label: 'すべて', types: null },
  { key: 'oil', label: 'オイル', types: ['oil_change', 'oil_filter'] },
  { key: 'tire', label: 'タイヤ', types: ['tire_change', 'tire_rotation'] },
  { key: 'insp', label: '車検・点検', types: ['shaken', 'legal_inspection'] },
  { key: 'other', label: 'その他', types: ['battery', 'wiper', 'other'] },
]

export function MaintHistoryScreen() {
  const { selectedVehicle, navigate } = useApp()
  const [records, setRecords] = useState<MaintenanceRecord[]>([])
  const [filter, setFilter] = useState('all')
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    if (!selectedVehicle) return
    let cancelled = false
    void (async () => {
      const list = await maintenanceRepository.listByVehicle(selectedVehicle.id)
      if (cancelled) return
      setRecords(list)
      setLoaded(true)
    })()
    return () => {
      cancelled = true
    }
  }, [selectedVehicle])

  const activeFilter = FILTERS.find((f) => f.key === filter) ?? FILTERS[0]
  const visible =
    activeFilter.types === null
      ? records
      : records.filter((r) => activeFilter.types!.includes(r.type))

  return (
    <section className="screen">
      <ListAppBar title="メンテ履歴" />

      <div className="body-pad" style={{ gap: 12 }}>
        <div className="chips">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              className={`chip${filter === f.key ? ' active' : ''}`}
              onClick={() => setFilter(f.key)}
            >
              {f.label}
            </button>
          ))}
        </div>

        {loaded && visible.length === 0 ? (
          <div className="empty-state">
            {records.length === 0
              ? 'メンテナンス記録はまだありません。右下の「+」から記録しましょう。'
              : 'この種別の記録はありません。'}
          </div>
        ) : (
          <div className="list">
            {visible.map((m) => (
              <button
                key={m.id}
                className="row"
                onClick={() => navigate({ name: 'maint-detail', id: m.id })}
              >
                <div className="grow">
                  <div style={{ fontWeight: 700 }}>{maintenanceLabel(m.type, m.typeLabel)}</div>
                  <div className="sub num">
                    {[fmtDateFull(m.date), `${fmtKm(m.odo)} km`, m.shopName]
                      .filter(Boolean)
                      .join(' ・ ')}
                  </div>
                </div>
                <div className="num" style={{ fontWeight: 700 }}>
                  {fmtYen(m.cost)}
                </div>
                <ChevronRightIcon size={18} className="chev" />
              </button>
            ))}
          </div>
        )}
        <div style={{ height: 80 }} />
      </div>

      <Fab label="メンテを記録" onClick={() => navigate({ name: 'maint-new' })} />
    </section>
  )
}
