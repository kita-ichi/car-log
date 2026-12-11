/**
 * S-05 メンテナンス入力 / S-06 メンテナンス履歴一覧(+詳細・編集)
 *
 * **種別は複数選択**(F-23 同時実施): 1回の入庫でした整備をまとめて1回で記録する。
 * 保存は `maintenanceRepository.createGroup()` 1本で、**1項目 = 1レコード + 共有の
 * `groupId`** で保存される(§5.3d)。1項目1レコードを保つため、まとめて記録しても
 * **全項目のリマインダーがリセットされる**。
 *
 * - 種別チップ(既定8種 + リマインダーのユーザー追加項目 + その他)は `MaintenanceTypePicker`。
 *   **ユーザー追加項目は `customItemId` を付けて保存する**(これがリマインダーのリセット条件)
 * - 「その他」(分類なし)選択時は名称入力欄を追加表示(1枠だけ)
 * - 一覧・詳細・編集・削除はすべて**作業(1回の入庫)単位**。種別フィルタは
 *   **畳んでから絞る**(申し送り#16。先にレコードを絞ると同じ作業の他の項目名が出せない)
 * - **費用は作業全体で1つ**。表示・初期値は `work.cost` / `readWorkCost()` を読む
 *   (レコードの `cost` を直接見ると2件目以降が0円に見える)
 * - ODOヒントに「最新の給油記録: ◯km」
 * - バリデーションは validateMaintenanceRecord()(種別1件以上・ODO必須。ODO警告は保存可)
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
  maintenanceChips,
  maintenanceChipsForWork,
  retainAvailableChipKeys,
  selectedChipTargets,
  type MaintenanceChip,
} from '../../logic/maintenanceChips'
import {
  buildWork,
  readWorkCost,
  workItemLabels,
  workMatchesMaintenanceTypes,
  workTargetKeys,
  type MaintenanceWork,
} from '../../logic/maintenanceGroup'
import {
  GROUP_ROW_NOTE,
  ITEM_LABEL_SEPARATOR,
  costFieldLabel,
  deleteWorkButtonLabel,
  deleteWorkConfirmNote,
  deleteWorkConfirmTitle,
  maintenanceDeletedToast,
  maintenanceMissingNote,
  maintenanceSavedToast,
  maintenanceUpdatedToast,
  removedTargetsConfirm,
  removedTargetsWarning,
} from '../../logic/maintenanceWorkDisplay'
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
import { MaintenanceTypePicker, MaintenanceWorkRow } from '../maintenance'
import { fmtDateFull, fmtKm, fmtYen, maintenanceLabel, todayString } from '../format'

interface FormState {
  /** 選択中の種別チップのキー(**複数選択**)。保存時に項目ごとのレコードになる */
  selectedKeys: Set<string>
  /** 分類なしの「その他」の自由記述名(「その他」を選んでいる間だけ使う) */
  typeLabel: string
  date: string
  odo: string
  cost: string
  shopName: string
  memo: string
}

const toNum = (s: string): number | null => (s.trim() === '' ? null : Number(s))

/** チップのトグル(複数選択)。「その他」を外したら自由記述の名称は捨てる */
const toggleChip = (form: FormState, chip: MaintenanceChip): FormState => {
  const selectedKeys = new Set(form.selectedKeys)
  if (selectedKeys.has(chip.key)) selectedKeys.delete(chip.key)
  else selectedKeys.add(chip.key)
  return {
    ...form,
    selectedKeys,
    typeLabel: selectedKeys.has(OTHER_CHIP_KEY) ? form.typeLabel : '',
  }
}

/** 入力中の値でバリデーションする(種別は複数選択なので targetKeys を渡す) */
const validateForm = (form: FormState, latestFuelOdo: number | null) =>
  validateMaintenanceRecord(
    {
      targetKeys: [...form.selectedKeys],
      date: form.date,
      odo: toNum(form.odo),
      cost: toNum(form.cost),
    },
    { previousOdo: latestFuelOdo },
  )

/** フォーム本体(S-05 / 詳細・編集で共通) */
function MaintFormFields({
  form,
  setForm,
  chips,
  chipsExpanded,
  setChipsExpanded,
  latestFuelOdo,
  fixedVehicle,
  removedLabels,
}: {
  form: FormState
  setForm: React.Dispatch<React.SetStateAction<FormState>>
  /** 表示順のチップ(編集画面では削除済み項目の復活を含む) */
  chips: MaintenanceChip[]
  chipsExpanded: boolean
  setChipsExpanded: (expanded: boolean) => void
  /** 最新の給油記録のODO(ヒント表示・逆行警告に使用)。無ければ null */
  latestFuelOdo: number | null
  /** 編集時(S-06 詳細): 記録の車両を表示専用で出す(切り替え不可)。新規時は undefined */
  fixedVehicle?: Vehicle | null
  /** 編集で**外した項目**の名前(その場の警告チップ用)。新規時は空 */
  removedLabels?: string[]
}) {
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((f) => ({ ...f, [key]: value }))

  const result = useMemo(() => validateForm(form, latestFuelOdo), [form, latestFuelOdo])
  const selectedCount = form.selectedKeys.size
  const removedWarning = removedTargetsWarning(removedLabels ?? [])

  return (
    <>
      <TargetVehicleRow vehicle={fixedVehicle} />

      <MaintenanceTypePicker
        chips={chips}
        selectedKeys={form.selectedKeys}
        onToggle={(chip) => setForm((f) => toggleChip(f, chip))}
        expanded={chipsExpanded}
        onExpandedChange={setChipsExpanded}
      />

      {/* カード直下の順: 「名称(その他)」欄 → 警告チップ(入力欄を警告で押し下げない) */}
      {form.selectedKeys.has(OTHER_CHIP_KEY) && (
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

      {/* 項目を外したことの予告(§0.2 保存はブロックしない)。戻せば消える */}
      {removedWarning !== null && <div className="warnchip standalone">{removedWarning}</div>}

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
          {/* 2項目以上は「この作業の合計」。**ラベルの入れ替えだけなので上下の要素は動かない** */}
          {costFieldLabel(selectedCount)} <span className="opt">任意 ・ 0円可</span>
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
const missingNote = (form: FormState): string | null =>
  maintenanceMissingNote({
    selectedCount: form.selectedKeys.size,
    odoFilled: form.odo.trim() !== '',
  })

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
  /** リマインダーから開いた場合は種別をプリセット(他のチップも足せる・ロックしない) */
  const presetKey = preset ? maintenanceTargetKey(preset) : null
  /**
   * プリセットされた既定種別は、車両タイプに当てはまらなくてもチップを出す(逃げ道)。
   * 記録があって S-10 / ホームに出ているルールから「記録する」で開いた場合に、
   * チップが無くて保存できない状態を作らないため。
   */
  const presetType = preset?.type ?? null
  const keepTypes = useMemo(() => (presetType !== null ? [presetType] : []), [presetType])
  const [form, setForm] = useState<FormState>({
    selectedKeys: new Set(presetKey !== null ? [presetKey] : []),
    typeLabel: '',
    date: todayString(),
    odo: '',
    cost: '',
    shopName: '',
    memo: '',
  })
  // 選択済みで開く場合は**展開して開く**(選択がクランプの外に隠れた状態を作らない。5.17.3)
  const [chipsExpanded, setChipsExpanded] = useState(presetKey !== null)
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
      // 車両を切り替えたとき、**新しい車両に無いチップの選択だけ**を解除する
      // (残った選択は保つ。0件になったら保存ボタンも無効に戻る。申し送り#10)
      setForm((f) => {
        const retained = retainAvailableChipKeys(
          // チップは**その車両タイプに当てはまる既定種別**+その車両の追加項目
          maintenanceChips(list, { vehicleType: selectedVehicle.vehicleType, keepTypes }),
          [...f.selectedKeys],
        )
        if (retained.length === f.selectedKeys.size) return f
        const selectedKeys = new Set(retained)
        return {
          ...f,
          selectedKeys,
          typeLabel: selectedKeys.has(OTHER_CHIP_KEY) ? f.typeLabel : '',
        }
      })
    })()
    return () => {
      cancelled = true
    }
  }, [selectedVehicle, keepTypes])

  const chips = useMemo(
    () =>
      maintenanceChips(items, {
        vehicleType: selectedVehicle?.vehicleType ?? 'car',
        keepTypes,
      }),
    [items, selectedVehicle?.vehicleType, keepTypes],
  )

  /** ✕ の戻り先: 呼び出し元(ホーム / S-10)。既定は S-06 */
  const closeRoute = () =>
    from === 'home'
      ? navigate({ name: 'home' })
      : from === 'reminders'
        ? navigate({ name: 'reminders' })
        : navigate({ name: 'maint-list' })

  if (!selectedVehicle) return null

  const result = validateForm(form, latestFuelOdo)

  const handleSave = async () => {
    if (!result.canSave || saving) return
    setSaving(true)
    try {
      // 選んだ項目をまとめて1回で記録する(1項目なら groupId は付かず従来と同じ形)。
      // ユーザー追加項目はIDで保存される = リマインダーのリセット条件(§5.3c)
      const saved = await maintenanceRepository.createGroup({
        vehicleId: selectedVehicle.id,
        targets: selectedChipTargets(chips, form.selectedKeys, { otherName: form.typeLabel }),
        date: form.date,
        odo: toNum(form.odo)!,
        cost: toNum(form.cost), // 作業全体で1つ(先頭レコードに入る)
        shopName: form.shopName.trim() || undefined,
        memo: form.memo.trim() || undefined,
      })
      // リマインダーは**全項目の**次回目安が自動で更新されるため、追加の確認やリセット操作は不要
      showToast(maintenanceSavedToast(saved.length))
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
          chips={chips}
          chipsExpanded={chipsExpanded}
          setChipsExpanded={setChipsExpanded}
          latestFuelOdo={latestFuelOdo}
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

/* ================================================== S-06 詳細・編集(作業単位) */

export function MaintDetailScreen({ id }: { id: string }) {
  const { navigate, showToast } = useApp()
  /** この作業のレコード(**表示順**)。グループなら2件以上 */
  const [members, setMembers] = useState<MaintenanceRecord[]>([])
  /** この記録の対象車両(record.vehicleId)。選択中車両とは別物なので必ずこちらを使う */
  const [vehicle, setVehicle] = useState<Vehicle | null>(null)
  const [form, setForm] = useState<FormState | null>(null)
  /** 開いた時点で選択されていた項目(= 外した項目の判定に使う) */
  const [initialKeys, setInitialKeys] = useState<string[]>([])
  const [chips, setChips] = useState<MaintenanceChip[]>([])
  /** 項目名の解決用(アーカイブ済みも含む) */
  const [allItems, setAllItems] = useState<MaintenanceItem[]>([])
  const [latestFuelOdo, setLatestFuelOdo] = useState<number | null>(null)
  // 編集画面は常に選択が1件以上あるので**展開して開く**(5.17.3 自動展開)
  const [chipsExpanded, setChipsExpanded] = useState(true)
  const [confirmDelete, setConfirmDelete] = useState(false)
  /** 項目を外した保存の最終確認(取り消せない削除が起きる保存にだけ出す) */
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      // 記録IDから**その作業の全メンバー**を引く(グループのメンバーIDでもよい)
      const work = await maintenanceRepository.getWork({ recordId: id })
      if (cancelled || work.length === 0) {
        if (work.length === 0) navigate({ name: 'maint-list' })
        return
      }
      const vehicleId = work[0].vehicleId
      const [latest, veh, active, all] = await Promise.all([
        fuelRecordRepository.latestByVehicle(vehicleId),
        vehicleRepository.getById(vehicleId),
        // チップは**この記録の車両**の項目(選択中車両ではない)
        maintenanceItemRepository.listByVehicle(vehicleId),
        maintenanceItemRepository.listByVehicle(vehicleId, { includeArchived: true }),
      ])
      if (cancelled) return
      // S-10 で削除(アーカイブ)した項目の記録が含まれる場合は、その項目のチップを
      // **この画面でだけ復活させる**(申し送り#17。「その他」へのフォールバックは廃止)
      const keys = workTargetKeys(work, all)
      // **費用は作業全体で1つ**。レコードの cost を直接見ると2件目以降が0円に見える
      const cost = readWorkCost(work, all)
      setMembers(work)
      setVehicle(veh ?? null)
      setLatestFuelOdo(latest?.odo ?? null)
      setAllItems(all)
      // 車両タイプに当てはまらない既定種別も、**この作業に記録があれば**チップを出す
      // (バイクのワイパー交換の記録を開いたときに編集・保存できるようにする)
      setChips(
        maintenanceChipsForWork(active, work, {
          allItems: all,
          vehicleType: veh?.vehicleType ?? 'car',
        }),
      )
      setInitialKeys(keys)
      setForm({
        selectedKeys: new Set(keys),
        // 分類なしの「その他」の自由記述名(そのレコードが無ければ空)
        typeLabel: work.find((r) => r.type === 'other' && !r.customItemId)?.typeLabel ?? '',
        date: work[0].date,
        odo: String(work[0].odo),
        // null = 未入力 / 0 = 0円 を区別する(空欄なら null を渡す)
        cost: cost !== null ? String(cost) : '',
        shopName: work[0].shopName ?? '',
        memo: work[0].memo ?? '',
      })
    })()
    return () => {
      cancelled = true
    }
  }, [id, navigate])

  /** 保存したら消える項目(外したチップ)の名前。警告チップ・確認ダイアログで使う */
  const removedLabels = useMemo(() => {
    if (form === null) return []
    return initialKeys
      .filter((key) => !form.selectedKeys.has(key))
      .map((key) => chips.find((chip) => chip.key === key)?.label ?? 'その他')
  }, [form, initialKeys, chips])

  if (form === null || members.length === 0) {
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

  const result = validateForm(form, latestFuelOdo)
  /** 保存済みの作業(削除ボタン・確認ダイアログの件数はこちらを使う) */
  const work = buildWork(members, allItems)

  const save = async () => {
    if (!result.canSave || saving) return
    setSaving(true)
    try {
      // 項目の増減 + 共有値を1トランザクションで保存する。**外した項目のレコードは削除され**、
      // 費用を持つ先頭を外した場合は金額が新しい先頭へ移る(申し送り#7b)
      const saved = await maintenanceRepository.updateWork(
        { recordId: id },
        {
          targets: selectedChipTargets(chips, form.selectedKeys, { otherName: form.typeLabel }),
          date: form.date,
          odo: toNum(form.odo)!,
          cost: toNum(form.cost),
          shopName: form.shopName.trim() || null, // null = クリア
          memo: form.memo.trim() || null,
        },
      )
      setConfirmRemove(false)
      showToast(maintenanceUpdatedToast(saved.length, members.length - saved.length))
      navigate({ name: 'maint-list' })
    } catch (err) {
      console.error('メンテ記録の更新に失敗:', err)
      setConfirmRemove(false)
      showToast('保存に失敗しました。もう一度お試しください')
    } finally {
      setSaving(false)
    }
  }

  /** 保存: 外した項目があるときだけ確認ダイアログを通す(足しただけ・他の欄だけなら出さない) */
  const handleSave = () => {
    if (!result.canSave || saving) return
    if (removedLabels.length > 0) setConfirmRemove(true)
    else void save()
  }

  const handleDelete = async () => {
    try {
      const deleted = await maintenanceRepository.removeWork({ recordId: id })
      setConfirmDelete(false)
      showToast(maintenanceDeletedToast(deleted))
      navigate({ name: 'maint-list' })
    } catch (err) {
      console.error('メンテ記録の削除に失敗:', err)
      setConfirmDelete(false)
      showToast('削除に失敗しました。もう一度お試しください')
    }
  }

  const removeConfirm = removedTargetsConfirm(removedLabels)
  const deleteNote = deleteWorkConfirmNote(work.itemCount)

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
          chips={chips}
          chipsExpanded={chipsExpanded}
          setChipsExpanded={setChipsExpanded}
          latestFuelOdo={latestFuelOdo}
          fixedVehicle={vehicle}
          removedLabels={removedLabels}
        />
        <button className="btn danger-text" onClick={() => setConfirmDelete(true)}>
          {deleteWorkButtonLabel(work.itemCount)}
        </button>
      </div>
      <div className="savebar">
        <button className="btn primary" disabled={!result.canSave || saving} onClick={handleSave}>
          変更を保存
        </button>
      </div>

      {/* 項目を外した保存の最終確認(ダイアログは折り返せるので項目名を全部出す) */}
      <ConfirmDialog
        open={confirmRemove}
        title={removeConfirm.title}
        body={removeConfirm.body}
        confirmLabel="削除して保存"
        onConfirm={() => void save()}
        onCancel={() => setConfirmRemove(false)}
      />

      {/* 作業ごとの削除。グループは含まれる項目名を全部並べる */}
      <ConfirmDialog
        open={confirmDelete}
        title={deleteWorkConfirmTitle(work.itemCount)}
        body={
          <>
            {work.isGroup
              ? workItemLabels(work, allItems).join(ITEM_LABEL_SEPARATOR)
              : maintenanceLabel(work.head.type, work.head.typeLabel)}
            <br />
            {[fmtDateFull(work.date), `${fmtKm(work.odo)} km`, fmtYen(work.cost)].join(
              ITEM_LABEL_SEPARATOR,
            )}
            {deleteNote !== null && (
              <>
                <br />
                {deleteNote}
              </>
            )}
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
  /** **作業単位**に畳んだ履歴(日付降順)。グループは1件 */
  const [works, setWorks] = useState<MaintenanceWork<MaintenanceRecord>[]>([])
  const [items, setItems] = useState<MaintenanceItem[]>([])
  const [filter, setFilter] = useState('all')
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    if (!selectedVehicle) return
    let cancelled = false
    void (async () => {
      const [list, itemList] = await Promise.all([
        maintenanceRepository.listWorksByVehicle(selectedVehicle.id),
        maintenanceItemRepository.listByVehicle(selectedVehicle.id, { includeArchived: true }),
      ])
      if (cancelled) return
      setWorks(list)
      setItems(itemList)
      setLoaded(true)
    })()
    return () => {
      cancelled = true
    }
  }, [selectedVehicle])

  const activeFilter = FILTERS.find((f) => f.key === filter) ?? FILTERS[0]
  // 種別フィルタは**畳んだ後**に掛ける(申し送り#16)。レコード単位で先に絞ると
  // 同じ作業の他の項目名が出せず、行が1項目に見えてしまう
  const visible = works.filter((work) => workMatchesMaintenanceTypes(work, activeFilter.types))
  const hasGroupRow = visible.some((work) => work.isGroup)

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
            {works.length === 0
              ? 'メンテナンス記録はまだありません。右下の「+」から記録しましょう。'
              : 'この種別の記録はありません。'}
          </div>
        ) : (
          <>
            <div className="list">
              {visible.map((work) => (
                <MaintenanceWorkRow
                  key={work.head.id}
                  work={work}
                  items={items}
                  filterTypes={activeFilter.types}
                  // 行タップは**作業単位**で開く(グループ内の1項目だけを開く導線は作らない)
                  onClick={() => navigate({ name: 'maint-detail', id: work.head.id })}
                />
              ))}
            </div>
            {hasGroupRow && <p className="list-note">{GROUP_ROW_NOTE}</p>}
          </>
        )}
        <div style={{ height: 80 }} />
      </div>

      <Fab label="メンテを記録" onClick={() => navigate({ name: 'maint-new' })} />
    </section>
  )
}
